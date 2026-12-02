// Chooses between the on-device model and the online services, by the user's setting.
import { getSettings } from '../store';
import { chooseRoute, translate as onlineTranslate, warmUp as onlineWarmUp, type TranslateResult } from './translate';
import { offlineAvailable, offlineSupported, offlineTranslate } from './offline';
import { addressesGroup, canCorrect, correctItalian, detectRegister, hasRegister, singularItalian, steerSource, type Detected, type Register } from './register';
import { looksUntranslated } from './lookahead';
import { segmentByLanguage } from './detect';
import { t } from '../i18n/t';
import { APP_TOKEN, SERVER_URL } from '../config';

export type SmartResult = TranslateResult & {
  offline?: boolean;
  /** What register the translation actually came out in, where that is knowable. */
  register?: Detected;
  /** True when the text was corrected after the engine returned the wrong register. */
  registerCorrected?: boolean;
  /** Every language found in the source, when it turned out to hold more than one. */
  languages?: string[];
};

const supported = (code: string) => offlineAvailable() && offlineSupported(code);

/** Private mode translates on the phone only, whatever the offline setting says. */
const modeOf = (s: ReturnType<typeof getSettings>) => (s.privateMode ? 'offlineOnly' : s.translationMode);

/** Opens the online connections a call will use, except in Private mode, where nothing goes online. */
export function warmUp(to: string) {
  if (!getSettings().privateMode) onlineWarmUp(to);
}

export function canGoOffline(from: string, to: string): boolean {
  const s = getSettings();
  return chooseRoute(modeOf(s), from, to, supported, s.offlineLanguages).use === 'offline';
}

/** Applies the chosen register to a finished translation, and reports what it ended up as. */
function settleRegister(out: SmartResult, to: string, want: 'auto' | 'formal' | 'informal', source = ''): SmartResult {
  if (!hasRegister(to) || !out.text) return out;
  // talking to one person: the engine's plural "voi" becomes Lei or tu, even where the rest of
  // the sentence already came out right ("Potrebbe dirmi se siete liberi")
  const group = addressesGroup(source);
  if (want !== 'auto' && canCorrect(to) && !group) {
    const single = singularItalian(out.text, want);
    if (single !== out.text) out = { ...out, text: single, registerCorrected: true };
  }
  if (want !== 'auto' && detectRegister(out.text, to) !== want && canCorrect(to)) {
    const fixed = correctItalian(out.text, want, { group });
    // the correction was deliberate, so report what we made it, not what the
    // detector can see: polite forms like "può" are ambiguous on their own
    if (fixed !== out.text) return { ...out, text: fixed, register: want, registerCorrected: true };
  }
  return { ...out, register: detectRegister(out.text, to), registerCorrected: !!out.registerCorrected };
}

/** With auto-detect on, assume the person is writing in their own language. */
function sourceForSteering(from: string): string {
  return from === 'auto' ? getSettings().myLang : from;
}

/**
 * Text that switches language part-way through is translated a block at a time,
 * each with its own source language, then joined back together. A single-language
 * message costs exactly one request, as before.
 */
async function translateMixed(clean: string, to: string): Promise<SmartResult | null> {
  const blocks = segmentByLanguage(clean);
  const languages = [...new Set(blocks.map((b) => b.lang).filter(Boolean) as string[])];
  if (languages.length < 2) return null;

  const parts: string[] = [];
  const results: SmartResult[] = [];
  for (const block of blocks) {
    if (block.lang === to) {
      parts.push(block.text); // already in the target language, leave it alone
      continue;
    }
    const out = await translateOne(block.text, block.lang ?? 'auto', to);
    parts.push(out.text);
    results.push(out);
  }
  // report what actually did the work: offline only if every block was done on the device
  const online = results.find((r) => !r.offline);
  return {
    text: parts.join(' '),
    provider: online ? online.provider : 'none',
    offline: results.length > 0 && !online,
    languages,
  };
}

async function translateOne(text: string, from: string, to: string): Promise<SmartResult> {
  const s = getSettings();
  const route = chooseRoute(modeOf(s), from, to, supported, s.offlineLanguages);
  // "Offline only" must never fall through to the network, even for one block of a mixed message
  if (route.use === 'error') throw new Error(route.reason);
  if (route.use === 'offline') {
    try {
      return { text: await offlineTranslate(text, from, to), detected: from, provider: 'none', offline: true };
    } catch {
      if (modeOf(s) === 'offlineOnly') throw new Error(t('Offline translation failed for part of this text.'));
    }
  }
  return onlineTranslate(text, from, to, s.provider);
}

export type TranslateOptions = {
  /** How to address the reader. Defaults to this phone's setting, which is right for my own words. */
  register?: Register;
  /**
   * Translate as another phone with default settings would: online, with the default engine,
   * whatever this phone's offline languages and engine choice are. Used to preview what the
   * other person gets.
   */
  asDefault?: boolean;
};

export async function translate(text: string, from: string, to: string, opts: TranslateOptions = {}): Promise<SmartResult> {
  const clean = text.trim();
  if (!clean) return { text: '', provider: 'none' };
  const s = getSettings();
  const want = opts.register ?? s.register;

  if (from === 'auto') {
    const mixed = await translateMixed(clean, to);
    if (mixed) return settleRegister(mixed, to, want, clean);
  }
  if (opts.asDefault && !s.privateMode) {
    const out = await onlineTranslate(steerSource(clean, sourceForSteering(from), want), from, to, 'google');
    return settleRegister(out, to, want, clean);
  }
  const route = chooseRoute(modeOf(s), from, to, supported, s.offlineLanguages);

  if (route.use === 'offline') {
    try {
      const out = await offlineTranslate(steerSource(clean, sourceForSteering(from), want), from, to);
      return settleRegister({ text: out, detected: from, provider: 'none', offline: true }, to, want, clean);
    } catch (e) {
      if (modeOf(s) === 'offlineOnly') {
        throw new Error(
          t('Offline translation failed: {n}. Re-download the language in Settings, or switch to online.', { n: e instanceof Error ? e.message : 'unknown error' })
        );
      }
      // offlineFirst: fall through to the online services
    }
  } else if (route.use === 'error') {
    throw new Error(route.reason);
  }

  const out = await onlineTranslate(steerSource(clean, sourceForSteering(from), want), from, to, s.provider);
  return settleRegister(out, to, want, clean);
}

/**
 * What someone else said or wrote (in a call or chat), into my language.
 * - Their words follow *their* choice of formal or informal, sent with the message: my own
 *   setting is about how I address people, so it must not reshape what they say to me.
 * - If their language setting does not match what they actually spoke, the engine hands the
 *   words back untranslated; then the language is detected instead.
 */
/** A recent line of the call, for context: said by the same person as the new line, or the other. */
export type ContextLine = { who: 'me' | 'them'; text: string };

/** Premium translation can be used: the app has a server, and Private mode is off. */
export function aiAvailable(): boolean {
  return !!SERVER_URL && !getSettings().privateMode;
}

/**
 * Premium translation through the app's server (Claude, with the call's recent lines as context).
 * Null when it is not available or fails, so the free engine takes over at once.
 */
async function aiTranslate(text: string, from: string, to: string, register: Register, context: ContextLine[]): Promise<SmartResult | null> {
  if (!aiAvailable()) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6000);
  try {
    const res = await fetch(SERVER_URL.replace(/\/$/, '') + '/translate', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-app-token': APP_TOKEN },
      body: JSON.stringify({ text, from, to, register: register === 'auto' ? undefined : register, context: context.slice(-6) }),
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    const data = await res.json();
    return typeof data?.text === 'string' && data.text.trim() ? { text: data.text, provider: 'claude' } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * `ai`: the sender pays for premium translation (or I do), so their words go through Claude
 * with `context`; anything that fails falls back to the free engine below.
 */
export async function translateHeard(
  text: string,
  from: string,
  to: string,
  register: Register = 'auto',
  asDefault = false,
  ai?: { context: ContextLine[] }
): Promise<SmartResult> {
  if (ai) {
    const premium = await aiTranslate(text, from, to, register, ai.context);
    if (premium) return premium;
  }
  const out = await translate(text, from, to, { register, asDefault });
  if (from === 'auto' || from.split('-')[0] === to.split('-')[0] || !looksUntranslated(text, out.text)) return out;
  try {
    const again = await translate(text, 'auto', to, { register, asDefault });
    if (!looksUntranslated(text, again.text)) return again;
  } catch {
    // keep the first result
  }
  return out;
}

/**
 * What the other person gets when I say `text`, and what that means back in my language, so a
 * mistranslation shows before it causes confusion. Their phone or page translates my words with
 * translateHeard and my formal/informal choice, online with the default engine (the web page
 * has no offline models), so the same call here gives the same result. Null when we share a
 * language and nothing is translated.
 */
export async function whatTheyHear(
  text: string,
  myLang: string,
  theirLang: string,
  register: Register
): Promise<{ heard: string; means: string } | null> {
  // Private mode sends nothing online, and their side may translate differently anyway
  if (getSettings().privateMode || !text.trim() || myLang.split('-')[0] === theirLang.split('-')[0]) return null;
  const heard = await translateHeard(text, myLang, theirLang, register === 'auto' ? 'auto' : register, true);
  const back = await translate(heard.text, theirLang, myLang, { register: 'auto', asDefault: true });
  return { heard: heard.text, means: back.text };
}
