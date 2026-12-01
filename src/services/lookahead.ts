// Translating ahead in a call. While someone is still talking, their phone sends what it has
// heard so far; the listening phone translates it straight away (shown as a live caption) and,
// once the words stop changing, also fetches the voice for it. When the finished phrase arrives
// a moment later it is almost always the same text, so its translation and voice are already
// cached and it is spoken at once instead of after two more round trips.
// No React Native imports: the timing logic is unit-tested.

import { enoughToPreview } from './commit';

type Timer = ReturnType<typeof setTimeout>;

/**
 * In a call, a pause this long sends what was said so far. Long enough that most phrases arrive
 * whole (fragments translate badly), and translating ahead hides the wait.
 */
export const CALL_PAUSE_MS = 1100;

/**
 * Sends a speaker's unfinished words at most every `gap` ms. The latest words are never
 * dropped: if they arrive inside the gap they go out when it ends.
 */
export function partialSender(send: (text: string) => void, gap = 300) {
  let last = '';
  let lastAt = 0;
  let pending: string | null = null;
  let timer: Timer | null = null;
  const flush = () => {
    timer = null;
    if (pending === null) return;
    const text = pending;
    pending = null;
    if (text === last) return;
    last = text;
    lastAt = Date.now();
    send(text);
  };
  return {
    push(text: string) {
      const clean = text.trim();
      // a single word is usually still changing, and an empty one means the phrase was sent
      if (!enoughToPreview(clean)) {
        pending = null;
        if (!clean) last = '';
        return;
      }
      pending = clean;
      const wait = gap - (Date.now() - lastAt);
      if (wait <= 0) flush();
      else if (!timer) timer = setTimeout(flush, wait);
    },
    cancel() {
      if (timer) clearTimeout(timer);
      timer = null;
      pending = null;
      last = '';
    },
  };
}

/**
 * Whether the engine handed the words back as they were: what happens when the source
 * language it was told is not the one actually spoken (someone who picked Italian but speaks
 * English). Short replies such as "OK" or a name can rightly stay the same, so those never count.
 */
export function looksUntranslated(source: string, translated: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const a = norm(source);
  return a.split(' ').filter(Boolean).length >= 3 && a === norm(translated);
}

export type Ahead = {
  /** Unfinished words from one speaker; `null` clears their live caption. */
  partial(from: string, text: string | null, lang: string, to: string): void;
  stop(): void;
};

/**
 * Translates each speaker's unfinished words as they come in, keeping only the newest result,
 * and prefetches the voice once the words have been stable for `settle` ms.
 */
export function lookahead(deps: {
  /** `speaker` is who said it, so the translation can follow their own settings */
  translate: (text: string, from: string, to: string, speaker: string) => Promise<{ text: string }>;
  prefetch: (text: string, lang: string) => void;
  onLive: (from: string, translated: string | null) => void;
  debounce?: number;
  settle?: number;
}): Ahead {
  const debounce = deps.debounce ?? 120;
  const settle = deps.settle ?? 280;
  const timers = new Map<string, Timer>();
  const settleTimers = new Map<string, Timer>();
  const seq = new Map<string, number>();
  const clear = (map: Map<string, Timer>, from: string) => {
    const tm = map.get(from);
    if (tm) clearTimeout(tm);
    map.delete(from);
  };
  return {
    partial(from, text, lang, to) {
      clear(timers, from);
      clear(settleTimers, from);
      const n = (seq.get(from) ?? 0) + 1;
      seq.set(from, n);
      if (!text || !text.trim()) {
        deps.onLive(from, null);
        return;
      }
      timers.set(
        from,
        setTimeout(async () => {
          timers.delete(from);
          try {
            const out = await deps.translate(text, lang, to, from);
            if (seq.get(from) !== n) return; // newer words came in meanwhile
            deps.onLive(from, out.text);
            settleTimers.set(
              from,
              setTimeout(() => {
                settleTimers.delete(from);
                if (seq.get(from) === n) deps.prefetch(out.text, to);
              }, settle)
            );
          } catch {
            // the finished phrase will be translated anyway
          }
        }, debounce)
      );
    },
    stop() {
      for (const tm of [...timers.values(), ...settleTimers.values()]) clearTimeout(tm);
      timers.clear();
      settleTimers.clear();
      seq.clear();
    },
  };
}
