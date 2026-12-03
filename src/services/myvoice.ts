// "Speak in my voice": in a call, the listener hears my translated words in my own cloned voice.
//
// Speaker: the call line goes out as usual, marked `cv` (a clip follows). My phone translates it
// into their language, has the server speak it in my voice (the clip stays in the server's memory
// for a minute), and sends the clip's id as a 'voice' message. If that fails it sends an empty one,
// so their phone does not wait for nothing.
// Listener: waits a few seconds for the clip, fetches and plays it, labelled as a cloned voice;
// otherwise, or with cloned voices turned off, the usual voice reads the translation.
import { companyVoices, fetchClip, speakAsClip } from './fish';
import { translateHeard } from './translator';
import { getSettings } from '../store';
import type { Register } from './register';
import { ClonedClips } from './clips';

export { ClonedClips, CLIP_WAIT_MS } from './clips';

/** The voice my calls are spoken in, or null: needs a voice on the company account, and not in Private mode. */
export function myCallVoice(): string | null {
  const s = getSettings();
  if (!s.callInMyVoice || !companyVoices() || s.privateMode) return null;
  return s.activeVoiceId && s.voices.some((v) => v.id === s.activeVoiceId) ? s.activeVoiceId : null;
}

const base = (l: string) => l.split('-')[0];

/** Speaker side, after a call line went out marked `cv`. */
export async function sendMyVoice(
  send: (clip: string, lang: string, ref: string) => void,
  ref: string,
  text: string,
  myLang: string,
  theirLang: string,
  register: Register
) {
  const voice = myCallVoice();
  if (!voice) return send('', theirLang, ref);
  try {
    const heard = base(myLang) === base(theirLang) ? text : (await translateHeard(text, myLang, theirLang, register, true)).text;
    send(await speakAsClip(heard, voice, getSettings().speechRate), theirLang, ref);
  } catch {
    send('', theirLang, ref);
  }
}

/**
 * The audio of their line in their cloned voice, or null to use the usual voice: turned off, not
 * coming, failed, too slow, or in a language other than mine.
 */
export async function clonedAudio(clips: ClonedClips, ref: string, myLang: string, fetch = fetchClip): Promise<ArrayBuffer | null> {
  if (!getSettings().hearClonedVoices) return null;
  const c = await clips.wait(ref);
  if (!c?.clip || base(c.lang) !== base(myLang)) return null;
  try {
    return await fetch(c.clip);
  } catch {
    return null;
  }
}
