// A video call next to a translated call: camera and microphone peer to peer over WebRTC, set up
// through the call's own end-to-end encrypted channel (the relay), so no other server is involved.
// Video always starts with a request the other person accepts: nobody's camera turns on by
// surprise. Shared by the app (rtc.ts) and the call page (rtc.web.ts).
// No imports of WebRTC here: the app and the page pass theirs in (videocall.ts), and the tests a fake.

export type Stream = { getTracks(): any[]; getAudioTracks(): any[]; getVideoTracks(): any[] };

export type RtcDeps = {
  getUserMedia: (constraints: any) => Promise<Stream>;
  createPeer: () => any | Promise<any>;
  /** Turns the camera around; returns a new track when it has to be sent instead of the old one. */
  flipCamera: (stream: Stream) => Promise<any | null>;
};

/** What the two sides tell each other, through the encrypted room. */
export type Signal =
  | { t: 'ring' }
  | { t: 'accept' }
  | { t: 'decline' }
  | { t: 'offer'; sdp: { type: string; sdp: string } }
  | { t: 'answer'; sdp: { type: string; sdp: string } }
  | { t: 'ice'; c: { candidate: string; sdpMid?: string | null; sdpMLineIndex?: number | null } }
  | { t: 'bye' };

export type VideoState = 'idle' | 'asking' | 'asked' | 'connecting' | 'live';

/** The next state when a signal arrives. Pure, so the call's rules can be unit-tested. */
export function nextState(state: VideoState, signal: Signal['t']): VideoState {
  switch (signal) {
    case 'ring':
      // both asked at the same moment: that is a yes from both
      return state === 'idle' ? 'asked' : state === 'asking' ? 'connecting' : state;
    case 'accept':
      return state === 'asking' ? 'connecting' : state;
    case 'decline':
    case 'bye':
      return 'idle';
    default:
      return state;
  }
}

export class VideoCallCore {
  state: VideoState = 'idle';
  local: Stream | null = null;
  remote: Stream | null = null;
  cameraOn = true;
  declined = false;
  private pc: any = null;
  private iceQueue: any[] = [];
  private offerer = false;
  private opening: Promise<void> | null = null;

  /** `me`: this device's id, which settles who starts when both ask at the same moment. */
  private me: string;
  private send: (s: Signal) => void;
  private changed: () => void;
  private deps: RtcDeps;
  constructor(me: string, send: (s: Signal) => void, changed: () => void, deps: RtcDeps) {
    this.me = me;
    this.send = send;
    this.changed = changed;
    this.deps = deps;
  }

  private set(state: VideoState) {
    this.state = state;
    this.changed();
  }

  /** Ask the other person to turn video on. */
  ask() {
    if (this.state !== 'idle') return;
    this.declined = false;
    this.set('asking');
    this.send({ t: 'ring' });
  }

  /** Accept their request: open the camera, and let them start the connection. */
  async accept() {
    if (this.state !== 'asked') return;
    this.set('connecting');
    try {
      await this.open();
    } catch (e) {
      // no camera, or not allowed: say no rather than leave them waiting
      this.send({ t: 'decline' });
      this.close();
      throw e;
    }
    // ended while the camera was opening (hangUp can run during the await above)
    if ((this.state as VideoState) === 'idle') return;
    this.send({ t: 'accept' });
  }

  decline() {
    if (this.state !== 'asked') return;
    this.send({ t: 'decline' });
    this.set('idle');
  }

  /** End video (the translated call itself carries on). */
  hangUp() {
    if (this.state === 'idle') return;
    this.send({ t: 'bye' });
    this.close();
  }

  /** A signal from the other side; `from` is their device id. */
  async handle(signal: Signal, from: string) {
    try {
      switch (signal.t) {
        case 'ring': {
          const both = this.state === 'asking';
          this.set(nextState(this.state, 'ring'));
          // both asked at the same moment: that is a yes from both, and the larger id starts
          if (both && this.me > from) {
            await this.open();
            await this.offer();
          }
          break;
        }
        case 'accept':
          if (this.state === 'asking') {
            this.set('connecting');
            await this.open();
            await this.offer();
          }
          break;
        case 'decline':
          if (this.state === 'asking') this.declined = true;
          this.close();
          break;
        case 'offer':
          await this.open();
          await this.pc.setRemoteDescription(signal.sdp);
          await this.pc.setLocalDescription(await this.pc.createAnswer());
          this.send({ t: 'answer', sdp: { type: this.pc.localDescription.type, sdp: this.pc.localDescription.sdp } });
          this.flushIce();
          break;
        case 'answer':
          if (this.pc && !this.pc.remoteDescription) {
            await this.pc.setRemoteDescription(signal.sdp);
            this.flushIce();
          }
          break;
        case 'ice':
          if (this.pc?.remoteDescription) await this.pc.addIceCandidate(signal.c).catch(() => {});
          else this.iceQueue.push(signal.c);
          break;
        case 'bye':
          this.close();
          break;
      }
    } catch {
      // a failed step ends video on both sides; the translated call carries on
      if (this.state !== 'idle') this.send({ t: 'bye' });
      this.close();
    }
  }

  /** Opens the camera and microphone and the connection, once, even when asked twice at once. */
  private open(): Promise<void> {
    if (this.pc) return Promise.resolve();
    if (!this.opening) this.opening = this.doOpen().finally(() => (this.opening = null));
    return this.opening;
  }

  private async doOpen() {
    if (!this.local) {
      this.local = (await this.deps.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: { facingMode: 'user', width: 640, height: 480, frameRate: 24 },
      })) as Stream;
    }
    const pc: any = await this.deps.createPeer();
    // ended while the camera or the route was being set up: let go of everything
    if (this.state === 'idle') {
      for (const t of this.local?.getTracks() ?? []) t.stop();
      this.local = null;
      try {
        pc.close();
      } catch {}
      return;
    }
    this.pc = pc;
    for (const track of this.local.getTracks()) pc.addTrack(track, this.local as any);
    pc.addEventListener('icecandidate', (e: any) => {
      if (e.candidate) this.send({ t: 'ice', c: { candidate: e.candidate.candidate, sdpMid: e.candidate.sdpMid, sdpMLineIndex: e.candidate.sdpMLineIndex } });
    });
    pc.addEventListener('track', (e: any) => {
      if (e.streams?.[0]) {
        this.remote = e.streams[0];
        this.changed();
      }
    });
    pc.addEventListener('connectionstatechange', () => {
      const s = pc.connectionState;
      if (s === 'connected') this.set('live');
      // the network changed under the call: the offering side finds a new route
      if (s === 'failed' && this.offerer) this.offer(true).catch(() => {});
      if (s === 'closed') this.close();
    });
    this.changed();
  }

  private async offer(restart = false) {
    this.offerer = true;
    const offer = await this.pc.createOffer(restart ? { iceRestart: true } : {});
    await this.pc.setLocalDescription(offer);
    this.send({ t: 'offer', sdp: { type: this.pc.localDescription.type, sdp: this.pc.localDescription.sdp } });
  }

  private flushIce() {
    const queued = this.iceQueue;
    this.iceQueue = [];
    for (const c of queued) this.pc?.addIceCandidate(c).catch(() => {});
  }

  setCamera(on: boolean) {
    this.cameraOn = on;
    for (const t of this.local?.getVideoTracks() ?? []) t.enabled = on;
    this.changed();
  }

  /** The microphone for the video call, following the translated call's own mute. */
  setMic(on: boolean) {
    for (const t of this.local?.getAudioTracks() ?? []) t.enabled = on;
  }

  async switchCamera() {
    if (!this.local) return;
    const track = await this.deps.flipCamera(this.local);
    if (track) {
      const sender = this.pc?.getSenders?.().find((s: any) => s.track?.kind === 'video');
      await sender?.replaceTrack(track);
    }
    this.changed();
  }

  close() {
    for (const t of this.local?.getTracks() ?? []) t.stop();
    try {
      this.pc?.close();
    } catch {}
    this.pc = null;
    this.local = null;
    this.remote = null;
    this.iceQueue = [];
    this.offerer = false;
    this.cameraOn = true;
    this.set('idle');
  }
}
