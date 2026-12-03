// Fish Audio client: voice cloning (create a private voice model from a recording)
// and text-to-speech in that voice. With the app's server configured (SERVER_URL), voices live on
// Global Gain Digital's account through the server; otherwise on the user's own free API key.
import { Platform } from 'react-native';
import { File } from 'expo-file-system';
import { readSecret, writeSecret } from './keystore';
import { APP_TOKEN, SERVER_URL } from '../config';
import { getSettings } from '../store';
import { t } from '../i18n/t';

/** Voices on the company account, through the app's server: no key for the user to manage. */
export const companyVoices = () => !!SERVER_URL;
const server = (p: string) => SERVER_URL.replace(/\/+$/, '') + p;

/**
 * What the user agrees to before recording, in English as the record of consent (the app shows it
 * translated). Sent with the recording and kept with the voice until it is deleted.
 */
export const COMPANY_VOICE_CONSENT =
  'This is my own voice. I agree that Global Gain Digital sends my recording to its voice provider, Fish Audio, to make a voice that speaks my translated words in calls. People I talk to are told it is a cloned voice. I can withdraw at any time by deleting the voice.';

async function serverFailure(res: Response): Promise<Error> {
  if (res.status === 429) return new Error(t('Too many requests, try again shortly.'));
  if (res.status === 400) return new Error(t('The recording could not be used. Record at least 10 seconds in a quiet place.'));
  return new Error(t('The voice service is not available right now. Try again later.'));
}

async function recordingBytes(fileUri: string): Promise<{ body: Blob | ArrayBuffer; type: string }> {
  if (Platform.OS === 'web') {
    const blob = await (await fetch(fileUri)).blob();
    return { body: blob, type: blob.type || 'audio/webm' };
  }
  return { body: await new File(fileUri).arrayBuffer(), type: 'audio/mp4' };
}

const BASE = 'https://api.fish.audio';

let cachedKey: string | null | undefined;

export async function getFishKey(): Promise<string | null> {
  if (cachedKey !== undefined) return cachedKey;
  cachedKey = await readSecret();
  return cachedKey;
}

export async function setFishKey(key: string): Promise<void> {
  const k = key.trim();
  await writeSecret(k); // throws if storage is blocked, so the UI can say so
  cachedKey = k || null;
}

async function failure(res: Response): Promise<Error> {
  let detail = '';
  try {
    const body = await res.json();
    detail = body?.message || body?.detail || '';
  } catch {}
  if (res.status === 401) return new Error(t('Fish Audio rejected the API key. Check it in Settings.'));
  if (res.status === 402) return new Error(t('Fish Audio: no credit left on this account.'));
  if (res.status === 429) return new Error(t('Fish Audio: too many requests, try again shortly.'));
  return new Error(t('Fish Audio error {status}{n}', { status: res.status, n: detail ? ': ' + detail : '' }));
}

export async function createVoice(title: string, fileUri: string): Promise<{ id: string; title: string }> {
  if (companyVoices()) {
    const consentAt = getSettings().voiceConsentAt;
    if (!consentAt) throw new Error(t('Agree to making a voice from your recording first.'));
    const { body, type } = await recordingBytes(fileUri);
    const q = `consentAt=${consentAt}&consent=${encodeURIComponent(COMPANY_VOICE_CONSENT)}`;
    const res = await fetch(server(`/voice?${q}`), { method: 'POST', headers: { 'x-app-token': APP_TOKEN, 'content-type': type }, body: body as any });
    if (!res.ok) throw await serverFailure(res);
    const { id } = await res.json();
    if (!id) throw new Error(t('The voice service is not available right now. Try again later.'));
    return { id: String(id), title };
  }
  const key = await getFishKey();
  if (!key) throw new Error(t('Add your Fish Audio API key first.'));
  const form = new FormData();
  form.append('type', 'tts');
  form.append('title', title);
  form.append('train_mode', 'fast');
  form.append('visibility', 'private');
  if (Platform.OS === 'web') {
    // a browser recording is a blob: URL; FormData needs the actual Blob
    const blob = await (await fetch(fileUri)).blob();
    const ext = (blob.type.split('/')[1] || 'webm').split(';')[0];
    form.append('voices', blob, `sample.${ext}`);
  } else {
    form.append('voices', { uri: fileUri, name: 'sample.m4a', type: 'audio/mp4' } as any);
  }
  const res = await fetch(`${BASE}/model`, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form });
  if (!res.ok) throw await failure(res);
  const body = await res.json();
  if (!body?._id) throw new Error(t('Fish Audio did not return a voice id.'));
  return { id: String(body._id), title: String(body.title ?? title) };
}

export async function deleteVoice(id: string): Promise<void> {
  if (companyVoices()) {
    const res = await fetch(server(`/voice/${encodeURIComponent(id)}`), { method: 'DELETE', headers: { 'x-app-token': APP_TOKEN } });
    if (!res.ok && res.status !== 404) throw await serverFailure(res);
    return;
  }
  const key = await getFishKey();
  if (!key) return;
  const res = await fetch(`${BASE}/model/${encodeURIComponent(id)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${key}` } });
  if (!res.ok && res.status !== 404) throw await failure(res);
}

/**
 * Speaks a line in a voice on the company account. The server keeps the clip in memory for a minute:
 * the returned id is what the listener needs to fetch it (fetchClip), and it travels only through
 * the call's encrypted channel.
 */
export async function speakAsClip(text: string, voiceId: string, speed: number): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const res = await fetch(server('/voice/speak'), {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'x-app-token': APP_TOKEN, 'content-type': 'application/json' },
      body: JSON.stringify({ voice: voiceId, text, speed }),
    });
    if (!res.ok) throw await serverFailure(res);
    const { clip } = await res.json();
    if (!/^[a-f0-9]{64}$/.test(clip || '')) throw new Error(t('The voice service is not available right now. Try again later.'));
    return clip;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchClip(clip: string): Promise<ArrayBuffer> {
  if (!/^[a-f0-9]{64}$/.test(clip)) throw new Error('bad clip');
  const res = await fetch(server(`/voice/clip/${clip}`));
  if (!res.ok) throw new Error('clip gone');
  return res.arrayBuffer();
}

export async function synthesize(text: string, voiceId: string, model: string, speed: number): Promise<ArrayBuffer> {
  if (companyVoices()) return fetchClip(await speakAsClip(text, voiceId, speed));
  const key = await getFishKey();
  if (!key) throw new Error(t('Add your Fish Audio API key first.'));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const res = await fetch(`${BASE}/v1/tts`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', model },
      body: JSON.stringify({
        text,
        reference_id: voiceId,
        format: 'mp3',
        mp3_bitrate: 64,
        latency: 'balanced',
        prosody: { speed },
      }),
    });
    if (!res.ok) throw await failure(res);
    return await res.arrayBuffer();
  } finally {
    clearTimeout(timer);
  }
}
