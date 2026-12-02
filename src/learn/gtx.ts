// The free translation endpoint, asked for more than the translation: romanised pronunciation for
// non-Latin scripts, dictionary entries (related words with their meanings) and example sentences.
// Parsing is pure, so it can be unit-tested against saved responses.

export type Entry = { word: string; meanings: string[]; pos: string };
export type GtxResult = {
  text: string;
  /** romanised pronunciation of the translation, for scripts that are not Latin */
  translit?: string;
  /** other words for it in the target language, with their meanings back in the source */
  entries: Entry[];
  /** example sentences in the source language that use it */
  examples: string[];
  /** synonyms in the source language */
  synonyms: string[];
};

const LATIN_ONLY = /^[\p{Script=Latin}\p{P}\p{S}\p{N}\p{M}\s]*$/u;

/** Whether text needs a romanised pronunciation guide (it is not written in the Latin alphabet). */
export function needsTranslit(text: string): boolean {
  return !!text.trim() && !LATIN_ONLY.test(text);
}

const plain = (html: string) => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

/** Reads a response from translate_a/single with dj=1. */
export function parseGtx(data: any): GtxResult {
  const sentences: any[] = Array.isArray(data?.sentences) ? data.sentences : [];
  const text = sentences.map((s) => (typeof s?.trans === 'string' ? s.trans : '')).join('').trim();
  const rom = sentences.map((s) => (typeof s?.translit === 'string' ? s.translit : '')).join(' ').trim();
  const entries: Entry[] = [];
  for (const group of Array.isArray(data?.dict) ? data.dict : []) {
    for (const e of Array.isArray(group?.entry) ? group.entry : []) {
      if (typeof e?.word !== 'string' || entries.some((x) => x.word === e.word)) continue;
      entries.push({ word: e.word, pos: String(group.pos ?? ''), meanings: (e.reverse_translation ?? []).slice(0, 4) });
    }
  }
  const examples = (data?.examples?.example ?? [])
    .map((x: any) => (typeof x?.text === 'string' ? plain(x.text) : ''))
    .filter(Boolean);
  const synonyms: string[] = [];
  for (const set of Array.isArray(data?.synsets) ? data.synsets : [])
    for (const e of set?.entry ?? []) for (const w of e?.synonym ?? []) if (!synonyms.includes(w)) synonyms.push(w);
  return { text, translit: rom && needsTranslit(text) ? rom : undefined, entries, examples, synonyms };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Translation with pronunciation, and dictionary data when `rich`. When the service says to
 * slow down (HTTP 429), it waits and tries again, longer each time.
 */
export async function gtx(text: string, from: string, to: string, rich = false): Promise<GtxResult> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await gtxOnce(text, from, to, rich);
    } catch (e) {
      const limited = e instanceof Error && e.message === 'HTTP 429';
      if (!limited || attempt >= 4) throw e;
      await sleep(1500 * 2 ** attempt);
    }
  }
}

async function gtxOnce(text: string, from: string, to: string, rich: boolean): Promise<GtxResult> {
  const kinds = rich ? ['t', 'rm', 'bd', 'ex', 'ss'] : ['t', 'rm'];
  const url =
    'https://translate.googleapis.com/translate_a/single?client=gtx&dj=1' +
    kinds.map((k) => `&dt=${k}`).join('') +
    `&sl=${encodeURIComponent(from)}&tl=${encodeURIComponent(to)}&q=${encodeURIComponent(text)}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return parseGtx(await res.json());
  } finally {
    clearTimeout(timer);
  }
}
