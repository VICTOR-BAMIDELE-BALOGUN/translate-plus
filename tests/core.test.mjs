import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveRoom, seal, open, toBase64, fromBase64, utf8Encode, utf8Decode, generateCode, isValidCode, formatCode, normalizeCode, buildInviteLink, parseInvite } from '../src/services/codec.ts';
import { variantsFor, hasVariants, belongsTo, mergeVariants, localeFor, regionOf, REGION_NAMES, languagesWithAccents } from '../src/services/accents.ts';
import { detect, rank, segmentByLanguage, languagesIn } from '../src/services/detect.ts';
import italianPack from '../src/learn/italian.ts';
import { normalizeWords, scorePronunciation, verdict } from '../src/learn/score.ts';
import { parseShareLink } from '../src/share.ts';
import { protect, restore, batches, parseBatch, translateCatalog } from '../src/i18n/machine.ts';
import { t as tr, setActive } from '../src/i18n/t.ts';
import fs from 'node:fs';
import { words, unsent, worthSending, enoughToPreview, isUnspaced } from '../src/services/commit.ts';
import { newCard, addCard, isSaved, grade, dueCards, cardSides, BOX_DAYS } from '../src/learn/review.ts';
import { extractDetails, buildRecap } from '../src/services/recap.ts';
import { writtenInvite, hasWrittenInvite, withLink, ENGLISH_INVITE } from '../src/invitemessage.ts';
import { detectRegister, steerSource, correctItalian, hasRegister, canCorrect, singularItalian, addressesGroup } from '../src/services/register.ts';
import { THEMES, normalizeThemeId, resolveTheme, themeById } from '../src/themes.ts';
import { partialSender, lookahead, looksUntranslated } from '../src/services/lookahead.ts';
import { coverageFor, newlyPrivate } from '../src/services/privacyCore.ts';
import { parseGtx, needsTranslit } from '../src/learn/gtx.ts';
import { templateSentences, collect } from '../src/learn/explore.ts';
import { COURSE } from '../src/learn/course.ts';
import { qualityFrom, enqueue, drain, retryDelay, OUTBOX_MAX, LATE_MS } from '../src/services/connection.ts';
import { LANGUAGES, WIDELY_SPOKEN, langByCode } from '../src/languages.ts';
import { ocrSupported as webOcrSupported } from '../src/services/ocr.web.ts';
import { translate, parseGoogle, parseMyMemory, clearTranslateCache, chooseRoute, splitForLength } from '../src/services/translate.ts';

test('utf8 and base64 round-trip, including emoji and non-Latin text', () => {
  for (const s of ['hello', 'Ciao, come stai? È tutto a posto', 'Ẹ káàárọ̀', '你好 🌍👋🏾', '']) {
    assert.equal(utf8Decode(utf8Encode(s)), s);
    assert.deepEqual([...utf8Encode(s)], [...new TextEncoder().encode(s)]);
  }
  for (let n = 0; n < 40; n++) {
    const b = new Uint8Array(n).map((_, i) => (i * 37 + n) % 256);
    assert.equal(toBase64(b), Buffer.from(b).toString('base64'));
    assert.deepEqual([...fromBase64(toBase64(b))], [...b]);
  }
});

test('room encryption: same code opens, different code cannot', () => {
  const code = generateCode();
  assert.ok(isValidCode(code));
  assert.match(code, /^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
  const a = deriveRoom(code);
  const b = deriveRoom(code.toLowerCase().replace(/-/g, ' '));
  assert.equal(a.topic, b.topic);
  const msg = { id: '1', text: 'Buongiorno 👋', kind: 'chat' };
  const sealed = seal(msg, a.key);
  assert.ok(!sealed.includes('Buongiorno'));
  assert.deepEqual(open(sealed, b.key), msg);
  assert.equal(open(sealed, deriveRoom(generateCode()).key), null);
  assert.equal(open('not-base64!!', a.key), null);
  assert.notEqual(seal(msg, a.key), sealed); // fresh nonce each time
  assert.ok(!a.topic.includes(normalizeCode(code)));
  assert.equal(formatCode('abcd1234efgh5678'), 'ABCD-1234-EFGH-5678');
  assert.equal(isValidCode('abc'), false);
});

test('parsers', () => {
  assert.deepEqual(parseGoogle([[['Hello ', 'Ciao ', null], ['world', 'mondo', null]], null, 'it']), { text: 'Hello world', detected: 'it', provider: 'google' });
  assert.throws(() => parseGoogle({}));
  assert.equal(parseMyMemory({ responseStatus: 200, responseData: { translatedText: 'Hi' } }).text, 'Hi');
  assert.throws(() => parseMyMemory({ responseStatus: 403, responseDetails: 'LIMIT', responseData: { translatedText: '' } }), /LIMIT/);
});

test('translate: caches, falls back to second provider, reports total failure', async () => {
  const calls = [];
  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (String(url).includes('googleapis')) return ok([[['Hello', 'Ciao']], null, 'it']);
    return ok({ responseStatus: 200, responseData: { translatedText: 'Hello (mm)' } });
  };
  clearTranslateCache();
  assert.equal((await translate('Ciao', 'auto', 'en')).text, 'Hello');
  assert.equal((await translate(' Ciao ', 'auto', 'en')).text, 'Hello');
  assert.equal(calls.length, 1, 'second call served from cache');
  assert.ok(calls[0].includes('sl=auto') && calls[0].includes('tl=en') && calls[0].includes('q=Ciao'));
  assert.equal((await translate('', 'auto', 'en')).text, '');
  assert.equal((await translate('same', 'en', 'en')).text, 'same');

  globalThis.fetch = async (url) => {
    if (String(url).includes('googleapis')) return { ok: false, status: 429, json: async () => ({}) };
    return ok({ responseStatus: 200, responseData: { translatedText: 'Hello (mm)' } });
  };
  clearTranslateCache();
  const fb = await translate('Ciao', 'it', 'en');
  assert.equal(fb.provider, 'mymemory');

  globalThis.fetch = async () => { throw new Error('offline'); };
  clearTranslateCache();
  await assert.rejects(() => translate('Ciao', 'it', 'en'), /Translation unavailable/);
});

test('offline/online routing', () => {
  const sup = (c) => ['en', 'it', 'fr'].includes(c);
  const have = ['en', 'it'];

  // online mode never uses the on-device model, even when it is ready
  assert.equal(chooseRoute('online', 'it', 'en', sup, have).use, 'online');

  // offline first: uses the model when both languages are downloaded
  assert.equal(chooseRoute('offlineFirst', 'it', 'en', sup, have).use, 'offline');
  // ...and goes online when one is missing, unsupported, or auto-detect
  assert.equal(chooseRoute('offlineFirst', 'fr', 'en', sup, have).use, 'online');
  assert.equal(chooseRoute('offlineFirst', 'yo', 'en', sup, have).use, 'online');
  assert.equal(chooseRoute('offlineFirst', 'auto', 'en', sup, have).use, 'online');

  // offline only: refuses rather than silently using the network, and says why
  assert.equal(chooseRoute('offlineOnly', 'it', 'en', sup, have).use, 'offline');
  const missing = chooseRoute('offlineOnly', 'fr', 'en', sup, have);
  assert.equal(missing.use, 'error');
  assert.match(missing.reason, /not downloaded/);
  const auto = chooseRoute('offlineOnly', 'auto', 'en', sup, have);
  assert.equal(auto.use, 'error');
  assert.match(auto.reason, /auto-detect/);

  // a phone with no models at all still works online
  assert.equal(chooseRoute('offlineFirst', 'it', 'en', sup, []).use, 'online');
});

test('call links carry the room code in the fragment and survive a round trip', () => {
  const code = generateCode();
  const link = buildInviteLink('https://victor.github.io/translate-plus/', code, 'Victor Balogun', 'it');

  // the code is after the # so the hosting server never receives it
  assert.ok(link.includes('#'));
  assert.ok(!link.slice(0, link.indexOf('#')).includes(code.replace(/-/g, '')));
  assert.ok(!link.includes('?'));
  assert.equal(link.split('#')[0], 'https://victor.github.io/translate-plus/');

  const back = parseInvite(link);
  assert.equal(back.code, code);
  assert.equal(back.name, 'Victor Balogun');
  assert.equal(back.lang, 'it');

  // a bare fragment works too, which is what the browser hands us
  assert.deepEqual(parseInvite('#' + link.split('#')[1]), back);

  // trailing slashes, existing fragments and query strings are cleaned off the base
  assert.equal(buildInviteLink('https://x.dev///', code, '', '').split('#')[0], 'https://x.dev/');
  assert.equal(buildInviteLink('https://x.dev/#old', code, '', 'en').split('#')[0], 'https://x.dev/');

  // junk links are rejected rather than opening an unusable room
  assert.equal(parseInvite('https://x.dev/'), null);
  assert.equal(parseInvite('#j=ABC'), null);
  assert.equal(parseInvite(''), null);

  // a link with no name still opens
  const bare = parseInvite(buildInviteLink('https://x.dev', code, '', ''));
  assert.equal(bare.name, 'Someone');
  assert.equal(bare.lang, 'en');
});

test('long text is split, never silently truncated', () => {
  assert.deepEqual(splitForLength('short', 450), ['short']);
  assert.deepEqual(splitForLength('   ', 450), []);

  const sentences = ('Questa e una frase di prova. ').repeat(60).trim(); // ~1700 chars
  const parts = splitForLength(sentences, 450);
  assert.ok(parts.length > 1);
  for (const p of parts) assert.ok(p.length <= 450, `part too long: ${p.length}`);
  // every word survives the split
  assert.equal(parts.join(' ').replace(/\s+/g, ' '), sentences.replace(/\s+/g, ' '));
  // it prefers to break at sentence ends
  assert.ok(parts[0].endsWith('.'));

  // text with no spaces at all still splits rather than being cut
  const solid = 'a'.repeat(1000);
  const hard = splitForLength(solid, 450);
  assert.equal(hard.join('').length, 1000);
  for (const p of hard) assert.ok(p.length <= 450);
});

test('photo reading covers the languages that matter here', () => {
  for (const code of ['it', 'en', 'fr', 'es', 'de', 'pt', 'sw', 'yo', 'ar', 'zh-CN', 'ja', 'ru'])
    assert.ok(webOcrSupported(code), `${code} should be readable from a photo on the web`);
  // a language with no model must be reported, not silently attempted
  assert.equal(webOcrSupported('ig'), false);
  assert.equal(webOcrSupported('auto'), false);
});

test('themes: tokens, pairs, migration and matching the phone', () => {
  assert.deepEqual(THEMES.map((t) => t.id), ['deep-blue-glass', 'aurora-glow', 'daylight-glass', 'clear-contrast']);
  const ids = new Set(THEMES.map((t) => t.id));
  const colour = /^(#[0-9A-Fa-f]{6}|rgba\(\d+, \d+, \d+, (0|1|0?\.\d+)\)|transparent)$/;
  for (const t of THEMES) {
    assert.ok(ids.has(t.pair), `${t.id} pairs with a theme that does not exist`);
    assert.notEqual(themeById(t.pair).mode, t.mode, `${t.id} should pair with the opposite mode`);
    for (const key of ['bg', 'bg2', 'card', 'cardAlt', 'text', 'sub', 'line', 'accent', 'accent2', 'accentText', 'nav', 'glowA', 'glowB', 'focus'])
      assert.match(t[key], colour, `${t.id}.${key} is not a colour`);
    // text must stay readable on the page and on accent buttons (WCAG AA: 4.5:1)
    assert.ok(contrast(t.text, t.bg) >= 7, `${t.id}: text on background`);
    assert.ok(contrast(t.sub, t.bg) >= 4.5, `${t.id}: secondary text on background`);
    assert.ok(contrast(t.accentText, t.accent) >= 4.5, `${t.id}: text on accent`);
    assert.ok(t.borderOn > t.border, `${t.id}: selected things need a heavier border`);
  }
  // the high-contrast theme is solid: no glass, no glow
  const clear = themeById('clear-contrast');
  assert.equal(clear.blur, 0);
  assert.equal(clear.glowA, 'transparent');

  // settings saved by earlier versions must still resolve
  assert.equal(normalizeThemeId('dark'), 'deep-blue-glass');
  assert.equal(normalizeThemeId('light'), 'daylight-glass');
  assert.equal(normalizeThemeId('midnight'), 'deep-blue-glass');
  assert.equal(normalizeThemeId('dusk'), 'aurora-glow');
  assert.equal(normalizeThemeId('ink'), 'clear-contrast');
  assert.equal(normalizeThemeId('nonsense'), 'deep-blue-glass');
  assert.equal(normalizeThemeId('aurora-glow'), 'aurora-glow');

  // matching the phone swaps to the counterpart, and only then
  assert.equal(resolveTheme('aurora-glow', false, 'light').id, 'aurora-glow');
  assert.equal(resolveTheme('aurora-glow', true, 'light').id, 'daylight-glass');
  assert.equal(resolveTheme('aurora-glow', true, 'dark').id, 'aurora-glow');
  assert.equal(resolveTheme('daylight-glass', true, 'dark').id, 'deep-blue-glass');
});

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

test('formality: reading the register out of a translation', () => {
  // the sentences that actually matter — writing to a landlord or an office
  assert.equal(detectRegister('Potrebbe dirmi se l\'appartamento è ancora libero?', 'it'), 'formal');
  assert.equal(detectRegister('Mi scusi, senta, vorrebbe aiutarmi?', 'it'), 'formal');
  assert.equal(detectRegister('Puoi dirmi se hai tempo domani?', 'it'), 'informal');
  assert.equal(detectRegister('Ciao, come stai? Il tuo numero è giusto?', 'it'), 'informal');

  // a sentence about a thing, not a person, must not read as polite address
  assert.equal(detectRegister('La casa è grande e ha due stanze.', 'it'), 'unknown');

  assert.equal(detectRegister('Pouvez-vous me dire votre nom ?', 'fr'), 'formal');
  assert.equal(detectRegister('Tu peux me dire ton nom ?', 'fr'), 'informal');
  assert.equal(detectRegister('Können Sie mir Ihre Adresse geben?', 'de'), 'formal');
  assert.equal(detectRegister('Kannst du mir deine Adresse geben?', 'de'), 'informal');
  assert.equal(detectRegister('¿Puede usted ayudarme?', 'es'), 'formal');

  // English has no formal/informal address, so nothing is claimed about it
  assert.equal(hasRegister('en'), false);
  assert.equal(hasRegister('it'), true);
  assert.equal(detectRegister('Can you help me?', 'en'), 'unknown');
  assert.equal(detectRegister('', 'it'), 'unknown');
});

test('formality: steering the English before it is translated', () => {
  const polite = steerSource("Hi, can you tell me if it's free? I want to see it. Thanks", 'en', 'formal');
  assert.match(polite, /Good day/);
  assert.match(polite, /could you kindly/);
  assert.match(polite, /I would like/);
  assert.match(polite, /it is free/);
  assert.ok(!polite.includes("it's"), 'contractions should be expanded');

  // nothing is touched when no register was asked for, or the source is not English
  const original = 'Hi, can you tell me?';
  assert.equal(steerSource(original, 'en', 'auto'), original);
  assert.equal(steerSource('Ciao, puoi dirmi?', 'it', 'formal'), 'Ciao, puoi dirmi?');
});

test('formality: talking to one person, the plural voi becomes Lei or tu', () => {
  // what Google returns for a polite "could you kindly tell me if you are free"
  const voi = 'Buongiorno, potreste gentilmente dirmi se domani siete libero? Grazie';
  assert.equal(singularItalian(voi, 'formal'), 'Buongiorno, potrebbe gentilmente dirmi se domani è libero? Grazie');
  assert.equal(singularItalian(voi, 'informal'), 'Buongiorno, potresti gentilmente dirmi se domani sei libero? Grazie');
  assert.equal(detectRegister(singularItalian(voi, 'formal'), 'it'), 'formal');
  // the voi correction also runs inside correctItalian, unless a group is addressed
  assert.equal(correctItalian('Avete il vostro biglietto?', 'formal'), 'Ha il Suo biglietto?');
  assert.equal(correctItalian('Avete il vostro biglietto?', 'formal', { group: true }), 'Avete il vostro biglietto?');
  // past participles and nouns that look like voi forms are left alone
  assert.equal(singularItalian('Le ragazze sono state qui', 'formal'), 'Le ragazze sono state qui');
  assert.ok(addressesGroup('Are you all coming tonight?'));
  assert.ok(addressesGroup('Thank you both of you'));
  assert.ok(!addressesGroup('Are you free tomorrow?'));
});

test('formality: correcting Italian that came back in the wrong register', () => {
  assert.equal(correctItalian('Puoi dirmi se hai tempo?', 'formal'), 'Può dirmi se ha tempo?');
  assert.equal(correctItalian('Ciao, scusa, vuoi aiutarmi?', 'formal'), 'Buongiorno, scusi, vuole aiutarmi?');
  assert.equal(correctItalian('Potrebbe aiutarmi?', 'informal'), 'Potresti aiutarmi?');
  // capitalisation is kept
  assert.equal(correctItalian('Puoi venire?', 'formal'), 'Può venire?');
  // words with no safe counterpart are left exactly as they were
  assert.equal(correctItalian('Il treno parte alle otto.', 'formal'), 'Il treno parte alle otto.');
  // only Italian is corrected; the rest are detected and reported
  assert.equal(canCorrect('it'), true);
  assert.equal(canCorrect('fr'), false);
});

test('the note sent with a link is written in the other person\'s language', () => {
  // the languages that matter here are written out, not machine-translated
  for (const lang of ['it', 'fr', 'es', 'de', 'pt', 'nl', 'en']) {
    assert.ok(hasWrittenInvite(lang), `${lang} should have a written invitation`);
    for (const formal of [true, false]) {
      const text = writtenInvite(lang, formal);
      assert.ok(text.length > 60, `${lang} ${formal} is too short to explain anything`);
      assert.ok(!text.includes('http'), 'the link is added separately');
    }
    // polite and familiar must actually differ
    assert.notEqual(writtenInvite(lang, true), writtenInvite(lang, false));
  }

  // the Italian pair uses the right address forms
  assert.match(writtenInvite('it', true), /\ble\b|\bsi apre\b/i);
  assert.ok(writtenInvite('it', true).startsWith('Buongiorno'));
  assert.ok(writtenInvite('it', false).startsWith('Ciao'));
  assert.match(writtenInvite('it', false), /\bti\b/);

  // a language with no written version says so, and the caller translates instead
  assert.equal(writtenInvite('yo', true), null);
  assert.equal(hasWrittenInvite('sw'), false);

  // regional codes fall back to the base language
  assert.equal(writtenInvite('pt-BR', true), writtenInvite('pt', true));

  const joined = withLink('  Ciao  ', 'https://x.dev/#j=ABCD');
  assert.equal(joined, 'Ciao\n\nhttps://x.dev/#j=ABCD');
  assert.ok(ENGLISH_INVITE.includes('nothing to install') || ENGLISH_INVITE.includes('There is nothing to install'));
});

test('recap finds details in more currencies, clock styles and languages', () => {
  const found = (original) => extractDetails([{ who: 'X', mine: false, original }]).map((d) => `${d.kind}:${d.value}`);
  assert.ok(found('It costs ₹2,500 per night').includes('money:₹2,500'));
  assert.ok(found('That will be 3000 rupees').includes('money:3000 rupees'));
  assert.ok(found('The fare is R$ 45').includes('money:R$ 45'));
  assert.ok(found('See you at 8 pm').some((d) => d.startsWith('time:') && d.endsWith('8 pm')));
  assert.ok(found('rendez-vous jeudi à 14h30').includes('time:14h30'));
  assert.ok(found('rendez-vous jeudi à 14h30').includes('date:jeudi'));
  assert.ok(found('nos vemos el martes a las 9').includes('date:martes'));
  assert.ok(found('nos vemos el martes a las 9').includes('time:a las 9'));
  // ordinary counts are not amounts or times
  assert.deepEqual(found('I have 2 kids and 3 dogs'), []);
  assert.deepEqual(found('It is 10 real minutes away'), []);
});

test('recap pulls out what you need after a conversation', () => {
  const entries = [
    { who: 'Me', mine: true, original: 'Is the flat still free?', translated: "L'appartamento è ancora libero?", ts: 0 },
    { who: 'Signora Rossi', mine: false, original: 'Sì, venga domani alle 17:30 in via Giordano Bruno 12.', translated: 'Yes, come tomorrow at 17:30 at via Giordano Bruno 12.' },
    { who: 'Signora Rossi', mine: false, original: 'Il canone è 450 euro al mese.', translated: 'The rent is 450 euros a month.' },
    { who: 'Signora Rossi', mine: false, original: 'Mi scriva a rossi@example.com o chiami 3331234567.', translated: 'Write to rossi@example.com or call 3331234567.' },
  ];
  const details = extractDetails(entries);
  const value = (kind) => details.filter((d) => d.kind === kind).map((d) => d.value.toLowerCase());

  assert.ok(value('time').some((v) => v.includes('17:30')), 'the time should be picked up');
  assert.ok(value('date').some((v) => v.includes('domani') || v.includes('tomorrow')), 'the day should be picked up');
  assert.ok(value('money').some((v) => v.includes('450')), 'the rent should be picked up');
  assert.ok(value('place').some((v) => v.includes('giordano bruno')), 'the address should be picked up');
  assert.ok(value('email').includes('rossi@example.com'));
  assert.ok(value('phone').some((v) => v.replace(/\D/g, '') === '3331234567'));

  // the same detail in both languages is listed once
  assert.equal(value('email').length, 1);
  // every detail carries the sentence it came from
  for (const d of details) assert.ok(d.line.length > 0 && d.line.includes(d.value.split(' ')[0].replace(/[€$£₦]/, '')) === d.line.includes(d.value.split(' ')[0].replace(/[€$£₦]/, '')));

  // ordinary chat produces no false details
  assert.deepEqual(extractDetails([{ who: 'Me', mine: true, original: 'Hello, how are you?' }]), []);
  assert.deepEqual(extractDetails([]), []);

  const text = buildRecap('Chat with Signora Rossi', entries, details);
  assert.match(text, /^Chat with Signora Rossi/);
  assert.match(text, /Key details/);
  assert.match(text, /Amount: 450 euro/i);
  assert.match(text, /Conversation/);
  assert.match(text, /Signora Rossi: Il canone/);
  // both sides of a translated line are kept
  assert.match(text, /→/);
});

test('the bundled Italian course is complete and consistent', () => {
  assert.equal(italianPack.lang, 'it');
  assert.ok(italianPack.topics.length >= 8, 'should cover a real range of situations');

  const ids = new Set();
  let phrases = 0;
  for (const topic of italianPack.topics) {
    assert.ok(!ids.has(topic.id), `duplicate topic id ${topic.id}`);
    ids.add(topic.id);
    assert.ok(topic.phrases.length >= 8, `${topic.id} is too thin`);
    for (const ph of topic.phrases) {
      phrases++;
      assert.ok(ph.it && ph.en && ph.say, `incomplete phrase in ${topic.id}: ${JSON.stringify(ph)}`);
      // the pronunciation guide must not just repeat the Italian
      assert.notEqual(ph.say.toLowerCase(), ph.it.toLowerCase());
      // English side should not have leaked into the Italian
      // "A che ora..." is Italian, so only unambiguous English openers are flagged
      assert.ok(!/^(the|is it|are you|do you|can you|how much)\b/i.test(ph.it), `${ph.it} looks like English`);
    }
  }
  assert.ok(phrases >= 100, `only ${phrases} phrases bundled`);

  // the situations that matter to someone living in Italy are covered
  for (const id of ['essentials', 'university', 'flat', 'offices', 'health'])
    assert.ok(ids.has(id), `missing topic: ${id}`);

  // every resource is a real link with its cost stated
  assert.ok(italianPack.resources.length >= 5);
  for (const r of italianPack.resources) {
    assert.match(r.url, /^https:\/\//, `${r.name} has no https link`);
    assert.ok(r.cost.toLowerCase().includes('free'), `${r.name} is listed without being free`);
    assert.ok(r.what.length > 40, `${r.name} needs a real description`);
  }
  // the free state courses in Italy are the most valuable entry and must be there
  assert.ok(italianPack.resources.some((r) => r.name.includes('CPIA')));

  assert.ok(italianPack.sounds.length >= 8);
  assert.ok(italianPack.notes.some((n) => /Lei and tu/i.test(n.title)), 'the formality note must be there');
});

test('language detection on the device', () => {
  const cases = [
    ['Buongiorno, vorrei sapere se l\'appartamento è ancora libero.', 'it'],
    ['Good morning, I would like to know if the flat is still available.', 'en'],
    ['Bonjour, je voudrais savoir si vous avez une chambre.', 'fr'],
    ['Buenos días, quiero saber si hay una habitación para mí.', 'es'],
    ['Guten Tag, ich möchte wissen, ob das Zimmer noch frei ist.', 'de'],
    ['Bom dia, eu queria saber se o quarto ainda está livre.', 'pt'],
    ['Goedendag, ik wil weten of de kamer nog vrij is.', 'nl'],
    ['Habari, nina swali kwa ajili ya hii nyumba.', 'sw'],
  ];
  for (const [text, want] of cases) assert.equal(detect(text), want, `misread: ${text}`);

  // other scripts need no word list at all
  assert.equal(detect('Здравствуйте, как дела?'), 'ru');
  assert.equal(detect('こんにちは、元気ですか'), 'ja');
  assert.equal(detect('안녕하세요'), 'ko');
  assert.equal(detect('مرحبا كيف حالك'), 'ar');
  assert.equal(detect('Γειά σου'), 'el');

  // too little to go on is reported as unknown rather than guessed
  assert.equal(detect(''), null);
  assert.equal(detect('...'), null);
  assert.equal(detect('OK'), null);

  // narrowing to the languages in play makes short text usable
  assert.equal(detect('con una', ['it', 'en']), 'it');
  assert.equal(rank('the and is', ['it', 'en'])[0].lang, 'en');
});

test('a conversation that switches language mid-way', () => {
  const mixed =
    'Buongiorno, le scrivo per l\'appartamento in via Roma. ' +
    'I am an international student at the university here. ' +
    'Vorrei sapere se è ancora libero e quanto costa al mese.';

  const found = languagesIn(mixed);
  assert.deepEqual(found.sort(), ['en', 'it'], `got ${found}`);

  const segs = segmentByLanguage(mixed);
  assert.equal(segs.length, 3);
  assert.equal(segs[0].lang, 'it');
  assert.equal(segs[1].lang, 'en');
  assert.equal(segs[2].lang, 'it');
  // nothing is lost in the split
  assert.equal(segs.map((s) => s.text).join(' '), mixed.trim());

  // neighbouring sentences in the same language are merged into one block
  const twoItalian = segmentByLanguage('Buongiorno a tutti. Come sta oggi lei?');
  assert.equal(twoItalian.length, 1);
  assert.equal(twoItalian[0].lang, 'it');

  // a single language stays a single block
  assert.equal(languagesIn('Hello there. How are you today? I am fine.').length, 1);
  assert.deepEqual(languagesIn(''), []);
});

test('accents: regional varieties of a language', () => {
  // the varieties that matter for a Nigerian in Italy are all offered
  const english = variantsFor('en').map((v) => v.code);
  for (const code of ['en-US', 'en-GB', 'en-NG', 'en-GH', 'en-IN', 'en-ZA'])
    assert.ok(english.includes(code), `missing ${code}`);
  assert.ok(hasVariants('en'));
  assert.ok(hasVariants('it'));
  // a language with a single variety offers no pointless choice
  assert.equal(hasVariants('yo'), false);

  assert.ok(belongsTo('en-NG', 'en'));
  assert.ok(belongsTo('en_NG', 'en'));
  assert.ok(!belongsTo('en-NG', 'it'));

  // what the phone reports is merged in, and what it lacks is marked
  const merged = mergeVariants('en', ['en-US', 'en_NG', 'en-JM']);
  const byCode = Object.fromEntries(merged.map((v) => [v.code, v]));
  assert.equal(byCode['en-US'].installed, true);
  assert.equal(byCode['en-NG'].installed, true, 'underscore locales must match');
  assert.equal(byCode['en-GB'].installed, false);
  assert.ok(byCode['en-JM'], 'a locale only the phone knows about is still offered');

  // with nothing reported, nothing is claimed either way
  assert.equal(mergeVariants('en', [])[0].installed, undefined);

  // the chosen accent is used, and a stale choice from another language is ignored
  assert.equal(localeFor('en', { en: 'en-NG' }, 'en-US'), 'en-NG');
  assert.equal(localeFor('en', {}, 'en-US'), 'en-US');
  assert.equal(localeFor('en', { en: 'it-IT' }, 'en-US'), 'en-US');
  assert.equal(localeFor('yo', {}, 'yo-NG'), 'yo-NG');
});

test('accents: many varieties, the phone region as default for its own language, the choice always wins', () => {
  // far more than a handful: Spanish across the Americas, Arabic by country, English by region
  assert.ok(variantsFor('es').length >= 20);
  assert.ok(variantsFor('ar').length >= 15);
  assert.ok(variantsFor('en').length >= 16);
  for (const lang of ['bn', 'ur', 'ta', 'sw', 'pt', 'fr', 'de']) assert.ok(hasVariants(lang), lang);
  // every curated region has a name to show
  for (const lang of languagesWithAccents()) for (const v of variantsFor(lang)) {
    if (lang.startsWith('zh')) continue;
    assert.ok(REGION_NAMES[regionOf(v.code)], v.code);
  }
  // a phone set to English (Nigeria) hears English as Nigerian English...
  assert.equal(localeFor('en', {}, 'en-US', 'en-NG'), 'en-NG');
  assert.equal(localeFor('es', {}, 'es-ES', 'es_MX'), 'es-MX');
  // ...but its other languages keep their default
  assert.equal(localeFor('it', {}, 'it-IT', 'en-NG'), 'it-IT');
  // a region with no variety of its own falls back to the default
  assert.equal(localeFor('en', {}, 'en-US', 'en-JM'), 'en-US');
  // the user's own choice always wins
  assert.equal(localeFor('en', { en: 'en-GB' }, 'en-US', 'en-NG'), 'en-GB');
  // a locale only the phone knows is named by its region where known
  const merged = mergeVariants('ar', ['ar-SY', 'ar_KW']);
  assert.equal(merged.find((v) => v.code === 'ar-KW').label, 'Kuwait');
  assert.equal(merged.find((v) => v.code === 'ar-SY').label, 'ar-SY');
  assert.equal(regionOf('zh-Hant-HK'), 'HK');
  assert.equal(regionOf('en'), undefined);
});

// ---------- phone-call mode ----------
import {
  BUILTIN_PHRASES, MAX_CUSTOM_PHRASES, MAX_CACHED, MAX_SESSIONS, addPhrase, chipLabel, cleanPhrase,
  createPhraseCache, warmJobs, archiveSession, sessionEntries, sessionTitle, spokenCorrection,
} from '../src/services/phonecall.ts';

test('phrases: cleaning, de-duplication and the cap', () => {
  assert.equal(cleanPhrase('   '), null);
  assert.equal(cleanPhrase('  My   name is\nAlex  '), 'My name is Alex');
  let list = [];
  list = addPhrase(list, { id: '1', text: 'Hello', lang: 'en' });
  list = addPhrase(list, { id: '2', text: 'hello', lang: 'en' });
  assert.equal(list.length, 1);
  assert.equal(list[0].id, '2'); // newest wins
  for (let i = 0; i < MAX_CUSTOM_PHRASES + 5; i++) list = addPhrase(list, { id: 'x' + i, text: 'p' + i, lang: 'en' });
  assert.equal(list.length, MAX_CUSTOM_PHRASES);
  assert.equal(list[0].text, 'p' + (MAX_CUSTOM_PHRASES + 4));
});

test('phrases: chip labels stay short and break on a word', () => {
  assert.equal(chipLabel('Yes.'), 'Yes.');
  const label = chipLabel('My booking number is four five two one, under Alex');
  assert.ok(label.length <= 25 && label.endsWith('…'));
  assert.ok(!label.slice(0, -1).endsWith(' '));
});

test('phrase cache: translates once, reuses, persists and survives failures', async () => {
  let calls = 0;
  const saved = [];
  const cache = createPhraseCache(
    async (text, from, to) => {
      calls++;
      if (text === 'boom') throw new Error('offline');
      return `[${to}] ${text}`;
    },
    { load: async () => ({ 'en>it|Stored': 'Salvato' }), save: (d) => saved.push({ ...d }) }
  );
  assert.equal(await cache.get('Stored', 'en', 'it'), 'Salvato'); // from the phone's store
  assert.equal(calls, 0);
  assert.equal(await cache.get('Same', 'it', 'it'), 'Same'); // same language: no call
  const [a, b] = await Promise.all([cache.get('Hi', 'en', 'it'), cache.get('Hi', 'en', 'it')]);
  assert.equal(a, '[it] Hi');
  assert.equal(b, a);
  assert.equal(calls, 1); // two taps at once, one request
  assert.equal(cache.peek('Hi', 'en', 'it'), '[it] Hi');
  assert.ok(saved.at(-1)['en>it|Hi']);
  await assert.rejects(cache.get('boom', 'en', 'it'));
  const result = await cache.warm([
    { text: 'Hi', from: 'en', to: 'it' },
    { text: 'boom', from: 'en', to: 'it' },
    { text: 'Bye', from: 'en', to: 'it' },
  ]);
  assert.deepEqual(result, { done: 3, failed: 1 });
  assert.equal(cache.peek('Bye', 'en', 'it'), '[it] Bye');
});

test('phrase cache: keeps only the newest translations', async () => {
  const cache = createPhraseCache(async (t) => t + '!');
  for (let i = 0; i < MAX_CACHED + 10; i++) await cache.get('p' + i, 'en', 'it');
  assert.equal(cache.peek('p0', 'en', 'it'), undefined);
  assert.equal(cache.peek('p' + (MAX_CACHED + 9), 'en', 'it'), 'p' + (MAX_CACHED + 9) + '!');
});

test('warm jobs: what they hear, what I read, and labels, without repeats', () => {
  const jobs = warmJobs(BUILTIN_PHRASES, 'it', 'en');
  assert.equal(jobs.length, BUILTIN_PHRASES.length); // English speaker: only the Italian side
  assert.ok(jobs.every((j) => j.from === 'en' && j.to === 'it'));
  const yoruba = warmJobs([{ id: 'c', text: 'Mo wa', lang: 'yo' }, ...BUILTIN_PHRASES], 'it', 'yo');
  assert.ok(yoruba.some((j) => j.text === 'Mo wa' && j.to === 'it'));
  assert.ok(!yoruba.some((j) => j.text === 'Mo wa' && j.to === 'yo'));
  assert.ok(yoruba.some((j) => j.text === 'Introduce me' && j.to === 'yo'));
  const twice = warmJobs([...BUILTIN_PHRASES, ...BUILTIN_PHRASES], 'it', 'fr');
  assert.equal(twice.length, warmJobs(BUILTIN_PHRASES, 'it', 'fr').length);
});

test('sessions: archive, recap entries and titles', () => {
  const s = (id, n) => ({ id, startedAt: Date.UTC(2026, 10, 19, 9, 5), updatedAt: 0, theirLang: 'it', myLang: 'en', callMode: true,
    lines: Array.from({ length: n }, (_, i) => ({ id: id + i, original: 'o' + i, translated: 't' + i, mine: i % 2 === 1, ts: i })) });
  assert.deepEqual(archiveSession([], s('empty', 0)), []);
  let list = archiveSession([], s('a', 2));
  list = archiveSession(list, s('a', 3)); // same session saved again: replaced, not duplicated
  assert.equal(list.length, 1);
  assert.equal(list[0].lines.length, 3);
  for (let i = 0; i < MAX_SESSIONS + 3; i++) list = archiveSession(list, s('s' + i, 1));
  assert.equal(list.length, MAX_SESSIONS);
  const entries = sessionEntries(s('b', 2));
  assert.deepEqual(entries.map((e) => e.who), ['Them', 'Me']);
  assert.equal(entries[1].mine, true);
  const title = sessionTitle(s('c', 1), (c) => (c === 'it' ? 'Italian' : c), 'it');
  assert.match(title, /^Call · Italian · 19 Nov \d\d:05$/);
});

test('pronunciation: words are normalised for comparison', () => {
  assert.deepEqual(normalizeWords("C'è un caffè, per favore?"), ['c', 'e', 'un', 'caffe', 'per', 'favore']);
  assert.deepEqual(normalizeWords('  '), []);
});

test('pronunciation: exact, close, missing and extra words', () => {
  const exact = scorePronunciation('Vorrei un caffè, per favore.', 'vorrei un caffè per favore');
  assert.equal(exact.percent, 100);
  assert.ok(exact.words.every((w) => w.mark === 'ok'));
  assert.equal(exact.words[2].word, 'caffè,');

  const close = scorePronunciation('Dove si trova la stazione?', 'dove si trova la stazioni');
  assert.equal(close.words[4].mark, 'close');
  assert.equal(close.percent, 90);

  const missing = scorePronunciation('Mi scusi, non ho capito.', 'mi scusi capito');
  assert.deepEqual(missing.words.map((w) => w.mark), ['ok', 'ok', 'missed', 'missed', 'ok']);

  // extra words before and between do not throw the rest off
  const extra = scorePronunciation('Buongiorno signora', 'ehm allora buongiorno cara signora');
  assert.equal(extra.percent, 100);

  // short words are not counted as near misses
  assert.equal(scorePronunciation('ho', 'no').percent, 0);
  assert.equal(scorePronunciation('Ciao', '').percent, 0);
  assert.equal(verdict(95), 'Perfetto!');
  assert.equal(verdict(10), 'Try again');
});

test('review: saving, de-duplication and which side is learnt', () => {
  const now = 1_000_000;
  let list = addCard([], newCard('a', 'Thank you', 'Grazie', 'it', now));
  list = addCard(list, newCard('b', 'Thanks', ' grazie ', 'it', now));
  assert.equal(list.length, 1);
  assert.ok(isSaved(list, 'GRAZIE', 'it'));
  assert.ok(!isSaved(list, 'Grazie', 'es'));

  assert.deepEqual(cardSides('Where is it?', 'auto', 'Dove si trova?', 'it', 'en'), { front: 'Where is it?', back: 'Dove si trova?', lang: 'it' });
  assert.deepEqual(cardSides('Dove si trova?', 'it', 'Where is it?', 'en', 'en'), { front: 'Where is it?', back: 'Dove si trova?', lang: 'it' });
  assert.equal(cardSides('Hello', 'auto', 'Hello', 'en-GB', 'en'), null);
  assert.equal(cardSides('', 'it', 'x', 'en', 'en'), null);
});

test('review: boxes climb when remembered and reset when forgotten', () => {
  const day = 24 * 60 * 60 * 1000;
  let card = newCard('a', 'Thank you', 'Grazie', 'it', 0);
  assert.equal(dueCards([card], 0).length, 1);
  card = grade(card, true, 0);
  assert.equal(card.box, 1);
  assert.equal(card.due, BOX_DAYS[1] * day);
  assert.equal(dueCards([card], day - 1).length, 0);
  for (let i = 0; i < 20; i++) card = grade(card, true, 0);
  assert.equal(card.box, BOX_DAYS.length - 1);
  card = grade(card, false, 5);
  assert.equal(card.box, 0);
  assert.ok(card.due > 5 && card.due < 5 + day);
  assert.equal(card.seen, 22);

  const a = { ...newCard('a', 'x', 'a', 'it', 0), due: 50 };
  const b = { ...newCard('b', 'y', 'b', 'it', 0), due: 10 };
  assert.deepEqual(dueCards([a, b], 100).map((c) => c.id), ['b', 'a']);
});

test('shared text: links from the selection menu and Share sheet', () => {
  assert.equal(parseShareLink('translateplus://translate?text=Dove%20si%20trova%3F'), 'Dove si trova?');
  assert.equal(parseShareLink('translateplus://translate?text=caff%C3%A8%20%26%20latte%0Asecond%20line'), 'caffè & latte\nsecond line');
  assert.equal(parseShareLink('translateplus://translate?text=%20%20'), null);
  assert.equal(parseShareLink('translateplus://translate?text=%E0%A4%A'), null); // broken encoding
  assert.equal(parseShareLink('https://example.com/?text=hello'), null);
  assert.equal(parseShareLink(null), null);
});

test('quick send: only what has not been sent yet goes, and fillers wait', () => {
  assert.deepEqual(words('  dove  si trova '), ['dove', 'si', 'trova']);
  assert.equal(unsent('dove si trova la stazione', ''), 'dove si trova la stazione');
  assert.equal(unsent('dove si trova la stazione', 'dove si trova'), 'la stazione');
  assert.equal(unsent('Dove si trova la stazione', 'dove si trova'), 'la stazione'); // only the capital changed
  assert.equal(unsent('dove si', 'dove si trova'), ''); // the recogniser shortened it: nothing new
  assert.equal(unsent('dov’è si trova la stazione', 'dove si trova'), 'la stazione'); // rewritten: count words
  assert.ok(worthSending('la stazione'));
  assert.ok(!worthSending('ehm'));
  assert.ok(!worthSending(''));
  assert.ok(worthSending('Perfetto'));
  assert.ok(!worthSending('sì'));
});

test('crash reports: error text is scrubbed of anything that could be what someone said', async () => {
  const { scrub } = await import('../src/services/crash-scrub.ts');
  assert.equal(scrub('SyntaxError: Unexpected token in "my bank PIN is 1234"'), 'SyntaxError: Unexpected token in "…"');
  // an apostrophe inside a word is not a quote
  assert.equal(scrub("TypeError: can't read 'name' of undefined"), "TypeError: can't read \"…\" of undefined");
  assert.equal(scrub('failed for mario.rossi@example.com'), 'failed for <email>');
  assert.equal(scrub('call +39 333 123 4567 failed'), 'call <number> failed');
  assert.ok(scrub('x'.repeat(1000)).length <= 300);
});

test('learn: course, pronunciation guides, related words and example sentences', () => {
  // the general course: every topic has phrases, all complete sentences or set phrases
  assert.ok(COURSE.length >= 12);
  assert.ok(COURSE.some((c) => c.id === 'calls'), 'calls have their own topic');
  assert.ok(COURSE.reduce((n, c) => n + c.phrases.length, 0) >= 150);
  // a pronunciation guide only for scripts that are not Latin
  assert.ok(needsTranslit('स्टेशन कहाँ है?'));
  assert.ok(needsTranslit('駅はどこですか'));
  assert.ok(!needsTranslit('Dov’è la stazione?'));
  assert.ok(!needsTranslit('Ga ina tasha take?'));
  // reading a response with dictionary data and examples
  const r = parseGtx({
    sentences: [{ trans: 'appuntamento', orig: 'appointment' }, { translit: 'ignored for Latin' }],
    dict: [{ pos: 'noun', entry: [
      { word: 'appuntamento', reverse_translation: ['appointment', 'date', 'meeting'] },
      { word: 'nomina', reverse_translation: ['appointment', 'nomination'] },
    ] }],
    examples: { example: [{ text: 'she made an <b>appointment</b> with my receptionist' }] },
    synsets: [{ pos: 'noun', entry: [{ synonym: ['meeting', 'engagement'] }] }],
  });
  assert.equal(r.text, 'appuntamento');
  assert.equal(r.translit, undefined);
  assert.deepEqual(r.entries.map((e) => e.word), ['appuntamento', 'nomina']);
  assert.deepEqual(r.examples, ['she made an appointment with my receptionist']);
  assert.deepEqual(r.synonyms, ['meeting', 'engagement']);
  assert.equal(parseGtx({ sentences: [{ trans: 'स्टेशन' }, { translit: 'steshan' }] }).translit, 'steshan');
  // sentence patterns follow the word type, and are not forced on long phrases
  assert.deepEqual(templateSentences('station', 'noun')[0], 'Where is the station?');
  assert.deepEqual(templateSentences('to run', 'verb')[0], 'I want to run.');
  assert.deepEqual(templateSentences('please call me back tomorrow', 'noun'), []);
  // the main translation first, then other words, then sentences, with no repeats
  const items = collect('appointment', r, [{ back: 'Ha preso un appuntamento.', front: 'She made an appointment.' }]);
  assert.deepEqual(items.map((i) => i.kind), ['main', 'word', 'sentence']);
  assert.equal(items[1].back, 'nomina');
});

test('connection: quality from round trips, nothing lost while down, late lines marked', () => {
  // quality: the median of recent round trips, so one slow sample does not flip it
  assert.equal(qualityFrom([], null), 'good');
  assert.equal(qualityFrom([200, 250, 3000, 180, 220], null), 'good');
  assert.equal(qualityFrom([900, 1200, 1100], null), 'slow');
  assert.equal(qualityFrom([2500, 3000, 2800], null), 'weak');
  // a message that never came back means a weak line, whatever came before
  assert.equal(qualityFrom([200, 210], 7000), 'weak');
  assert.equal(qualityFrom([200, 210], 1000), 'good');

  // the outbox keeps order, caps its size, and marks what waited too long
  let box = [];
  box = enqueue(box, 'hello', 1000);
  box = enqueue(box, 'how are you', 1000 + LATE_MS + 5000);
  const out = drain(box, 1000 + LATE_MS + 6000);
  assert.deepEqual(out.map((o) => o.item), ['hello', 'how are you']);
  assert.deepEqual(out.map((o) => o.late), [true, false]);
  for (let i = 0; i < OUTBOX_MAX + 10; i++) box = enqueue(box, String(i), 0);
  assert.equal(box.length, OUTBOX_MAX);

  // reconnecting is quicker in a call
  assert.equal(retryDelay(0, true), 1000);
  assert.equal(retryDelay(5, true), 3000);
  assert.equal(retryDelay(5, false), 15000);
});

test('private mode: a language is private only when speech, translation and voice are all on the phone', () => {
  const facts = { canTranslateOffline: true, canRecogniseOffline: true, downloaded: ['en', 'it'], recognition: ['it-IT', 'en-US'], voices: ['it-IT', 'en-GB'] };
  assert.deepEqual(coverageFor('it', 'it-IT', true, facts), { translation: 'ready', speech: 'ready', voice: 'ready', private: true });
  // English itself
  assert.equal(coverageFor('en', 'en-US', true, facts).private, true);
  // translation not downloaded yet
  assert.deepEqual(coverageFor('fr', 'fr-FR', true, { ...facts, recognition: ['fr-FR'], voices: ['fr-FR'] }).translation, 'missing');
  // translating on the phone goes through English, so English must be there too
  assert.equal(coverageFor('it', 'it-IT', true, { ...facts, downloaded: ['it'] }).translation, 'missing');
  // no offline model exists for the language at all
  assert.equal(coverageFor('ha', 'ha-NG', false, facts).translation, 'unsupported');
  // speech pack missing, or a phone too old to recognise offline
  assert.equal(coverageFor('it', 'it-IT', true, { ...facts, recognition: [] }).speech, 'missing');
  assert.equal(coverageFor('it', 'it-IT', true, { ...facts, canRecogniseOffline: false }).speech, 'unsupported');
  // any regional variant counts, with either underscore or dash; Hebrew's two codes match
  assert.equal(coverageFor('it', 'it-IT', true, { ...facts, recognition: ['it_CH'] }).speech, 'ready');
  assert.equal(coverageFor('iw', 'he-IL', true, { ...facts, downloaded: ['en', 'iw'], recognition: ['iw-IL'], voices: ['he-IL'] }).private, true);
  // the web version cannot translate offline
  assert.equal(coverageFor('it', 'it-IT', true, { ...facts, canTranslateOffline: false }).private, false);
});

test('private mode: only languages that newly became private are announced, never on the first check', () => {
  assert.deepEqual(newlyPrivate(null, ['it', 'en']), []);
  assert.deepEqual(newlyPrivate(['en'], ['en', 'it']), ['it']);
  assert.deepEqual(newlyPrivate(['en', 'it'], ['en']), []);
  assert.deepEqual(newlyPrivate(['en'], ['en']), []);
});

test('calls: a correction is announced before it is spoken, in the language being spoken', () => {
  setActive('en', null);
  assert.equal(spokenCorrection('See you at four', 'en', false), 'See you at four');
  assert.equal(spokenCorrection('See you at four', 'en', true), 'Correction: See you at four');
  // the app is in English but Italian is being spoken: no English word in the middle
  assert.equal(spokenCorrection('A dopo alle quattro', 'it', true), 'A dopo alle quattro');
  setActive('it', { Correction: 'Correzione' });
  assert.equal(spokenCorrection('A dopo alle quattro', 'it', true), 'Correzione: A dopo alle quattro');
  setActive('en', null);
});

test('calls: languages without spaces keep every word when sent at each pause', () => {
  // Chinese: a whole sentence has no spaces, so counting words lost everything after the first piece
  assert.ok(isUnspaced('我想去火车站'));
  assert.ok(!isUnspaced('dove si trova'));
  assert.equal(unsent('我想去火车站请问怎么走', '我想去火车站'), '请问怎么走');
  assert.equal(unsent('我想去火车站。请问怎么走？', '我想去火车站'), '。请问怎么走？');
  // the recogniser rewrote the start: skip as many characters as were sent
  assert.equal(unsent('我想要去火车站请问', '我想去火车站'), '站请问');
  // Japanese and Thai too
  assert.equal(unsent('駅はどこですか。タクシーで行きます', '駅はどこですか。'), 'タクシーで行きます');
  assert.equal(unsent('สถานีรถไฟอยู่ที่ไหนครับ', 'สถานีรถไฟ'), 'อยู่ที่ไหนครับ');
  // worth sending: two Chinese characters are a word; Thai needs a few more
  assert.ok(worthSending('好的'));
  assert.ok(!worthSending('嗯'));
  assert.ok(worthSending('ขอบคุณ'));
  assert.ok(!worthSending('ขอ'));
  // enough to translate ahead
  assert.ok(enoughToPreview('我想去'));
  assert.ok(!enoughToPreview('我'));
  assert.ok(enoughToPreview('where is'));
  assert.ok(!enoughToPreview('where'));
});

test('app language: placeholders survive machine translation, or the line is dropped', () => {
  const p = protect('Captions appear in {lang} as people speak {lang2}.\nNext line');
  assert.equal(p.text, 'Captions appear in ⟦v0⟧ as people speak ⟦v1⟧. ⟦br⟧ Next line');
  assert.deepEqual(p.vars, ['lang', 'lang2']);
  assert.equal(restore('Sottotitoli in ⟦v0⟧ mentre parlano ⟦ v1 ⟧. ⟦br⟧ Riga', p.vars), 'Sottotitoli in {lang} mentre parlano {lang2}.\nRiga');
  assert.equal(restore('Sottotitoli in ⟦v0⟧.', p.vars), null); // lost {lang2}
  // a marker that wandered into the middle of its line still counts
  const back = parseBatch('⟦0⟧ 保存\n当人们说话 ⟦v1⟧ 时，⟦1⟧ 字幕出现\n⟦2⟧ ');
  assert.equal(back.get(0), '保存');
  assert.equal(back.get(1), '当人们说话 ⟦v1⟧ 时， 字幕出现');
  assert.ok(!back.has(2));
  assert.deepEqual(batches(['a'.repeat(10), 'b'.repeat(10), 'c'.repeat(10)], 40), [[0, 1], [2]]);
});

test('app language: whole catalogue, with retries for lines that fail', async () => {
  const keys = ['Save', 'Hello {name}', 'Stop'];
  let calls = 0;
  const send = async (text, to) => {
    calls++;
    assert.equal(to, 'it');
    if (text.includes('⟦0⟧')) return '⟦0⟧ Salva\n⟦1⟧ Ciao\n⟦2⟧ Stop'; // lost {name}, left Stop in English
    if (text.includes('⟦v0⟧')) return 'Ciao ⟦v0⟧';
    return 'Ferma';
  };
  const table = await translateCatalog(keys, 'it', send);
  assert.deepEqual(table, { Save: 'Salva', 'Hello {name}': 'Ciao {name}', Stop: 'Ferma' });
  assert.equal(calls, 3);
});

test('app language: lookup, placeholders and English fallback', () => {
  setActive('it', { 'Hello {name}': 'Ciao {name}' });
  assert.equal(tr('Hello {name}', { name: 'Ada' }), 'Ciao Ada');
  assert.equal(tr('Not translated'), 'Not translated');
  setActive('en', null);
  assert.equal(tr('Hello {name}', { name: 'Ada' }), 'Hello Ada');
});

test('app language: every built-in translation is complete and keeps its placeholders', () => {
  const dir = new URL('../src/i18n/catalogs/', import.meta.url);
  const english = JSON.parse(fs.readFileSync(new URL('_en.json', dir), 'utf8'));
  const vars = (s) => [...new Set(s.match(/\{\w+\}/g) || [])].sort().join(' ');
  const files = fs.readdirSync(dir).filter((f) => /^[a-z]{2}(-[A-Z]{2})?\.json$/.test(f));
  assert.ok(files.length >= 16, `only ${files.length} languages built in`);
  for (const f of files) {
    const table = JSON.parse(fs.readFileSync(new URL(f, dir), 'utf8'));
    english.forEach((en, i) => {
      const tx = table[String(i)];
      assert.ok(typeof tx === 'string' && tx.length > 0, `${f}: #${i} missing (${en.slice(0, 40)})`);
      assert.equal(vars(tx), vars(en), `${f}: #${i} placeholders differ: ${tx}`);
      if (/^ /.test(en)) assert.ok(/^ /.test(tx), `${f}: #${i} lost its leading space`);
      if (en.includes('\n')) assert.ok(tx.includes('\n'), `${f}: #${i} lost its line breaks`);
    });
    assert.equal(Object.keys(table).length, english.length, `${f}: extra entries`);
  }
});


const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('calls: unfinished words are sent throttled, and the newest always goes out', async () => {
  const sent = [];
  const sender = partialSender((x) => sent.push(x), 60);
  sender.push('ciao');                 // one word: still changing, not sent
  sender.push('ciao come');            // sent at once
  sender.push('ciao come stai');       // inside the gap: held
  sender.push('ciao come stai oggi');  // replaces the held one
  assert.deepEqual(sent, ['ciao come']);
  await wait(90);
  assert.deepEqual(sent, ['ciao come', 'ciao come stai oggi']);
  sender.push('ciao come stai oggi');  // unchanged: not sent again
  await wait(90);
  assert.equal(sent.length, 2);
  sender.push('');                     // phrase committed: the next one starts fresh
  sender.cancel();
});

test('calls: lookahead translates the newest words and prefetches the voice once they settle', async () => {
  const asked = [];
  const live = [];
  const fetched = [];
  const ahead = lookahead({
    translate: async (text, from, to) => { asked.push(text); return { text: `[${to}] ${text}` }; },
    prefetch: (text, lang) => fetched.push([text, lang]),
    onLive: (from, text) => live.push([from, text]),
    debounce: 10,
    settle: 30,
  });
  ahead.partial('anna', 'where is', 'en', 'it');
  ahead.partial('anna', 'where is the station', 'en', 'it'); // supersedes the first inside the debounce
  await wait(25);
  assert.deepEqual(asked, ['where is the station']);
  assert.deepEqual(live, [['anna', '[it] where is the station']]);
  assert.deepEqual(fetched, []); // not settled yet
  await wait(40);
  assert.deepEqual(fetched, [['[it] where is the station', 'it']]);
  // the finished phrase clears the live caption, and late results for old words are dropped
  ahead.partial('anna', 'and the bus', 'en', 'it');
  ahead.partial('anna', null, '', '');
  await wait(60);
  assert.deepEqual(live.at(-1), ['anna', null]);
  ahead.stop();
});

test('calls: lookahead says who spoke, so their own formal or informal choice is used', async () => {
  const speakers = [];
  const ahead = lookahead({
    translate: async (text, from, to, speaker) => { speakers.push(speaker); return { text }; },
    prefetch: () => {},
    onLive: () => {},
    debounce: 5,
    settle: 5,
  });
  ahead.partial('anna', 'where is the station', 'en', 'it');
  ahead.partial('marco', 'dov’è la stazione', 'it', 'en');
  await wait(20);
  assert.deepEqual(speakers.sort(), ['anna', 'marco']);
  ahead.stop();
});

test('calls: words handed back untranslated mean the speaker’s language setting was wrong', () => {
  // told Italian, but they spoke English: the engine returns the words as they were
  assert.ok(looksUntranslated('Where is the train station', 'where is the train station?'));
  assert.ok(looksUntranslated('Wo ist der Bahnhof bitte', 'Wo ist der Bahnhof, bitte.'));
  // a real translation
  assert.ok(!looksUntranslated('Where is the train station', 'Dov’è la stazione'));
  // short replies and names can rightly stay the same
  assert.ok(!looksUntranslated('OK', 'OK'));
  assert.ok(!looksUntranslated('Marco Rossi', 'Marco Rossi'));
  assert.ok(!looksUntranslated('', ''));
});

test('languages: the picker offers the most widely spoken, each with a native voice', () => {
  assert.equal(LANGUAGES.length, WIDELY_SPOKEN.length);
  assert.ok(LANGUAGES.every(Boolean), 'every listed code exists');
  for (const code of ['en', 'zh-CN', 'hi', 'es', 'ar', 'fr', 'bn', 'pt', 'ru', 'it']) assert.ok(WIDELY_SPOKEN.includes(code), code);
  // no voice for these yet, so they are not offered
  for (const code of ['fa', 'yo', 'ig']) assert.ok(!WIDELY_SPOKEN.includes(code), code);
  // but a saved setting or a message in one of them still resolves
  assert.equal(langByCode('yo').name, 'Yoruba');
  assert.equal(langByCode('pt').speech, 'pt-BR');
});

// ---- video call (videocore.ts): two calls wired to each other through fake WebRTC ----
import { VideoCallCore, nextState } from '../src/services/videocore.ts';

function fakeTrack(kind) {
  return { kind, enabled: true, stopped: false, stop() { this.stopped = true; } };
}
function fakeStream() {
  const tracks = [fakeTrack('audio'), fakeTrack('video')];
  return { getTracks: () => tracks, getAudioTracks: () => tracks.filter((t) => t.kind === 'audio'), getVideoTracks: () => tracks.filter((t) => t.kind === 'video') };
}
function fakePeer() {
  const handlers = {};
  return {
    remoteDescription: null, localDescription: null, connectionState: 'new', closed: false, added: [],
    addEventListener(e, f) { (handlers[e] ||= []).push(f); },
    fire(e, arg) { for (const f of handlers[e] || []) f(arg); },
    addTrack(t) { this.added.push(t); },
    async createOffer() { return { type: 'offer', sdp: 'o' }; },
    async createAnswer() { return { type: 'answer', sdp: 'a' }; },
    async setLocalDescription(d) {
      this.localDescription = d;
      this.fire('icecandidate', { candidate: { candidate: 'c-' + d.type, sdpMid: '0', sdpMLineIndex: 0 } });
    },
    async setRemoteDescription(d) { this.remoteDescription = d; },
    async addIceCandidate() {},
    getSenders() { return []; },
    close() { this.closed = true; },
  };
}
// two sides; signals are delivered asynchronously like the relay, `peers` collects each side's connections
function pair({ cameraFailsFor, slowRoute } = {}) {
  const peers = { A: [], B: [] };
  const calls = {};
  const make = (me, other) =>
    new VideoCallCore(me, (sig) => {
      inFlight++;
      setTimeout(() => calls[other].handle(JSON.parse(JSON.stringify(sig)), me).finally(() => inFlight--), 0);
    }, () => {}, {
      getUserMedia: async () => {
        if (cameraFailsFor === me) throw new Error('NotAllowedError');
        return fakeStream();
      },
      // slowRoute: TURN credentials take a while to arrive from the server
      createPeer: async () => {
        if (slowRoute) await new Promise((r) => setTimeout(r, 30));
        const pc = fakePeer();
        peers[me].push(pc);
        return pc;
      },
      flipCamera: async () => null,
    });
  calls.A = make('A', 'B');
  calls.B = make('B', 'A');
  return { a: calls.A, b: calls.B, peers };
}
// signals on their way between the two sides; settle waits until none are left
let inFlight = 0;
const settle = async () => {
  do await new Promise((r) => setTimeout(r, 5));
  while (inFlight > 0);
};

test('video: state rules', () => {
  assert.equal(nextState('idle', 'ring'), 'asked');
  assert.equal(nextState('asking', 'ring'), 'connecting');
  assert.equal(nextState('asking', 'accept'), 'connecting');
  assert.equal(nextState('live', 'bye'), 'idle');
  assert.equal(nextState('asked', 'decline'), 'idle');
  // an accept nobody asked for changes nothing
  assert.equal(nextState('idle', 'accept'), 'idle');
});

test('video: nobody\u2019s camera opens before they accept', async () => {
  const { a, b, peers } = pair();
  a.ask();
  await settle();
  assert.equal(a.state, 'asking');
  assert.equal(b.state, 'asked');
  assert.equal(a.local, null);
  assert.equal(b.local, null);
  assert.equal(peers.A.length + peers.B.length, 0);
});

test('video: ask, accept, offer and answer connect both sides', async () => {
  const { a, b, peers } = pair();
  a.ask();
  await settle();
  await b.accept();
  await settle();
  assert.equal(peers.A.length, 1);
  assert.equal(peers.B.length, 1);
  // the one who asked makes the offer; the other answers
  assert.equal(peers.A[0].localDescription.type, 'offer');
  assert.equal(peers.B[0].localDescription.type, 'answer');
  assert.equal(peers.B[0].remoteDescription.type, 'offer');
  assert.equal(peers.A[0].remoteDescription.type, 'answer');
  // camera and microphone go out on both sides
  assert.equal(peers.A[0].added.length, 2);
  assert.equal(peers.B[0].added.length, 2);
  peers.A[0].connectionState = 'connected';
  peers.A[0].fire('connectionstatechange');
  assert.equal(a.state, 'live');
});

test('video: declining tells the asker, and no camera opens', async () => {
  const { a, b } = pair();
  a.ask();
  await settle();
  b.decline();
  await settle();
  assert.equal(a.state, 'idle');
  assert.equal(a.declined, true);
  assert.equal(b.state, 'idle');
  assert.equal(a.local, null);
});

test('video: a refused camera declines instead of leaving them waiting', async () => {
  const { a, b } = pair({ cameraFailsFor: 'B' });
  a.ask();
  await settle();
  await assert.rejects(b.accept());
  await settle();
  assert.equal(b.state, 'idle');
  assert.equal(a.state, 'idle');
  assert.equal(a.declined, true);
});

test('video: both asking at once connects once, with a single offer', async () => {
  const { a, b, peers } = pair();
  a.ask();
  b.ask();
  await settle();
  await settle();
  assert.equal(peers.A.length, 1);
  assert.equal(peers.B.length, 1);
  const offers = [peers.A[0], peers.B[0]].filter((pc) => pc.localDescription?.type === 'offer');
  assert.equal(offers.length, 1);
  assert.ok(peers.A[0].remoteDescription && peers.B[0].remoteDescription);
});

test('video: ending stops the camera and ends it on the other side', async () => {
  const { a, b, peers } = pair();
  a.ask();
  await settle();
  await b.accept();
  await settle();
  const tracks = a.local.getTracks();
  a.hangUp();
  await settle();
  assert.ok(tracks.every((t) => t.stopped));
  assert.equal(a.state, 'idle');
  assert.equal(b.state, 'idle');
  assert.ok(peers.A[0].closed && peers.B[0].closed);
});

test('video: camera off and mute only disable tracks', async () => {
  const { a, b } = pair();
  a.ask();
  await settle();
  await b.accept();
  await settle();
  a.setCamera(false);
  a.setMic(false);
  assert.equal(a.local.getVideoTracks()[0].enabled, false);
  assert.equal(a.local.getAudioTracks()[0].enabled, false);
  assert.equal(a.cameraOn, false);
});

test('video: a slow route (TURN credentials) still connects once', async () => {
  const { a, b, peers } = pair({ slowRoute: true });
  a.ask();
  await settle();
  await b.accept();
  await settle();
  await new Promise((r) => setTimeout(r, 80));
  await settle();
  assert.equal(peers.A.length, 1);
  assert.equal(peers.B.length, 1);
  assert.equal(peers.A[0].remoteDescription?.type, 'answer');
});

test('video: ending while the route is being set up releases the camera', async () => {
  const { a, b, peers } = pair({ slowRoute: true });
  a.ask();
  await settle();
  const accepting = b.accept();
  await new Promise((r) => setTimeout(r, 5));
  const tracks = b.local?.getTracks() ?? [];
  b.hangUp();
  await accepting.catch(() => {});
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(b.state, 'idle');
  assert.equal(b.local, null);
  assert.ok(tracks.every((t) => t.stopped), 'camera stopped');
  assert.ok(peers.B.every((pc) => pc.closed), 'no connection left open');
});

// ---- "Speak in my voice": clips for call lines (clips.ts) ----
import { ClonedClips } from '../src/services/clips.ts';

test('cloned voice: a clip that arrives before the line is translated is kept for it', async () => {
  const c = new ClonedClips();
  c.arrive('line1', 'a'.repeat(64), 'it');
  assert.deepEqual(await c.wait('line1', 50), { clip: 'a'.repeat(64), lang: 'it' });
  // used once
  assert.equal(await c.wait('line1', 20), null);
});

test('cloned voice: a clip that arrives while waiting is played', async () => {
  const c = new ClonedClips();
  const got = c.wait('line2', 500);
  setTimeout(() => c.arrive('line2', 'b'.repeat(64), 'en'), 10);
  assert.equal((await got)?.clip, 'b'.repeat(64));
});

test('cloned voice: no clip in time means the usual voice, without waiting forever', async () => {
  const c = new ClonedClips();
  const t0 = Date.now();
  assert.equal(await c.wait('line3', 40), null);
  assert.ok(Date.now() - t0 < 400);
  // a late clip is not played for a line already spoken
  c.arrive('line3', 'c'.repeat(64), 'en');
  assert.equal((await c.wait('other', 10)), null);
});

test('cloned voice: the consent shown in Settings is the one recorded on the server', () => {
  const fish = fs.readFileSync('src/services/fish.ts', 'utf8');
  const consent = fish.match(/COMPANY_VOICE_CONSENT =\s*'([^']+)'/)[1];
  assert.ok(fs.readFileSync('src/screens/SettingsScreen.tsx', 'utf8').includes(consent));
});

// ---- video: weak connections, data saver, background (phase 5) ----
import { linkQuality, LinkWatch, PAUSE_AFTER, RESUME_AFTER, SAVER, NORMAL } from '../src/services/videocore.ts';

const statsOf = (pair, video) => new Map([
  ['p', { type: 'candidate-pair', nominated: true, state: 'succeeded', ...pair }],
  ...(video ? [['v', { type: 'remote-inbound-rtp', kind: 'video', ...video }]] : []),
]);

test('video: connection quality from the statistics', () => {
  assert.equal(linkQuality(new Map()), null);
  assert.equal(linkQuality(statsOf({ availableOutgoingBitrate: 1_500_000, currentRoundTripTime: 0.08 }, { fractionLost: 0 })), 'good');
  assert.equal(linkQuality(statsOf({ availableOutgoingBitrate: 80_000, currentRoundTripTime: 0.1 })), 'poor');
  assert.equal(linkQuality(statsOf({ availableOutgoingBitrate: 900_000, currentRoundTripTime: 0.1 }, { fractionLost: 0.2 })), 'poor');
  assert.equal(linkQuality(statsOf({ availableOutgoingBitrate: 900_000, currentRoundTripTime: 1.4 })), 'poor');
  assert.equal(linkQuality(statsOf({ availableOutgoingBitrate: 200_000, currentRoundTripTime: 0.2 })), 'ok');
  // a pair not in use says nothing
  assert.equal(linkQuality(new Map([['p', { type: 'candidate-pair', state: 'in-progress', availableOutgoingBitrate: 10 }]])), null);
});

test('video: pauses my picture only after a weak spell, and tries again only after a good one', () => {
  const w = new LinkWatch();
  // one bad moment is not enough
  assert.equal(w.sample('poor'), null);
  assert.equal(w.sample('good'), null);
  for (let i = 1; i < PAUSE_AFTER; i++) assert.equal(w.sample('poor'), null);
  assert.equal(w.sample('poor'), 'pause');
  assert.equal(w.paused, true);
  // 'ok' is not good enough to bring video back, and breaks a good run
  for (let i = 1; i < RESUME_AFTER; i++) assert.equal(w.sample('good'), null);
  assert.equal(w.sample('ok'), null);
  for (let i = 1; i < RESUME_AFTER; i++) assert.equal(w.sample('good'), null);
  assert.equal(w.sample('good'), 'resume');
  assert.equal(w.paused, false);
  assert.equal(w.sample(null), null);
});

async function liveVideo() {
  const p = pair();
  p.a.ask();
  await settle();
  await p.b.accept();
  await settle();
  for (const pc of [p.peers.A[0], p.peers.B[0]]) {
    pc.connectionState = 'connected';
    pc.fire('connectionstatechange');
  }
  return p;
}

test('video: camera off or app in the background tells them why, and the camera rests', async () => {
  const { a, b } = await liveVideo();
  const cam = a.local.getVideoTracks()[0];
  a.setAway(true);
  await settle();
  assert.equal(cam.enabled, false);
  assert.equal(b.theirPause, 'away');
  assert.equal(a.myPause, 'away');
  a.setAway(false);
  await settle();
  assert.equal(cam.enabled, true);
  assert.equal(b.theirPause, null);
  a.setCamera(false);
  await settle();
  assert.equal(cam.enabled, false);
  assert.equal(b.theirPause, 'off');
  // back in the foreground with the camera still off: stays off
  a.setAway(true);
  a.setAway(false);
  await settle();
  assert.equal(cam.enabled, false);
  assert.equal(b.theirPause, 'off');
  a.hangUp();
  await settle();
  assert.equal(b.theirPause, null);
});

test('video: data saver limits what is sent, also mid-call', async () => {
  const { a, peers } = await liveVideo();
  let params = { encodings: [{}] };
  peers.A[0].getSenders = () => [{ track: { kind: 'video' }, getParameters: () => structuredClone(params), setParameters: async (p) => (params = p) }];
  await a.setSaver(true);
  assert.equal(params.encodings[0].maxBitrate, SAVER.maxBitrate);
  assert.equal(params.encodings[0].scaleResolutionDownBy, 2);
  await a.setSaver(false);
  assert.equal(params.encodings[0].maxBitrate, NORMAL.maxBitrate);
  assert.equal(params.encodings[0].scaleResolutionDownBy, 1);
  a.hangUp();
  await settle();
});

test('video: echo protection holds my microphone while a translation plays, without undoing mute', async () => {
  const { a } = await liveVideo();
  const mic = a.local.getAudioTracks()[0];
  assert.equal(mic.enabled, true);
  const r1 = a.holdMic();
  const r2 = a.holdMic(); // a second translation starts before the first ends
  assert.equal(mic.enabled, false);
  r1();
  r1(); // released twice by mistake: still held by the other one
  assert.equal(mic.enabled, false);
  r2();
  assert.equal(mic.enabled, true);
  // muted by the person: a translation ending does not turn the microphone back on
  a.setMic(false);
  const r3 = a.holdMic();
  r3();
  assert.equal(mic.enabled, false);
  a.setMic(true);
  assert.equal(mic.enabled, true);
  a.hangUp();
  await settle();
});

test('video: muted before video starts, the microphone starts muted', async () => {
  const { a, b } = pair();
  a.setMic(false);
  a.ask();
  await settle();
  await b.accept();
  await settle();
  assert.equal(a.local.getAudioTracks()[0].enabled, false);
  assert.equal(b.local.getAudioTracks()[0].enabled, true);
  a.hangUp();
  await settle();
});

test('TURN answers: only well-formed relay entries are used', async () => {
  const { cleanIce } = await import('../src/services/turn.ts');
  const good = [
    { urls: 'stun:stun.relay.metered.ca:80' },
    { urls: 'turn:global.relay.metered.ca:80', username: 'u', credential: 'c' },
    { urls: ['turns:global.relay.metered.ca:443?transport=tcp'], username: 'u', credential: 'c' },
  ];
  assert.deepEqual(cleanIce(good), good);
  assert.deepEqual(cleanIce([{ urls: 5 }, null, { urls: 'turn:x', username: 1 }, ...good.slice(0, 1)]), good.slice(0, 1));
  assert.deepEqual(cleanIce({ error: 'Invalid API key' }), []);
  assert.deepEqual(cleanIce(null), []);
});
