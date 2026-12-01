// Call translation check for every language the app offers, against the live translation service.
//   node --import ./tests/resolve-ts.mjs scripts/call-accuracy.mjs [codes...] [--json out.json]
// Each language gets the same realistic call sentences, sent the way a call sends them (spoken:
// no capitals or punctuation, as speech recognition delivers them) and as written text. Every
// translation is translated back to English and scored against the original:
//   chrF     character n-gram F-score, 0-100 (higher is closer; above ~60 is a faithful round trip)
//   numbers  prices, times and counts that survived, in any script's digits
//   negation sentences whose "not" survived the round trip
// A round trip through the same engine is kinder than a human judge, so treat a low score as a
// real problem and a high one as "nothing obviously wrong", not as proof.
import fs from 'node:fs';
import { translate } from '../src/services/translate.ts';
import { LANGUAGES } from '../src/languages.ts';

export const SENTENCES = [
  'Hello, can you hear me well?',
  'I would like to book a table for 4 people tomorrow at 8 in the evening.',
  'How much does it cost per month, including bills?',
  'The appointment is on Tuesday at 3:30.',
  "Sorry, I didn't understand. Could you repeat that more slowly?",
  'My flight was cancelled and I need to change my ticket.',
  'Is the apartment still available? Can I come and see it on Saturday?',
  "I have a pain in my chest and I can't breathe well.",
  'Please send me the address by message.',
  "We don't have any rooms tonight, but there is one tomorrow.",
  'It costs 250 euros and you can pay by card.',
  'Thank you very much, have a good day.',
];

/**
 * What speech recognition hands over: lower case, no punctuation (digits and times stay).
 * Combining marks (\p{M}) are kept: Indian scripts and Thai write their vowels with them.
 */
export function spoken(s) {
  return s.toLocaleLowerCase().replace(/(\d):(\d)/g, '$1§$2').replace(/[^\p{L}\p{M}\p{N}§'\s]/gu, ' ').replace(/§/g, ':').replace(/\s+/g, ' ').trim();
}

/** Digits in any script (Arabic-Indic, Devanagari, Bengali, Thai…) as plain 0-9. */
export function asciiDigits(s) {
  let out = '';
  for (const ch of s) {
    if (/\p{Nd}/u.test(ch) && !/[0-9]/.test(ch)) {
      // Unicode decimal digits come in runs of ten: count back to the run's zero
      let cp = ch.codePointAt(0);
      let v = 0;
      while (v < 9 && /\p{Nd}/u.test(String.fromCodePoint(cp - 1))) { cp--; v++; }
      out += String(v);
    } else out += ch;
  }
  return out;
}

const numbersIn = (s) => (asciiDigits(s).replace(/(\d)[.h፡\s](\d\d)(?!\d)/g, '$1:$2').match(/\d+(?::\d+)?/g) || []).map((n) => n.replace(/^0+(?=\d)/, ''));
const NEGATION = /\b(not|n't|no|never|cannot|nothing|none|nobody)\b|n't/i;
const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];

/** A number from the original survived if it is there as digits, as an English word in the
 * round trip, or (for a time) on the 24-hour clock: "3:30" may rightly become "15:30". */
function kept(n, translated, back) {
  const found = [...numbersIn(translated), ...numbersIn(back)];
  if (found.includes(n)) return true;
  if (/^\d+$/.test(n) && Number(n) <= 12 && new RegExp(`\\b${WORDS[Number(n)]}\\b`, 'i').test(back)) return true;
  const t = n.match(/^(\d+):(\d+)$/);
  return !!t && found.includes(`${Number(t[1]) + 12}:${t[2]}`);
}

/** chrF (character n-grams up to 6, recall weighted twice), on lower case without spaces. */
export function chrF(hyp, ref, n = 6, beta = 2) {
  const prep = (s) => s.toLowerCase().replace(/\s+/g, '');
  const h = prep(hyp);
  const r = prep(ref);
  let p = 0, rc = 0, k = 0;
  for (let size = 1; size <= n; size++) {
    const grams = (s) => {
      const m = new Map();
      for (let i = 0; i + size <= s.length; i++) m.set(s.slice(i, i + size), (m.get(s.slice(i, i + size)) || 0) + 1);
      return m;
    };
    const gh = grams(h), gr = grams(r);
    let match = 0, th = 0, tr = 0;
    for (const v of gh.values()) th += v;
    for (const v of gr.values()) tr += v;
    for (const [g, v] of gh) match += Math.min(v, gr.get(g) || 0);
    if (th && tr) { p += match / th; rc += match / tr; k++; }
  }
  if (!k) return 0;
  p /= k; rc /= k;
  if (!p && !rc) return 0;
  return (100 * (1 + beta * beta) * p * rc) / (beta * beta * p + rc);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** One request per batch: lines go out joined by newlines and come back in the same order. */
async function translateLines(lines, from, to) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const out = (await translate(lines.join('\n'), from, to)).text.split('\n').map((l) => l.trim()).filter(Boolean);
      if (out.length === lines.length) return out;
      break; // lines merged: fall back to one at a time
    } catch {
      await sleep(1500 * (attempt + 1));
    }
  }
  const one = [];
  for (const l of lines) {
    one.push((await translate(l, from, to)).text);
    await sleep(150);
  }
  return one;
}

const summarise = (rows) => ({
  chrF: Math.round(rows.reduce((a, r) => a + r.chrF, 0) / rows.length),
  numbersLost: rows.flatMap((r) => r.numbersLost),
  negationLost: rows.filter((r) => r.negationLost).length,
  worst: [...rows].sort((a, b) => a.chrF - b.chrF).slice(0, 2),
  rows,
});

// ---- engines under test. The reference material (what people would say in their language) and
// the translation back to English for scoring always come from the same free engine, so every
// engine is judged by the same yardstick. ----

/** Claude, as a premium call engine would use it: speech in, punctuated translation out. */
function claudeEngine(model) {
  let client = null;
  const name = (code) => LANGUAGES.find((l) => l.code === code)?.name ?? code;
  return async function claudeLines(lines, from, to) {
    if (!client) {
      const { default: Anthropic } = await import('@anthropic-ai/sdk');
      client = new Anthropic(); // ANTHROPIC_API_KEY, or an `ant auth login` profile
    }
    const params = {
      model,
      max_tokens: 16000,
      output_config: {
        effort: 'low', // short, latency-sensitive: low effort keeps calls quick and cheap
        format: {
          type: 'json_schema',
          schema: {
            type: 'object',
            properties: { translations: { type: 'array', items: { type: 'string' } } },
            required: ['translations'],
            additionalProperties: false,
          },
        },
      },
      system:
        'You translate a live phone call. Each input line is one thing a person said, as speech ' +
        'recognition wrote it down: often without punctuation or capitals, and sometimes two ' +
        'sentences run together. Translate each line on its own, adding the punctuation and ' +
        'sentence breaks the speaker meant. Keep every number, time, price and name exactly, ' +
        'never drop a negation, and use the natural spoken register of the target language. ' +
        'Return one translation per input line, in order, and nothing else.',
      messages: [
        {
          role: 'user',
          content: `From ${name(from)} to ${name(to)}.\n\n` + JSON.stringify({ lines }),
        },
      ],
    };
    // Sonnet: if the request is ever declined, the server retries on another model
    const response = model === 'claude-sonnet-5-5'
      ? await client.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
      : await client.messages.create(params);
    if (response.stop_reason === 'refusal') throw new Error('declined');
    const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    const out = JSON.parse(text).translations;
    if (!Array.isArray(out) || out.length !== lines.length) throw new Error(`got ${out?.length} lines`);
    usage.input += response.usage.input_tokens;
    usage.output += response.usage.output_tokens;
    return out;
  };
}

export const usage = { input: 0, output: 0 };

export function engineFor(name) {
  return name === 'google' ? translateLines : claudeEngine(name);
}

export async function checkLanguage(code, engine = translateLines) {
  const result = { code, variants: {} };
  // they speak, I read: what they would say in their language, as their recogniser hands it over
  const native = await translateLines(SENTENCES, 'en', code);
  const heard = native.map(spoken);
  const read = await engine(heard, code, 'en');
  result.variants.theirs = summarise(
    SENTENCES.map((ref, i) => ({
      source: heard[i],
      translated: read[i],
      back: read[i],
      chrF: Math.round(chrF(read[i], ref)),
      numbersLost: numbersIn(ref).filter((n) => !kept(n, read[i], read[i])),
      negationLost: NEGATION.test(ref) && !NEGATION.test(read[i]),
    }))
  );
  // I speak, they hear
  for (const [variant, lines] of [['spoken', SENTENCES.map(spoken)], ['written', SENTENCES]]) {
    const there = await engine(lines, 'en', code);
    const back = await translateLines(there, code, 'en');
    const rows = SENTENCES.map((ref, i) => {
      const lost = numbersIn(ref).filter((n) => !kept(n, there[i], back[i]));
      return {
        source: lines[i],
        translated: there[i],
        back: back[i],
        chrF: Math.round(chrF(back[i], ref)),
        numbersLost: lost,
        negationLost: NEGATION.test(ref) && !NEGATION.test(back[i]),
      };
    });
    result.variants[variant] = summarise(rows);
  }
  return result;
}

/** A plain verdict: what a user of that language should expect from a call. */
export function verdict(r) {
  const s = r.variants.spoken, th = r.variants.theirs;
  const low = Math.min(s.chrF, th.chrF);
  const facts = s.numbersLost.length + th.numbersLost.length + s.negationLost + th.negationLost;
  if (low >= 75 && !facts) return 'good';
  if (low >= 65 && facts <= 1) return 'fair';
  return 'check';
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/call-accuracy.mjs')) {
  // --engine google (default) | claude-haiku-5-5 | claude-sonnet-5-5 | claude-opus-5-5
  const args = process.argv.slice(2);
  const opt = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);
  const jsonOut = opt('--json');
  const engineName = opt('--engine') ?? 'google';
  const engine = engineFor(engineName);
  const codes = args.filter((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
  const targets = (codes.length ? codes : LANGUAGES.map((l) => l.code)).filter((c) => c !== 'en');
  const all = [];
  console.log(`engine: ${engineName}`);
  console.log('lang    I speak  they speak  (written)  numbers lost  "not" lost  verdict');
  for (const code of targets) {
    try {
      const r = await checkLanguage(code, engine);
      all.push(r);
      const s = r.variants.spoken, w = r.variants.written, th = r.variants.theirs;
      const lostN = [...s.numbersLost, ...th.numbersLost];
      console.log(
        `${code.padEnd(7)} ${String(s.chrF).padStart(7)}  ${String(th.chrF).padStart(10)}  ${String(w.chrF).padStart(9)}  ${(lostN.join(',') || '-').padEnd(12)}  ${String(s.negationLost + th.negationLost).padStart(9)}  ${verdict(r)}`
      );
    } catch (e) {
      console.log(`${code.padEnd(7)} failed: ${e instanceof Error ? e.message : e}`);
    }
    await sleep(400);
  }
  if (all.length) {
    const mean = (k) => Math.round(all.reduce((a, r) => a + r.variants[k].chrF, 0) / all.length);
    console.log(`${'MEAN'.padEnd(7)} ${String(mean('spoken')).padStart(7)}  ${String(mean('theirs')).padStart(10)}  ${String(mean('written')).padStart(9)}`);
  }
  if (usage.input) console.log(`tokens: ${usage.input} in, ${usage.output} out`);
  if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(all, null, 1));
}
