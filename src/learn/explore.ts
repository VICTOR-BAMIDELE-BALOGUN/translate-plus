// Practise a word: type a word or phrase in your own language and get it in the language being
// learnt, other words for it, and example sentences that use it, each ready to save for review.
import { gtx, type GtxResult } from './gtx';

export type PracticeItem = {
  /** in the language being learnt: what is said and reviewed */
  back: string;
  /** in my language: the prompt */
  front: string;
  /** romanised pronunciation, for scripts that are not Latin */
  say?: string;
  kind: 'main' | 'word' | 'sentence';
};

// Sentence patterns by word type, used when the dictionary has too few real examples.
// Kept simple and neutral so they translate cleanly.
const TEMPLATES: Record<string, string[]> = {
  noun: ['Where is the {x}?', 'I need the {x}.', 'Is the {x} ready?', 'I would like to talk about the {x}.'],
  verb: ['I want to {x}.', 'Can you {x}, please?', 'We need to {x} today.', 'I do not want to {x}.'],
  adjective: ['It is very {x}.', 'Is it {x}?', 'It is not {x}.', 'Everything here is {x}.'],
  adverb: ['Please do it {x}.', 'She speaks {x}.', 'Not so {x}, please.'],
};

/** Example sentences built from an English word, for its word type; none for longer phrases. */
export function templateSentences(english: string, pos: string): string[] {
  const word = english.trim().replace(/[.?!]+$/, '');
  if (!word || word.split(/\s+/).length > 3) return [];
  const list = TEMPLATES[pos] ?? TEMPLATES.noun;
  return list.map((tpl) => tpl.replace('{x}', pos === 'verb' ? word.replace(/^to\s+/i, '') : word.toLowerCase()));
}

/** The items for one look-up, best first, with no repeats. Pure: takes what the engine returned. */
export function collect(query: string, main: GtxResult, sentences: { back: string; front: string; say?: string }[]): PracticeItem[] {
  const items: PracticeItem[] = [];
  const seen = new Set<string>();
  const add = (item: PracticeItem) => {
    const k = item.back.trim().toLowerCase();
    if (!k || seen.has(k)) return;
    seen.add(k);
    items.push(item);
  };
  add({ kind: 'main', back: main.text, front: query.trim(), say: main.translit });
  // words whose meanings include what was typed come first; rarer senses ("decree" for
  // "appointment") only fill in when there are few
  const q = query.trim().toLowerCase();
  const onTopic = main.entries.filter((e) => e.meanings.some((m) => m.toLowerCase() === q));
  const others = main.entries.filter((e) => !onTopic.includes(e));
  const words = [...onTopic.slice(0, 6), ...others.slice(0, Math.max(0, 3 - onTopic.length))];
  for (const e of words) add({ kind: 'word', back: e.word, front: e.meanings.slice(0, 3).join(', ') || query });
  for (const s of sentences) add({ kind: 'sentence', ...s });
  return items;
}

/**
 * Looks a word or phrase up. `from` is the language it is typed in (mine), `to` the one being
 * learnt. Needs the internet.
 */
export async function practise(query: string, from: string, to: string): Promise<PracticeItem[]> {
  const main = await gtx(query, from, to, true);
  if (!main.text) return [];
  // real examples first: the dictionary has them for English words
  // the dictionary's examples are in the language typed in; the fallback patterns are English
  let sources = main.examples.slice(0, 5).map((text) => ({ text, lang: from }));
  if (sources.length < 3) {
    // too few: build some from the word in English, by its word type
    const english = from === 'en' ? query : (await gtx(query, from, 'en')).text;
    const pos = main.entries[0]?.pos || 'noun';
    sources = [...sources, ...templateSentences(english, pos).map((text) => ({ text, lang: 'en' }))].slice(0, 5);
  }
  // one at a time: gentle on the free service, which refuses bursts
  const sentences: { back: string; front: string; say?: string }[] = [];
  for (const { text, lang } of sources) {
    const there = await gtx(text, lang, to);
    // the prompt in my own language
    const front = lang === from ? text : (await gtx(text, lang, from)).text;
    sentences.push({ back: there.text, front, say: there.translit });
  }
  return collect(query, main, sentences);
}
