import AsyncStorage from '@react-native-async-storage/async-storage';
import { PUBLIC_RELAY, RELAY_URL } from './config';
import { useSyncExternalStore } from 'react';
import { archiveSession, MAX_SESSION_LINES, type CaptionLine, type CaptionSession, type QuickPhrase } from './services/phonecall';
import { addCard, cardSides, grade, isSaved, newCard, type Card } from './learn/review';
import { normalizeThemeId } from './themes';

export type ClonedVoice = { id: string; title: string };
export type Settings = {
  displayName: string;
  uiLang: string; // the app's own language; 'auto' follows the phone
  myLang: string; // language I speak and read
  targetLang: string; // default language I translate into
  autoTranslateChats: boolean;
  showOriginal: boolean;
  showHeard: boolean; // calls and chats: under what I say, what they get and what it means back in my language
  arrivalSound: boolean; // calls and chats: a soft tone when a translation of what they said arrives
  // video calls: what they say reaches me as subtitles over the video, a translated voice, or both
  videoTranslation: 'both' | 'subtitles' | 'voice';
  subtitleSize: 's' | 'm' | 'l';
  subtitleTop: boolean; // subtitles at the top of the video instead of the bottom
  videoDataSaver: boolean; // video: smaller picture, fewer frames, at most 200 kbit/s (videocore.ts SAVER)
  subtitleOriginal: boolean; // their own words, smaller, under the translated subtitle
  hearOriginalVoice: boolean; // video calls: their real voice too (quietly under the translation); off: only the translated voice
  callInMyVoice: boolean; // calls: the other person hears my translated words in my cloned voice (myvoice.ts)
  hearClonedVoices: boolean; // calls: play the other person's cloned voice when they send one
  privateMode: boolean; // hear, translate and speak on the phone only; nothing goes to an online service
  aiTranslate: boolean; // premium: calls translated by Claude through the app's server, with context
  crashReports: boolean; // send crash details (no conversation text) to the app's server; opt-in
  learnLang: string; // the language being learnt in Learn; '' follows the language I translate into
  voiceConsentAt: number; // when the user consented to their voice being sent to Fish Audio for cloning (0: never)
  privacyNoticeSeen: boolean; // the one-time privacy notice was shown and acknowledged
  privateReady: string[] | null; // languages fully private at the last check (null: never checked)
  autoSpeak: boolean;
  speechRate: number;
  voiceMode: 'natural' | 'system' | 'clone';
  voicePicked: boolean; // the user chose voiceMode themselves (before 'natural' existed, 'system' was just the default)
  voices: ClonedVoice[]; // max 3 slots
  activeVoiceId: string | null;
  fishModel: string;
  pauseMicWhileSpeaking: boolean;
  onDeviceRecognition: boolean;
  // 'accurate': Google's recogniser with its own microphone handling, the same as voice typing
  // (best recognition, a short gap between sentences); 'continuous': the app records and feeds
  // the recogniser itself, never pausing, with the boost and noise reduction below
  micMode: 'accurate' | 'continuous';
  micBoost: boolean; // raise quiet speech before recognition (Android 13+, continuous mode)
  noiseReduction: boolean; // the phone's noise suppression on the mic (Android 13+)
  quickSend: boolean; // calls: send what was said at each short pause, not only at the end of a sentence
  // calls: use the phone's own voice instead of the native speaker's. Off by default since 1.3:
  // the phone may list a voice it has not downloaded, and then it reads with an English accent
  callPhoneVoice: boolean;
  accents: Record<string, string>; // language code -> chosen regional locale
  sentencePause: number; // ms of silence before a sentence counts as finished
  provider: 'google' | 'mymemory';
  register: 'auto' | 'formal' | 'informal';
  translationMode: 'online' | 'offlineFirst' | 'offlineOnly';
  offlineLanguages: string[];
  theme: string; // a theme id from theme.ts
  followSystem: boolean;
  captionSize: number;
  // Live tab: where the sound comes from (everything the phone plays, or the microphone)
  liveSource: 'device' | 'mic';
  liveFrom: string; // the language heard, 'auto' to detect it (even when it changes)
  liveTo: string | null; // what the floating window translates into (null = myLang)
  liveOpacity: number; // the floating window's background, 0.1–1
  liveSaveAudio: boolean; // keep the translation read aloud, to export later
  phoneCallMode: boolean; // Captions: type replies that are spoken into a speakerphone call
  customPhrases: QuickPhrase[]; // my own one-tap replies for phone-call mode
  listenLanguages: string[]; // the languages expected in a conversation
  paneLayout: 'stacked' | 'side';
  brokerUrl: string;
  linkBase: string;
};

// the app's own relay once it has a server (src/config.ts), else the free public one
export const DEFAULT_BROKER = RELAY_URL;

/** Fish Audio's text-to-speech model for cloned voices ($15 per million characters, December 2026). */
export const FISH_MODEL = 's2.1-pro';
const OLD_FREE_FISH_MODEL = 's2.1-pro-free';

export const DEFAULT_SETTINGS: Settings = {
  displayName: 'Me',
  uiLang: 'auto',
  myLang: 'en',
  targetLang: 'it',
  autoTranslateChats: true,
  showOriginal: true,
  showHeard: true,
  arrivalSound: true,
  videoTranslation: 'both',
  subtitleSize: 'm',
  subtitleTop: false,
  subtitleOriginal: false,
  hearOriginalVoice: false,
  videoDataSaver: false,
  callInMyVoice: false,
  hearClonedVoices: true,
  privateMode: false,
  aiTranslate: false,
  crashReports: false,
  learnLang: '',
  voiceConsentAt: 0,
  privacyNoticeSeen: false,
  privateReady: null,
  autoSpeak: true,
  speechRate: 1.0,
  voiceMode: 'natural',
  voicePicked: false,
  voices: [],
  activeVoiceId: null,
  // Fish Audio's paid model; the free 's2.1-pro-free' was only for testing (until 30 November 2026)
  fishModel: FISH_MODEL,
  pauseMicWhileSpeaking: true,
  onDeviceRecognition: false,
  micMode: 'accurate',
  micBoost: true,
  noiseReduction: true,
  quickSend: false, // whole sentences translate far more accurately than pieces; on is quicker
  callPhoneVoice: false,
  accents: {},
  sentencePause: 1500,
  provider: 'google',
  register: 'auto',
  translationMode: 'offlineFirst',
  offlineLanguages: [],
  theme: 'deep-blue-glass',
  followSystem: false,
  captionSize: 22,
  liveSource: 'device',
  liveFrom: 'auto',
  liveTo: null,
  liveOpacity: 0.85,
  liveSaveAudio: true,
  phoneCallMode: false,
  customPhrases: [],
  listenLanguages: [],
  paneLayout: 'stacked',
  brokerUrl: DEFAULT_BROKER,
  linkBase: '',
};

export type HistoryItem = { id: string; from: string; to: string; source: string; result: string; ts: number };
export type Room = { code: string; name: string; createdAt: number };
export type ChatMessage = {
  id: string; from: string; name: string; kind: 'chat' | 'call';
  text: string; lang: string; translated?: string; ts: number; mine: boolean;
  clonedVoice?: boolean; // their line was played in their own cloned voice
  /** mine only: the translation the other person gets, and what it means back in my language */
  heard?: string;
  heardMeans?: string;
  /** this message corrects the one with this id */
  fixes?: string;
  /** a later message corrected this one */
  fixedBy?: string;
  /** mine only: said while the connection was down, waiting to go out */
  pending?: boolean;
};

type State = {
  ready: boolean;
  deviceId: string;
  settings: Settings;
  history: HistoryItem[];
  rooms: Room[];
  messages: Record<string, ChatMessage[]>;
  captionLive: CaptionSession | null; // the Captions conversation in progress (survives tab switches)
  captionSessions: CaptionSession[]; // finished ones, newest first
  cards: Card[]; // saved phrases for review, newest first
};

const KEY = 'translateplus.state.v1';
const MAX_HISTORY = 50;
const MAX_MESSAGES = 200;

let state: State = { ready: false, deviceId: '', settings: DEFAULT_SETTINGS, history: [], rooms: [], messages: {}, captionLive: null, captionSessions: [], cards: [] };
const listeners = new Set<() => void>();
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function emit() {
  listeners.forEach((l) => l());
}

function persist() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const { ready, ...rest } = state;
    AsyncStorage.setItem(KEY, JSON.stringify(rest)).catch(() => {});
  }, 300);
}

function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  emit();
  persist();
}

export function newId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

export async function loadStore(): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (raw) {
      const saved = JSON.parse(raw);
      state = {
        ...state,
        ...saved,
        settings: { ...DEFAULT_SETTINGS, ...(saved.settings ?? {}) },
      };
    }
  } catch {
    // corrupted storage: start clean rather than crash
  }
  // the app now has its own relay: anyone still on the old public default moves with everyone
  // else, or they could not reach people who joined through the new one
  if (state.settings.brokerUrl === PUBLIC_RELAY && RELAY_URL !== PUBLIC_RELAY) {
    state = { ...state, settings: { ...state.settings, brokerUrl: RELAY_URL } };
  }
  // the free test model was the default until December 2026: everyone moves to the paid one
  if (state.settings.fishModel === OLD_FREE_FISH_MODEL) {
    state = { ...state, settings: { ...state.settings, fishModel: FISH_MODEL } };
  }
  // 'system' was the only default before the native-speaker voice existed: move those users over
  if (state.settings.voiceMode === 'system' && !state.settings.voicePicked) {
    state = { ...state, settings: { ...state.settings, voiceMode: 'natural' } };
  }
  // settings saved before themes had names: 'system' meant follow the phone
  const saved = state.settings.theme;
  if (saved === 'system' || saved === 'dark' || saved === 'light') {
    state = {
      ...state,
      settings: {
        ...state.settings,
        theme: saved === 'light' ? 'daylight-glass' : 'deep-blue-glass',
        followSystem: saved === 'system',
      },
    };
  }
  // themes from before the 1.2 redesign map onto the nearest new theme
  const themeId = normalizeThemeId(state.settings.theme);
  if (themeId !== state.settings.theme) state = { ...state, settings: { ...state.settings, theme: themeId } };
  if (!state.deviceId) state = { ...state, deviceId: newId() };
  state = { ...state, ready: true };
  emit();
  persist();
}

export const getState = () => state;
export const getSettings = () => state.settings;
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useStore(): State {
  return useSyncExternalStore(subscribe, getState, getState);
}
export function useSettings(): Settings {
  return useStore().settings;
}

export function updateSettings(patch: Partial<Settings>) {
  set({ settings: { ...state.settings, ...patch } });
}

export function addHistory(item: Omit<HistoryItem, 'id' | 'ts'>) {
  const next = [{ ...item, id: newId(), ts: Date.now() }, ...state.history].slice(0, MAX_HISTORY);
  set({ history: next });
}
export function clearHistory() {
  set({ history: [] });
}

export function addRoom(room: Room) {
  if (state.rooms.some((r) => r.code === room.code)) return;
  set({ rooms: [room, ...state.rooms] });
}
export function removeRoom(code: string) {
  const messages = { ...state.messages };
  delete messages[code];
  set({ rooms: state.rooms.filter((r) => r.code !== code), messages });
}

export function addMessage(code: string, msg: ChatMessage) {
  const list = state.messages[code] ?? [];
  if (list.some((m) => m.id === msg.id)) return;
  set({ messages: { ...state.messages, [code]: [...list, msg].slice(-MAX_MESSAGES) } });
}
export function patchMessage(code: string, id: string, patch: Partial<ChatMessage>) {
  const list = state.messages[code] ?? [];
  set({ messages: { ...state.messages, [code]: list.map((m) => (m.id === id ? { ...m, ...patch } : m)) } });
}

/**
 * Everything the app keeps on this phone, as readable JSON: the right to a copy of your data
 * (GDPR Art. 15 and 20, NDPA s. 34 and 38). Secrets live in the phone's keystore, not here.
 */
export function exportData(): string {
  const { ready, captionLive, ...kept } = state;
  return JSON.stringify(
    { exportedAt: new Date().toISOString(), app: 'Translate+', note: 'Everything Translate+ keeps on this phone.', ...kept, captionLive },
    null,
    2
  );
}

export function resetAll() {
  set({ settings: DEFAULT_SETTINGS, history: [], rooms: [], messages: {}, captionLive: null, captionSessions: [], cards: [] });
}

// ---------- Captions sessions ----------

/** Changes the live session's lines, starting a session if there is none. */
export function updateCaptionLines(
  fn: (lines: CaptionLine[]) => CaptionLine[],
  meta: { theirLang: string; myLang: string; callMode: boolean }
) {
  const now = Date.now();
  const live: CaptionSession = state.captionLive ?? { id: newId(), startedAt: now, updatedAt: now, lines: [], ...meta };
  const lines = fn(live.lines).slice(-MAX_SESSION_LINES);
  if (!lines.length && !state.captionLive) return;
  // a call that starts part-way through a captions session marks the whole session as a call
  set({ captionLive: { ...live, ...meta, callMode: live.callMode || meta.callMode, lines, updatedAt: now } });
}

/** Ends the live session and keeps it with the saved ones; returns it (null if empty). */
export function finishCaptionSession(): CaptionSession | null {
  const live = state.captionLive;
  if (!live) return null;
  set({ captionLive: null, captionSessions: archiveSession(state.captionSessions, live) });
  return live.lines.length ? live : null;
}

export function deleteCaptionSession(id: string) {
  set({ captionSessions: state.captionSessions.filter((s) => s.id !== id) });
}

// ---------- Saved phrases ----------

/** Saves a translation for review; returns false when there is nothing to learn or it is already saved. */
export function saveCard(original: string, originalLang: string, translated: string, translatedLang: string): boolean {
  const sides = cardSides(original, originalLang, translated, translatedLang, state.settings.myLang);
  if (!sides || isSaved(state.cards, sides.back, sides.lang)) return false;
  set({ cards: addCard(state.cards, newCard(newId(), sides.front, sides.back, sides.lang, Date.now())) });
  return true;
}

/** Saves a phrase whose sides are already known (the phrasebook). Saving it again removes it. */
export function toggleCard(front: string, back: string, lang: string) {
  if (isSaved(state.cards, back, lang)) {
    const key = back.trim().toLowerCase();
    set({ cards: state.cards.filter((c) => !(c.back.toLowerCase() === key && c.lang === lang)) });
  } else set({ cards: addCard(state.cards, newCard(newId(), front, back, lang, Date.now())) });
}

export function gradeCard(id: string, remembered: boolean) {
  set({ cards: state.cards.map((c) => (c.id === id ? grade(c, remembered, Date.now()) : c)) });
}

export function deleteCard(id: string) {
  set({ cards: state.cards.filter((c) => c.id !== id) });
}
