// Built-in interface translations: written for the app, shipped with it, and usable with no
// internet. Each language file maps a number to a translation; the number is the position of
// the English text in _en.json, the list the translations were written against. Text added to
// the app later is not in _en.json, so it shows in English (or is machine-translated) until
// the files are extended. Any language not listed here is machine-translated when chosen.
import en from './_en.json';
import ar from './ar.json';
import bn from './bn.json';
import de from './de.json';
import el from './el.json';
import es from './es.json';
import fr from './fr.json';
import hi from './hi.json';
import it from './it.json';
import nl from './nl.json';
import pl from './pl.json';
import pt from './pt.json';
import ro from './ro.json';
import ru from './ru.json';
import sv from './sv.json';
import uk from './uk.json';
import zhCN from './zh-CN.json';
// machine-translated when they were added; the most widely spoken languages, built in so the
// app shows in them at once and offline
import ha from './ha.json';
import id from './id.json';
import ja from './ja.json';
import mr from './mr.json';
import te from './te.json';
import tr from './tr.json';
import ur from './ur.json';
import vi from './vi.json';
import pa from './pa.json';
import sw from './sw.json';
import tl from './tl.json';
import ta from './ta.json';
import ko from './ko.json';
import th from './th.json';
import gu from './gu.json';
import am from './am.json';

const ENGLISH: string[] = en;

/** Numbered translations → English text → translation. */
export function byEnglish(numbered: Record<string, string>, english: string[] = ENGLISH): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [i, text] of Object.entries(numbered)) {
    const key = english[Number(i)];
    if (key !== undefined && text) out[key] = text;
  }
  return out;
}

const NUMBERED: Record<string, Record<string, string>> = {
  ar, bn, de, el, es, fr, hi, it, nl, pl, pt, ro, ru, sv, uk, 'zh-CN': zhCN,
  ha, id, ja, mr, te, tr, ur, vi,
  pa, sw, tl, ta, ko, th, gu, am,
};

export const BUILT_IN_CODES = Object.keys(NUMBERED);

const cache = new Map<string, Record<string, string>>();

/** Built-in tables, converted on first use so start-up stays quick. */
export const BUILT_IN: Record<string, Record<string, string>> = new Proxy({} as Record<string, Record<string, string>>, {
  get(_, lang: string) {
    if (!(lang in NUMBERED)) return undefined;
    if (!cache.has(lang)) cache.set(lang, byEnglish(NUMBERED[lang]));
    return cache.get(lang);
  },
  has(_, lang: string) {
    return lang in NUMBERED;
  },
});
