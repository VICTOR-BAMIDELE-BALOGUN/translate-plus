// A course for any language without a hand-written one: the English course (course.ts) translated
// once, with polite forms where the language has them and a romanised pronunciation for scripts
// that are not Latin, then kept on the phone so it works offline afterwards.
import { useCallback, useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { COURSE, GENERATED_INTRO } from './course';
import { gtx } from './gtx';
import type { LearnPack, Note, Phrase, Resource } from './types';
import { detectRegister, hasRegister } from '../services/register';
import { langByCode } from '../languages';

const VERSION = 'v1';
const key = (lang: string) => `translateplus.course.${VERSION}.${lang}`;

function notesFor(lang: string): Note[] {
  const notes: Note[] = [
    {
      title: 'How to use this course',
      body:
        'Start with The first twenty and On the phone. Tap a phrase to hear a native voice, then 🎤 to check how you say it, and ☆ to save it: saved phrases come back in Review just before you would forget them. Practice covers the phrases so you can test yourself.',
    },
    {
      title: 'Translated automatically',
      body:
        'These phrases were translated from English by a machine, not written by a teacher. Most are right; a few may be stiff or not what a native speaker would say. Before you rely on one that matters, check it with a native speaker or in the Translate tab.',
    },
  ];
  if (hasRegister(lang)) {
    notes.push({
      title: 'Polite and familiar "you"',
      body:
        'This language has a polite way to say "you" for strangers, officials and older people, and a familiar one for friends. Phrases marked POLITE use the polite form. When unsure, be polite and let the other person suggest the familiar form.',
    });
  }
  return notes;
}

function resourcesFor(lang: string): Resource[] {
  const name = langByCode(lang).name.replace(/\s*\(.*\)$/, '');
  return [
    {
      name: 'Wikivoyage phrasebook',
      what: 'A free, community-written phrasebook with pronunciation notes for travellers.',
      cost: 'Free',
      url: `https://en.wikivoyage.org/w/index.php?search=${encodeURIComponent(name + ' phrasebook')}`,
    },
    {
      name: 'Forvo',
      what: 'Native speakers pronouncing single words, to hear how a word really sounds.',
      cost: 'Free',
      url: 'https://forvo.com',
    },
    {
      name: 'Anki',
      what: 'Free flashcards with spaced repetition, if you want to go beyond the review in this app.',
      cost: 'Free on Android and computers',
      url: 'https://apps.ankiweb.net',
    },
  ];
}

/** Translates the whole course into `lang`, a few phrases at a time, reporting progress (0–1). */
export async function buildPack(lang: string, onProgress?: (done: number) => void): Promise<LearnPack> {
  const polite = hasRegister(lang);
  const jobs = COURSE.flatMap((topic, ti) => topic.phrases.map((phrase, pi) => ({ ti, pi, phrase })));
  const out: Phrase[][] = COURSE.map((t) => new Array(t.phrases.length));
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const { ti, pi, phrase } = jobs[next++];
      // the natural English: steering it towards the polite "you" made phrases stiff ("could you
      // kindly hear me") or changed their meaning ("could" read as the past), so the badge below
      // says honestly which phrases came out polite
      const source = phrase.en;
      let result = null;
      for (let attempt = 0; attempt < 3 && !result; attempt++) {
        try {
          result = await gtx(source, 'en', lang);
        } catch {
          await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
        }
      }
      if (!result) throw new Error('translation failed');
      // marked polite only when it really came out polite
      out[ti][pi] = { it: result.text, en: phrase.en, say: result.translit ?? '', formal: !!phrase.formal && polite && detectRegister(result.text, lang) === 'formal' };
      onProgress?.(++done / jobs.length);
    }
  };
  // two at a time: quick enough, and gentle on the free service
  await Promise.all(Array.from({ length: 2 }, worker));
  return {
    lang,
    name: langByCode(lang).name,
    intro: GENERATED_INTRO,
    sounds: [],
    notes: notesFor(lang),
    topics: COURSE.map((topic, i) => ({ id: topic.id, title: topic.title, note: topic.note, phrases: out[i] })),
    resources: resourcesFor(lang),
  };
}

/**
 * The generated course for a language: from the phone if it was made before, otherwise made now
 * (needs the internet once). `progress` runs 0–1 while it is being made.
 */
export function useGeneratedPack(lang: string | null) {
  const [pack, setPack] = useState<LearnPack | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    let alive = true;
    setPack(null);
    setError(false);
    setProgress(null);
    if (!lang) return;
    (async () => {
      try {
        const saved = await AsyncStorage.getItem(key(lang));
        if (saved) {
          if (alive) setPack(JSON.parse(saved));
          return;
        }
      } catch {}
      try {
        if (alive) setProgress(0);
        const made = await buildPack(lang, (d) => alive && setProgress(d));
        AsyncStorage.setItem(key(lang), JSON.stringify(made)).catch(() => {});
        if (alive) {
          setPack(made);
          setProgress(null);
        }
      } catch {
        if (alive) {
          setError(true);
          setProgress(null);
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [lang, attempt]);

  return { pack, progress, error, retry };
}
