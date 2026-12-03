// Encrypted rooms over a free public MQTT relay. No account and no server of our own:
// two phones that share a room code meet on a topic derived from that code.
//
// Connection quality and dropouts (see connection.ts): what is said while the line is down waits
// in an outbox and goes out when it is back; every message this phone sends comes back to it
// through the relay, and the time that takes is the call's connection quality.
import Paho from 'paho-mqtt';
import { myCallVoice } from './myvoice';
import { deriveRoom, open, seal, type RoomKeys } from './codec';
import { getSettings, getState, newId } from '../store';
import { drain, enqueue, qualityFrom, retryDelay, type Quality, type Queued } from './connection';
import { aiAvailable } from './translator';

export type Wire = {
  id: string;
  from: string;
  name: string;
  // call-partial: words still being spoken, so the other phone can translate ahead (see lookahead.ts)
  // rtc: setting up a video call (videocall.ts); text holds the signal
  // voice: a clip of a call line in the sender's cloned voice (myvoice.ts); text is the clip id, ref the line
  kind: 'chat' | 'call' | 'call-partial' | 'hello' | 'here' | 'call-join' | 'call-leave' | 'rtc' | 'voice';
  text?: string;
  lang?: string;
  /** how the sender wants to address the reader; the reader's phone translates with it */
  reg?: 'formal' | 'informal';
  /** id of an earlier message of mine that this one corrects */
  fix?: string;
  /** sent late, after the line came back: show it, but do not read it aloud as news */
  late?: boolean;
  /** the sender pays for premium translation: translate their words with it, with context */
  ai?: boolean;
  /** a clip in the sender's cloned voice follows as a 'voice' message: wait for it before speaking */
  cv?: boolean;
  /** 'voice': the call line this clip speaks */
  ref?: string;
  ts: number;
};

export type RoomStatus = 'connecting' | 'online' | 'offline';

type Handlers = {
  onStatus: (s: RoomStatus) => void;
  onMessage: (m: Wire) => void;
  /** the connection got better or worse */
  onQuality?: (q: Quality) => void;
  /** a message that waited for the connection has now gone out */
  onSent?: (id: string) => void;
};

export class RoomConnection {
  private client: Paho.Client | null = null;
  private keys: RoomKeys;
  private closed = false;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private ping: ReturnType<typeof setInterval> | null = null;
  private check: ReturnType<typeof setInterval> | null = null;
  private attempts = 0;
  private inCall = false;
  private outbox: Queued<Wire>[] = [];
  // my own messages on their way round the relay: id -> when sent
  private waiting = new Map<string, number>();
  private samples: number[] = [];
  private quality: Quality = 'good';

  constructor(code: string, private handlers: Handlers) {
    this.keys = deriveRoom(code);
    this.connect();
    this.check = setInterval(() => this.measure(), 2000);
  }

  private connect() {
    if (this.closed) return;
    this.handlers.onStatus('connecting');
    const clientId = 'tp-' + getState().deviceId.slice(0, 10) + '-' + newId().slice(-6);
    let client: Paho.Client;
    try {
      client = new Paho.Client(getSettings().brokerUrl, clientId);
    } catch {
      this.handlers.onStatus('offline');
      return;
    }
    this.client = client;
    client.onConnectionLost = () => {
      if (this.client !== client) return;
      this.waiting.clear();
      this.handlers.onStatus('offline');
      this.scheduleRetry();
    };
    client.onMessageArrived = (message) => {
      const wire = open<Wire>(message.payloadString, this.keys.key);
      if (!wire || typeof wire.id !== 'string') return;
      if (wire.from === getState().deviceId) {
        // one of mine, back from the relay: how long it took is the connection's quality
        const sent = this.waiting.get(wire.id);
        if (sent !== undefined) {
          this.waiting.delete(wire.id);
          this.samples = [...this.samples, Date.now() - sent].slice(-10);
          this.measure();
        }
        return;
      }
      this.handlers.onMessage(wire);
    };
    client.connect({
      timeout: 8,
      keepAliveInterval: 30,
      cleanSession: true,
      useSSL: getSettings().brokerUrl.startsWith('wss'),
      onSuccess: () => {
        if (this.closed || this.client !== client) return;
        this.attempts = 0;
        client.subscribe(this.keys.topic, { qos: 1 });
        this.handlers.onStatus('online');
        this.send('hello');
        this.flush();
      },
      onFailure: () => {
        if (this.client !== client) return;
        this.handlers.onStatus('offline');
        this.scheduleRetry();
      },
    });
    this.restartPing();
  }

  private restartPing() {
    if (this.ping) clearInterval(this.ping);
    // in a call, a sign of life every few seconds keeps both sides' indicators current
    this.ping = setInterval(() => this.send('here'), this.inCall ? 5000 : 25000);
  }

  private scheduleRetry() {
    if (this.closed) return;
    if (this.retry) clearTimeout(this.retry);
    this.retry = setTimeout(() => this.connect(), retryDelay(this.attempts++, this.inCall));
  }

  private measure() {
    let oldest: number | null = null;
    const now = Date.now();
    for (const sent of this.waiting.values()) oldest = Math.max(oldest ?? 0, now - sent);
    const q = qualityFrom(this.samples, oldest);
    if (q !== this.quality) {
      this.quality = q;
      this.handlers.onQuality?.(q);
    }
  }

  /** Sends what waited for the connection, oldest first; anything old is marked late. */
  private flush() {
    const items = drain(this.outbox, Date.now());
    this.outbox = [];
    for (const { item, late } of items) {
      if (this.publish(late ? { ...item, late: true } : item)) this.handlers.onSent?.(item.id);
      else this.outbox = enqueue(this.outbox, item, Date.now());
    }
  }

  private publish(wire: Wire): boolean {
    try {
      if (!this.client || !this.client.isConnected()) return false;
      const reliable = wire.kind === 'chat' || wire.kind === 'call' || wire.kind === 'rtc';
      this.client.send(this.keys.topic, seal(wire, this.keys.key), reliable ? 1 : 0, false);
      this.waiting.set(wire.id, Date.now());
      // forget anything that never came back, so the map stays small
      if (this.waiting.size > 30) this.waiting.delete(this.waiting.keys().next().value as string);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Sends a message. Chat and call lines are never lost: while the connection is down they wait
   * (isQueued tells) and go out when it is back. Anything else is simply skipped then.
   */
  send(kind: Wire['kind'], text?: string, lang?: string, fix?: string, ref?: string): Wire | null {
    const register = getSettings().register;
    const wire: Wire = {
      id: newId(),
      from: getState().deviceId,
      name: getSettings().displayName || 'Me',
      kind,
      text,
      lang,
      ...(text && register !== 'auto' ? { reg: register } : {}),
      ...(fix ? { fix } : {}),
      ...(ref ? { ref } : {}),
      ...(text && kind === 'call' && myCallVoice() ? { cv: true } : {}),
      ...(text && (kind === 'call' || kind === 'chat') && getSettings().aiTranslate && aiAvailable() ? { ai: true } : {}),
      ts: Date.now(),
    };
    if (this.publish(wire)) return wire;
    // video set-up waits too: an offer lost while the line was down would leave video stuck
    if (kind === 'chat' || kind === 'call' || kind === 'rtc') {
      this.outbox = enqueue(this.outbox, wire, Date.now());
      return wire;
    }
    return kind === 'here' || kind === 'hello' || kind === 'call-partial' ? wire : null;
  }

  /** The message is waiting for the connection to come back. */
  isQueued(id: string): boolean {
    return this.outbox.some((q) => q.item.id === id);
  }

  /** In a call: quicker reconnection and more frequent signs of life. */
  setInCall(on: boolean) {
    if (this.inCall === on) return;
    this.inCall = on;
    this.restartPing();
  }

  /** Try again now (the app came back to the front, say) instead of waiting for the timer. */
  retryNow() {
    if (this.closed || this.client?.isConnected()) return;
    if (this.retry) clearTimeout(this.retry);
    this.attempts = 0;
    this.connect();
  }

  close() {
    this.closed = true;
    if (this.retry) clearTimeout(this.retry);
    if (this.ping) clearInterval(this.ping);
    if (this.check) clearInterval(this.check);
    try {
      if (this.client?.isConnected()) this.client.disconnect();
    } catch {}
    this.client = null;
  }
}
