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
  /** My picture: sending, or not and why (camera off, weak connection, app in the background). */
  | { t: 'cam'; on: boolean; why?: Paused }
  | { t: 'bye' };

/** Why my picture is not being sent. 'off': I turned the camera off. */
export type Paused = 'off' | 'weak' | 'away';

/** How well my picture is getting through, from the connection's own statistics. */
export type LinkQuality = 'good' | 'ok' | 'poor';

/**
 * Reads the connection's statistics (a Map-like RTCStatsReport, on the phone and in the browser):
 * how fast I can send, how much of what I send is lost, and how long a round trip takes.
 */
export function linkQuality(report: { forEach(cb: (v: any) => void): void }): LinkQuality | null {
  let bitrate: number | undefined;
  let rtt: number | undefined;
  let lost: number | undefined;
  report.forEach((v: any) => {
    if (v?.type === 'candidate-pair' && (v.nominated || v.selected) && v.state === 'succeeded') {
      if (typeof v.availableOutgoingBitrate === 'number') bitrate = v.availableOutgoingBitrate;
      if (typeof v.currentRoundTripTime === 'number') rtt = v.currentRoundTripTime;
    }
    if (v?.type === 'remote-inbound-rtp' && v.kind === 'video' && typeof v.fractionLost === 'number') lost = v.fractionLost;
  });
  if (bitrate === undefined && rtt === undefined && lost === undefined) return null;
  if ((bitrate !== undefined && bitrate < POOR_BPS) || (lost ?? 0) > 0.1 || (rtt ?? 0) > 1) return 'poor';
  if ((bitrate === undefined || bitrate >= GOOD_BPS) && (lost ?? 0) < 0.03 && (rtt ?? 0) < 0.5) return 'good';
  return 'ok';
}
const POOR_BPS = 120_000;
const GOOD_BPS = 300_000;

/** Samples in a row before pausing my picture (every 2 s: about 6 s), and before trying it again (about 20 s). */
export const PAUSE_AFTER = 3;
export const RESUME_AFTER = 10;
export const STATS_EVERY_MS = 2000;

/**
 * When to stop sending my picture on a weak connection, so the voice and the translation keep
 * going, and when to try it again. Pure, so it can be unit-tested.
 */
export class LinkWatch {
  paused = false;
  private poor = 0;
  private good = 0;
  /** A new reading; returns 'pause' or 'resume' when that should happen now. */
  sample(q: LinkQuality | null): 'pause' | 'resume' | null {
    if (!q) return null;
    this.poor = q === 'poor' ? this.poor + 1 : 0;
    this.good = q === 'good' ? this.good + 1 : 0;
    if (!this.paused && this.poor >= PAUSE_AFTER) {
      this.paused = true;
      this.good = 0;
      return 'pause';
    }
    if (this.paused && this.good >= RESUME_AFTER) {
      this.paused = false;
      this.poor = 0;
      return 'resume';
    }
    return null;
  }
  /** The person asked to try video again now. */
  reset() {
    this.paused = false;
    this.poor = 0;
    this.good = 0;
  }
}

/**
 * Data saver: my picture at half the size, 15 frames a second and at most 200 kbit/s
 * (with the voice, about 100 MB an hour instead of up to 375). Applied to what is sent, so it can change mid-call.
 */
export const SAVER = { scaleResolutionDownBy: 2, maxFramerate: 15, maxBitrate: 200_000 };
export const NORMAL = { scaleResolutionDownBy: 1, maxFramerate: 24, maxBitrate: 800_000 };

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
  /** Why my picture is paused other than the camera being off, if it is. */
  myPause: Paused | null = null;
  /** Why their picture is not coming, as they said; null while it is. */
  theirPause: Paused | null = null;
  saver = false;
  private away = false;
  // the call's own mute (setMic), and translations playing now (holdMic)
  private micOn = true;
  private micHeld = 0;
  private watch = new LinkWatch();
  private stats: ReturnType<typeof setInterval> | null = null;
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
        case 'cam':
          this.theirPause = signal.on ? null : signal.why ?? 'off';
          this.changed();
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
    // muted before video started, or a translation is playing: the microphone starts that way
    this.applyMic();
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
      if (s === 'connected') {
        this.set('live');
        this.applySaver();
        this.startWatching();
        // went to the background while connecting: they should know why there is no picture
        if (this.away) this.updatePicture();
      }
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
    this.updatePicture();
  }

  /** Sends my picture or not, and tells them why not, so they see a reason instead of a frozen frame. */
  private updatePicture() {
    const why: Paused | null = !this.cameraOn ? 'off' : this.away ? 'away' : this.watch.paused ? 'weak' : null;
    this.myPause = why === 'off' ? null : why;
    for (const t of this.local?.getVideoTracks() ?? []) t.enabled = !why;
    if (this.state !== 'idle') this.send(why ? { t: 'cam', on: false, why } : { t: 'cam', on: true });
    this.changed();
  }

  /** The app went to the background (true) or came back: the camera rests meanwhile, saving battery. */
  setAway(away: boolean) {
    if (this.away === away) return;
    this.away = away;
    if (this.state !== 'idle') this.updatePicture();
  }

  /** Try my picture again after the connection paused it. */
  retryVideo() {
    this.watch.reset();
    this.updatePicture();
  }

  /** Data saver on or off; applies straight away to a running call. */
  setSaver(on: boolean) {
    this.saver = on;
    this.applySaver();
  }

  private async applySaver() {
    const sender = this.pc?.getSenders?.().find((s: any) => s.track?.kind === 'video');
    if (!sender?.getParameters || !sender.setParameters) return;
    try {
      const params = sender.getParameters();
      const want = this.saver ? SAVER : NORMAL;
      if (!params.encodings?.length) params.encodings = [{}];
      for (const e of params.encodings) Object.assign(e, want);
      await sender.setParameters(params);
    } catch {
      // not supported here: the picture stays as it is
    }
  }

  private startWatching() {
    if (this.stats || !this.pc?.getStats) return;
    const pc = this.pc;
    this.stats = setInterval(async () => {
      if (this.pc !== pc) return;
      try {
        const report = await pc.getStats();
        // with the camera off or in the background, nothing is being tried: no reading
        if (!this.cameraOn || this.away) return;
        const change = this.watch.sample(linkQuality(report));
        if (change) this.updatePicture();
      } catch {}
    }, STATS_EVERY_MS);
  }

  /** The microphone for the video call, following the translated call's own mute. */
  setMic(on: boolean) {
    this.micOn = on;
    this.applyMic();
  }

  /**
   * Echo protection: while my phone speaks a translation of their words, my microphone sends nothing
   * over video, so they never hear their own words come back translated, whatever the phone's echo
   * cancellation does. (The translation plays through the phone's media player, outside WebRTC's own
   * echo cancellation.) Speech recognition has its own microphone and keeps listening.
   * Returns the release; each hold is released once, and several can overlap.
   */
  holdMic(): () => void {
    this.micHeld++;
    this.applyMic();
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.micHeld = Math.max(0, this.micHeld - 1);
      this.applyMic();
    };
  }


  private applyMic() {
    for (const t of this.local?.getAudioTracks() ?? []) t.enabled = this.micOn && this.micHeld === 0;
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
    if (this.stats) clearInterval(this.stats);
    this.stats = null;
    this.watch.reset();
    this.myPause = null;
    this.theirPause = null;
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
