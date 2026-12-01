// Floating live translation (Android only). On other platforms every call reports "unsupported".
import { requireOptionalNativeModule } from 'expo-modules-core';

export type OverlayState = { state: 'running' | 'stopped' | 'error'; mode?: 'device' | 'mic'; message?: string; code?: number };
export type Transcript = { text: string; isFinal: boolean };
/** A past live translation session: the translation read aloud and its transcript. */
export type Recording = { id: string; started: number; seconds: number; from: string; to: string; lines: number; audio: boolean };

export type StartOptions = {
  mode: 'device' | 'mic';
  /** translation codes, e.g. 'it' → 'en'; from 'auto' detects the language, even when it changes */
  from: string;
  to: string;
  /** speech recognition locale for `from`, e.g. 'it-IT'; '' with 'auto' */
  locale: string;
  /** JSON: [{code, name}] — the languages that can be chosen in the window */
  languages: string;
  /** JSON: {code: name} — names for showing the detected language */
  names: string;
  /** JSON: speech locales to try when detecting */
  hints: string;
  /** the app's translation settings, so the window picks engines the way the Translate tab does */
  translationMode: 'online' | 'offlineFirst' | 'offlineOnly';
  /** JSON: languages downloaded for offline use in Settings */
  offlineLanguages: string;
  provider: 'google' | 'mymemory';
  /** see-through-ness of the window's background, 0.1–1 */
  opacity: number;
  /** keep the translation read aloud, for exporting later */
  saveAudio: boolean;
  autoName: string;
  /** "Speaker {n}", translated; the window puts the number in */
  speaker: string;
  opacityLabel: string;
  notification: string;
  title: string;
  listening: string;
  noLanguage: string;
  minimize: string;
  close: string;
  expand: string;
  compact: string;
  full: string;
  chooseLanguage: string;
  timeLabel: string;
  /** #AARRGGBB colours from the app's theme */
  bg: string; line: string; text: string; sub: string; accent: string; onAccent: string;
  fontSize: number;
  noTranslation: string;
  stopped: string;
};

type Native = {
  isSupported(): boolean;
  isRunning(): boolean;
  canDrawOverlays(): boolean;
  openOverlaySettings(): void;
  start(options: StartOptions): Promise<boolean>;
  stop(): void;
  addListener(event: 'onState', cb: (e: OverlayState) => void): { remove(): void };
  addListener(event: 'onTranscript', cb: (e: Transcript) => void): { remove(): void };
  addListener(event: 'onTarget', cb: (e: { to: string }) => void): { remove(): void };
  addListener(event: 'onOpacity', cb: (e: { opacity: number }) => void): { remove(): void };
  listRecordings(): Promise<Recording[]>;
  deleteRecording(id: string): Promise<void>;
  exportRecording(id: string, share: boolean, title: string): Promise<string>;
};

const native = requireOptionalNativeModule<Native>('LiveOverlay');

export const LiveOverlay = {
  isSupported: () => !!native?.isSupported(),
  isRunning: () => !!native?.isRunning(),
  canDrawOverlays: () => !!native?.canDrawOverlays(),
  openOverlaySettings: () => native?.openOverlaySettings(),
  start: (options: StartOptions) => (native ? native.start(options) : Promise.resolve(false)),
  stop: () => native?.stop(),
  onState: (cb: (e: OverlayState) => void) => native?.addListener('onState', cb) ?? { remove() {} },
  onTarget: (cb: (e: { to: string }) => void) => native?.addListener('onTarget', cb) ?? { remove() {} },
  onOpacity: (cb: (e: { opacity: number }) => void) => native?.addListener('onOpacity', cb) ?? { remove() {} },
  listRecordings: () => (native ? native.listRecordings() : Promise.resolve([] as Recording[])),
  deleteRecording: (id: string) => (native ? native.deleteRecording(id) : Promise.resolve()),
  exportRecording: (id: string, share: boolean, title: string) =>
    native ? native.exportRecording(id, share, title) : Promise.reject(new Error('unsupported')),
};
