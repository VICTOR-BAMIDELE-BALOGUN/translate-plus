// Sending speech before the sentence is over. When the speaker pauses briefly, what they
// have said so far is sent at once instead of waiting for the recogniser to decide the
// sentence has ended; the rest of the sentence follows on its own. Pure, so it can be tested.
//
// Chinese, Japanese, Thai, Lao, Khmer and Burmese are written without spaces between words, so
// "words" cannot be counted by splitting on spaces there: a whole sentence would look like one
// word. What was already sent is therefore tracked as text, and lengths are measured in
// characters for those scripts.

export function words(text: string): string[] {
  return text.trim().split(/\s+/).filter(Boolean);
}

const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
// Thai, Lao, Khmer and Burmese words are several characters long; a Chinese or Japanese
// character is often a word in itself
const LONG_WORDED = /[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/** Whether the text is in a script written without spaces between words. */
export function isUnspaced(text: string): boolean {
  return UNSPACED.test(text);
}

/** Letters in the text, ignoring spaces and punctuation. */
function letters(text: string): string[] {
  return [...text.replace(/[^\p{L}\p{M}\p{N}]/gu, '')];
}

/**
 * The part of a recognised utterance not sent yet, given the text already sent from it.
 * Normally the transcript still starts with what was sent; when the recogniser has rewritten
 * the start, as much as was sent is skipped, counted in words, or in characters for scripts
 * without spaces.
 */
export function unsent(text: string, sent: string): string {
  const t = text.trim();
  const s = sent.trim();
  if (!s) return t;
  if (t.toLowerCase().startsWith(s.toLowerCase())) return t.slice(s.length).trim();
  if (isUnspaced(s)) {
    // skip as many letters as were sent, keeping the rest exactly as written
    let skip = letters(s).length;
    let i = 0;
    const chars = [...t];
    while (i < chars.length && skip > 0) {
      if (/[\p{L}\p{M}\p{N}]/u.test(chars[i])) skip--;
      i++;
    }
    return chars.slice(i).join('').trim();
  }
  return words(t).slice(words(s).length).join(' ');
}

/** Whether a pending piece is worth sending on its own: a single filler word is not. */
export function worthSending(piece: string, minWords = 2): boolean {
  const clean = piece.trim();
  if (!clean) return false;
  if (isUnspaced(clean)) return letters(clean).length >= (LONG_WORDED.test(clean) ? 4 : 2);
  const w = words(clean);
  if (w.length >= minWords) return true;
  // one long word ("Grazie", "Perfetto", "Arrivederci") still makes sense alone
  return w.length === 1 && w[0].replace(/[^\p{L}]/gu, '').length >= 6;
}

/** Enough said to be worth translating ahead: two words, or a few characters without spaces. */
export function enoughToPreview(text: string): boolean {
  const clean = text.trim();
  if (isUnspaced(clean)) return letters(clean).length >= (LONG_WORDED.test(clean) ? 6 : 3);
  return words(clean).length >= 2;
}
