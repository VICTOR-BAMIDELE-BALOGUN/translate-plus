// Which languages work fully privately: heard, translated and spoken on the phone, with nothing
// sent to any service. Pure, so it can be unit-tested; privacy.ts gathers the phone's facts.

/** ready: works on the phone · missing: the phone could, once something is downloaded · unsupported: not possible */
export type Part = 'ready' | 'missing' | 'unsupported';

export type Coverage = {
  /** on-device translation model (ML Kit) */
  translation: Part;
  /** on-device speech recognition */
  speech: Part;
  /** a voice installed on the phone */
  voice: Part;
  /** all three ready */
  private: boolean;
};

export type DeviceFacts = {
  /** the app can translate on the phone at all (not the web version) */
  canTranslateOffline: boolean;
  /** the phone can recognise speech without the internet (Android 13 or newer) */
  canRecogniseOffline: boolean;
  /** languages whose translation model has been downloaded */
  downloaded: string[];
  /** speech recognition locales installed on the phone, e.g. "it-IT" */
  recognition: string[];
  /** languages of the voices installed on the phone, e.g. "it-IT" */
  voices: string[];
};

const base = (locale: string) => locale.toLowerCase().replace('_', '-').split('-')[0];

/** Whether a list of phone locales has one for this language ("it-IT" covers "it"). */
function has(list: string[], locale: string): boolean {
  const want = base(locale);
  // Hebrew and Filipino have two codes in use
  const alias: Record<string, string[]> = { he: ['iw'], iw: ['he'], fil: ['tl'], tl: ['fil'] };
  const ok = [want, ...(alias[want] ?? [])];
  return list.some((l) => ok.includes(base(l)));
}

/**
 * How private a language is on this phone. `supported` says whether an on-device translation
 * model exists for it at all; translation between two languages goes through English on the
 * phone, so English must be downloaded too.
 */
export function coverageFor(code: string, speechLocale: string, supported: boolean, facts: DeviceFacts): Coverage {
  const translation: Part =
    !facts.canTranslateOffline || !supported
      ? 'unsupported'
      : facts.downloaded.includes(code) && facts.downloaded.includes('en')
      ? 'ready'
      : 'missing';
  const speech: Part = !facts.canRecogniseOffline ? 'unsupported' : has(facts.recognition, speechLocale) ? 'ready' : 'missing';
  const voice: Part = has(facts.voices, speechLocale) ? 'ready' : 'missing';
  return { translation, speech, voice, private: translation === 'ready' && speech === 'ready' && voice === 'ready' };
}

/**
 * Languages that have become fully private since the last check. The first check only records
 * what is there: nothing has "become" private yet.
 */
export function newlyPrivate(before: string[] | null, now: string[]): string[] {
  if (before === null) return [];
  return now.filter((code) => !before.includes(code));
}
