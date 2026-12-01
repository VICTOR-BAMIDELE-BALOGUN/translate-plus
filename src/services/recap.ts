// What was agreed, pulled out of a finished conversation.
// There is no language model here, so this does not invent prose: it finds the
// things people actually need afterwards — times, dates, amounts, addresses,
// phone numbers — and shows each one with the sentence it came from.
import { t, tk } from '../i18n/t';

export type Entry = { who: string; mine: boolean; original: string; translated?: string; ts?: number };
export type DetailKind = 'time' | 'date' | 'money' | 'phone' | 'email' | 'place';
export type Detail = { kind: DetailKind; value: string; line: string };

// English and Italian, plus Spanish, French, German and Portuguese: the languages whose day and
// month names the details are most often written in. Numbers, prices and times are found in any
// language, since they usually survive translation unchanged.
const MONTHS =
  'january|february|march|april|may|june|july|august|september|october|november|december|' +
  'gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre|' +
  'enero|febrero|abril|mayo|junio|julio|septiembre|octubre|noviembre|diciembre|' +
  'janvier|février|mars|avril|mai|juin|juillet|août|septembre|octobre|novembre|décembre|' +
  'januar|februar|märz|juni|juli|oktober|dezember|' +
  'janeiro|fevereiro|março|maio|junho|julho|setembro|outubro|dezembro';
const DAYS =
  'monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tomorrow|tonight|' +
  'lunedì|martedì|mercoledì|giovedì|venerdì|sabato|domenica|oggi|domani|stasera|dopodomani|' +
  'lunes|martes|miércoles|jueves|viernes|sábado|domingo|hoy|mañana|' +
  'lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|aujourd’hui|demain|' +
  'montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|heute|morgen|' +
  'segunda-feira|terça-feira|quarta-feira|quinta-feira|sexta-feira|hoje|amanhã';
const CURRENCY_SIGNS = '€$£₦₹¥₩₽₺₱฿₫₵';
const CURRENCY_WORDS =
  'euro?s?|eur|dollars?|usd|pounds?|gbp|naira|ngn|rupees?|inr|rs|yen|yuan|rmb|won|roubles?|rubles?|' +
  'lira|pesos?|reais|rand|shillings?|ksh|cedis?|dirhams?|riyals?|francs?|cfa|baht|dong';

const PATTERNS: { kind: DetailKind; re: RegExp }[] = [
  { kind: 'email', re: /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g },
  {
    kind: 'money',
    re: new RegExp(
      `(?:(?:R\\$|KSh|[${CURRENCY_SIGNS}])\\s?\\d[\\d.,]*)|(?:\\b\\d[\\d.,]*\\s?(?:${CURRENCY_WORDS})\\b)`,
      'giu'
    ),
  },
  {
    kind: 'time',
    re: /\b\d{1,2}[:.h]\d{2}\b|\b\d{1,2}\s?(?:am|pm|a\.m\.|p\.m\.)(?!\w)|\b\d{1,2}\s+o['’]clock\b|\b(?:alle|at|um|à|ore|a las|às)\s+\d{1,2}(?:[:.]\d{2})?(?:\s?(?:am|pm)(?!\w))?/gi,
  },
  { kind: 'date', re: new RegExp(`\\b\\d{1,2}[/.-]\\d{1,2}(?:[/.-]\\d{2,4})?\\b|\\b(?:${DAYS})\\b|\\b\\d{1,2}\\s+(?:${MONTHS})\\b|\\b(?:${MONTHS})\\s+\\d{1,2}\\b`, 'gi') },
  { kind: 'phone', re: /(?:\+\d{1,3}[\s.-]?)?(?:\d[\s.-]?){8,13}\d\b/g },
  { kind: 'place', re: /\b(?:via|viale|piazza|corso|strada|street|road|avenue)\s+[\p{Lu}][\p{L}'’.-]*(?:\s+[\p{Lu}][\p{L}'’.-]*)*(?:\s+\d+[\p{L}]?)?/gu },
];

function tidy(value: string): string {
  return value.trim().replace(/\s+/g, ' ').replace(/[.,;:]+$/, '');
}

/**
 * Finds the details worth keeping. Each language's own text is searched as well as
 * the translation, because a time or a price often survives translation unchanged
 * while the sentence around it does not.
 */
export function extractDetails(entries: Entry[]): Detail[] {
  const found: Detail[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    for (const source of [entry.original, entry.translated]) {
      if (!source) continue;
      for (const { kind, re } of PATTERNS) {
        re.lastIndex = 0;
        for (const match of source.matchAll(re)) {
          const value = tidy(match[0]);
          // a bare year or a one-digit fragment is noise, not a detail
          if (kind === 'phone' && value.replace(/\D/g, '').length < 9) continue;
          if (value.length < 3) continue;
          const key = `${kind}:${value.toLowerCase()}`;
          if (seen.has(key)) continue;
          seen.add(key);
          found.push({ kind, value, line: tidy(source) });
        }
      }
    }
  }
  const order: DetailKind[] = ['date', 'time', 'money', 'place', 'phone', 'email'];
  return found.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
}

// English, translated where shown with t()
export const KIND_LABELS: Record<DetailKind, string> = {
  date: tk('Day'),
  time: tk('Time'),
  money: tk('Amount'),
  place: tk('Place'),
  phone: tk('Phone'),
  email: tk('Email'),
};

function clock(ts?: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())} `;
}

/** The whole recap as plain text, for copying into notes or a message, in the app's language. */
export function buildRecap(title: string, entries: Entry[], details: Detail[]): string {
  const lines: string[] = [title, ''];
  if (details.length) {
    lines.push(t('Key details'));
    for (const d of details) lines.push(`- ${t(KIND_LABELS[d.kind])}: ${d.value}`);
    lines.push('');
  }
  lines.push(t('Conversation'));
  for (const e of entries) {
    const body = e.translated && e.translated !== e.original ? `${e.original}  →  ${e.translated}` : e.original;
    lines.push(`${clock(e.ts)}${e.who}: ${body}`);
  }
  return lines.join('\n');
}
