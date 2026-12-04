// Translate+ server: one small process for three jobs.
//   /mqtt       the call relay (MQTT over WebSocket). It passes on end-to-end encrypted messages
//               it cannot read, and stores nothing.
//   /translate  premium translation with Claude Haiku, using the last few lines of the call as
//               context. Text is translated in memory and never stored or logged.
//   /crash      crash reports from users who allowed them: error message and stack only, no
//               conversation text, deleted after 30 days.
//   /turn       short-lived Cloudflare TURN credentials, so video calls get through networks that
//               block peer to peer. The video itself stays encrypted end to end.
//   /voice      cloned voices on Global Gain Digital's Fish Audio account: create (with the
//               user's recorded consent), delete, and speak a translated line in the speaker's
//               voice. A spoken clip is kept in memory for at most a minute, for the listener to
//               fetch once, and is never written to disk.
//   /health     for the hosting platform.
//
// Environment: PORT (default 8080), ANTHROPIC_API_KEY (translation off without it),
// APP_TOKEN (shared with the app; requests without it are refused), ADMIN_TOKEN (to read crash
// reports), DATA_DIR (crash reports and the voice consent record; default ./data),
// CF_TURN_KEY_ID and CF_TURN_KEY_TOKEN (TURN off without them), FISH_API_KEY (cloned voices off
// without it), FISH_MODEL (default s2.1-pro, Fish Audio's paid model, as the app).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { WebSocketServer, createWebSocketStream } from 'ws';

const require = createRequire(import.meta.url);
const AedesModule = require('aedes');
const Aedes = AedesModule.Aedes ?? AedesModule.default ?? AedesModule;

const PORT = Number(process.env.PORT || 8080);
const APP_TOKEN = process.env.APP_TOKEN || '';
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
const DATA_DIR = process.env.DATA_DIR || path.resolve('data');
const MODEL = 'claude-haiku-5-5';
const FISH_BASE = process.env.FISH_BASE || 'https://api.fish.audio';
// the same model the app uses with a personal key; set FISH_MODEL to change it for everyone
const FISH_MODEL = process.env.FISH_MODEL || 's2.1-pro';
const CF_TURN_BASE = process.env.CF_TURN_BASE || 'https://rtc.live.cloudflare.com';
// TURN credentials last as long as the longest call we expect
const TURN_TTL_S = 4 * 3600;
const CLIP_MS = 60000;
const CRASH_DAYS = 30;

// ---------------- relay ----------------
const broker = typeof Aedes.createBroker === 'function' ? await Aedes.createBroker() : new Aedes();
// a relay, not a store: no retained messages, and nothing is ever written to disk
broker.authorizePublish = (client, packet, done) => {
  packet.retain = false;
  if (!packet.topic.startsWith('tplus/')) return done(new Error('topic not allowed'));
  if (packet.payload && packet.payload.length > 16 * 1024) return done(new Error('message too large'));
  done(null);
};
broker.authorizeSubscribe = (client, sub, done) => done(null, sub.topic.startsWith('tplus/') && !sub.topic.includes('#') && !sub.topic.includes('+') ? sub : null);

// ---------------- small helpers ----------------
function send(res, status, body, headers = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, {
    'content-type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type, x-app-token',
    'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(text);
}

function readJson(req, max = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > max) {
        reject(new Error('too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(new Error('bad json'));
      }
    });
    req.on('error', reject);
  });
}

/** The raw body (a voice recording), up to max bytes. */
function readBody(req, max) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > max) {
        reject(new Error('too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// requests per minute per address, so one client cannot run up the bill
const hits = new Map();
function allowed(key, perMinute) {
  const now = Date.now();
  const list = (hits.get(key) || []).filter((t) => now - t < 60000);
  if (list.length >= perMinute) return false;
  list.push(now);
  hits.set(key, list);
  return true;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, list] of hits) if (!list.some((t) => now - t < 60000)) hits.delete(k);
}, 60000).unref();

const clientIp = (req) => (req.headers['fly-client-ip'] || req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').toString().split(',')[0].trim();

// ---------------- translation ----------------
let anthropic = null;
async function claude() {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  if (!anthropic) {
    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    anthropic = new Anthropic();
  }
  return anthropic;
}

const SYSTEM =
  'You translate one line of a live phone call. The line is what a person just said, as speech ' +
  'recognition wrote it: often without punctuation or capitals, sometimes with two sentences run ' +
  'together, sometimes with a misheard word. The earlier lines of the call are given for context: ' +
  'use them to resolve short replies ("yes, the second one"), pronouns and misheard words, but ' +
  'translate only the new line. Keep every number, time, price and name exactly. Never drop a ' +
  'negation. Use the natural spoken register of the target language, and the formal or informal ' +
  'form of address when one is requested. Do not add anything the speaker did not say.';

const SCHEMA = {
  type: 'object',
  properties: {
    translation: { type: 'string', description: 'The new line, translated' },
  },
  required: ['translation'],
  additionalProperties: false,
};

async function translate(body) {
  const client = await claude();
  if (!client) return { status: 503, body: { error: 'translation not configured' } };
  const text = String(body.text || '').slice(0, 2000);
  const from = String(body.from || 'auto').slice(0, 20);
  const to = String(body.to || '').slice(0, 20);
  if (!text.trim() || !to) return { status: 400, body: { error: 'text and to are required' } };
  const register = body.register === 'formal' || body.register === 'informal' ? body.register : null;
  // the last few lines of the call, oldest first: [{ who: 'me' | 'them', text }]
  const context = Array.isArray(body.context)
    ? body.context.slice(-6).map((l) => `${l?.who === 'me' ? 'Speaker' : 'Other person'}: ${String(l?.text || '').slice(0, 500)}`)
    : [];
  const prompt = [
    `Translate from ${from === 'auto' ? 'the language it is in' : from} into ${to}.`,
    register ? `Address the listener in the ${register} form.` : '',
    context.length ? `Earlier in the call:\n${context.join('\n')}` : '',
    `New line to translate:\n${text}`,
  ]
    .filter(Boolean)
    .join('\n\n');
  const response = await client.messages.create({
    model: MODEL,
    max_tokens: 2000,
    // a call cannot wait: no extended reasoning, low effort
    thinking: { type: 'disabled' },
    output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
    system: SYSTEM,
    messages: [{ role: 'user', content: prompt }],
  });
  if (response.stop_reason === 'refusal') return { status: 502, body: { error: 'declined' } };
  const out = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  const translation = JSON.parse(out).translation;
  if (typeof translation !== 'string' || !translation.trim()) return { status: 502, body: { error: 'empty' } };
  return { status: 200, body: { text: translation, model: MODEL } };
}

// ---------------- crash reports ----------------
fs.mkdirSync(DATA_DIR, { recursive: true });
const crashFile = () => path.join(DATA_DIR, `crashes-${new Date().toISOString().slice(0, 10)}.jsonl`);

/** Only technical fields are kept: no free text that could hold what someone said. */
function cleanCrash(b) {
  const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : undefined);
  return {
    at: new Date().toISOString(),
    message: str(b.message, 300),
    stack: str(b.stack, 4000),
    version: str(b.version, 40),
    platform: str(b.platform, 20),
    os: str(b.os, 40),
    fatal: !!b.fatal,
  };
}

function pruneCrashes() {
  const cutoff = Date.now() - CRASH_DAYS * 86400000;
  for (const f of fs.readdirSync(DATA_DIR)) {
    const m = f.match(/^crashes-(\d{4}-\d{2}-\d{2})\.jsonl$/);
    if (m && Date.parse(m[1]) < cutoff) fs.rmSync(path.join(DATA_DIR, f), { force: true });
  }
}
pruneCrashes();
setInterval(pruneCrashes, 6 * 3600000).unref();

// ---------------- TURN (Cloudflare) ----------------
async function turnServers() {
  const id = process.env.CF_TURN_KEY_ID, token = process.env.CF_TURN_KEY_TOKEN;
  if (!id || !token) return { status: 503, body: { error: 'turn not configured' } };
  const r = await fetch(`${CF_TURN_BASE}/v1/turn/keys/${encodeURIComponent(id)}/credentials/generate-ice-servers`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ttl: TURN_TTL_S }),
  });
  if (!r.ok) {
    console.error('turn failed:', r.status);
    return { status: 502, body: { error: 'turn failed' } };
  }
  const { iceServers } = await r.json();
  if (!Array.isArray(iceServers)) return { status: 502, body: { error: 'turn failed' } };
  return { status: 200, body: { iceServers, ttl: TURN_TTL_S } };
}

// ---------------- cloned voices (Fish Audio) ----------------
// The consent record: which voice models exist on the company account, and when their owner
// consented. Required under GDPR art. 7(1) and the NDPA to show consent was given; deleted with the voice.
const voicesFile = path.join(DATA_DIR, 'voices.json');
const loadVoices = () => {
  try {
    return JSON.parse(fs.readFileSync(voicesFile, 'utf8'));
  } catch {
    return {};
  }
};
const saveVoices = (v) => fs.writeFileSync(voicesFile, JSON.stringify(v, null, 1));

const fishHeaders = () => ({ Authorization: `Bearer ${process.env.FISH_API_KEY}` });

async function createVoice(audio, contentType, consentAt, consentText) {
  if (!process.env.FISH_API_KEY) return { status: 503, body: { error: 'voices not configured' } };
  const at = Number(consentAt);
  // no consent, no voice: the app sends when the user agreed, and to what
  if (!at || at > Date.now() + 60000 || !consentText) return { status: 400, body: { error: 'consent required' } };
  if (audio.length < 8000) return { status: 400, body: { error: 'recording too short' } };
  const form = new FormData();
  form.append('type', 'tts');
  form.append('title', 'Translate+ voice');
  form.append('train_mode', 'fast');
  form.append('visibility', 'private');
  const ext = (contentType.split('/')[1] || 'm4a').split(';')[0];
  form.append('voices', new Blob([audio], { type: contentType }), `sample.${ext}`);
  const r = await fetch(`${FISH_BASE}/model`, { method: 'POST', headers: fishHeaders(), body: form });
  if (!r.ok) {
    console.error('voice create failed:', r.status);
    return { status: 502, body: { error: 'voice creation failed' } };
  }
  const id = String((await r.json())?._id || '');
  if (!id) return { status: 502, body: { error: 'voice creation failed' } };
  const voices = loadVoices();
  voices[id] = { consentAt: new Date(at).toISOString(), consent: consentText.slice(0, 500), createdAt: new Date().toISOString() };
  saveVoices(voices);
  return { status: 200, body: { id } };
}

async function deleteVoice(id) {
  const voices = loadVoices();
  if (!voices[id]) return { status: 404, body: { error: 'no such voice' } };
  if (process.env.FISH_API_KEY) {
    const r = await fetch(`${FISH_BASE}/model/${encodeURIComponent(id)}`, { method: 'DELETE', headers: fishHeaders() });
    if (!r.ok && r.status !== 404) return { status: 502, body: { error: 'delete failed, try again' } };
  }
  delete voices[id];
  saveVoices(voices);
  return { status: 204, body: '' };
}

// spoken clips waiting for the listener: id -> { audio, expires }. Memory only.
const clips = new Map();
setInterval(() => {
  const now = Date.now();
  for (const [k, c] of clips) if (c.expires < now) clips.delete(k);
}, 10000).unref();

async function speakAs(body) {
  if (!process.env.FISH_API_KEY) return { status: 503, body: { error: 'voices not configured' } };
  const voice = String(body.voice || '');
  const text = String(body.text || '').slice(0, 600);
  // only voices made here, with consent on record
  if (!loadVoices()[voice]) return { status: 403, body: { error: 'unknown voice' } };
  if (!text.trim()) return { status: 400, body: { error: 'text required' } };
  const speed = Math.min(1.5, Math.max(0.6, Number(body.speed) || 1));
  const r = await fetch(`${FISH_BASE}/v1/tts`, {
    method: 'POST',
    headers: { ...fishHeaders(), 'Content-Type': 'application/json', model: FISH_MODEL },
    body: JSON.stringify({ text, reference_id: voice, format: 'mp3', mp3_bitrate: 64, latency: 'balanced', prosody: { speed } }),
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) {
    console.error('voice speak failed:', r.status);
    return { status: 502, body: { error: 'speech failed' } };
  }
  const audio = Buffer.from(await r.arrayBuffer());
  const id = crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '');
  clips.set(id, { audio, expires: Date.now() + CLIP_MS });
  return { status: 200, body: { clip: id, bytes: audio.length } };
}

// ---------------- HTTP ----------------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://x');
  if (req.method === 'OPTIONS') return send(res, 204, '');
  // which features are switched on (no values, only yes or no), for the check after deploying
  if (url.pathname === '/health')
    return send(res, 200, {
      ok: true,
      translate: !!process.env.ANTHROPIC_API_KEY,
      turn: !!(process.env.CF_TURN_KEY_ID && process.env.CF_TURN_KEY_TOKEN),
      voices: !!process.env.FISH_API_KEY,
      token: !!APP_TOKEN,
    });

  const appOk = !APP_TOKEN || req.headers['x-app-token'] === APP_TOKEN;

  if (url.pathname === '/translate' && req.method === 'POST') {
    if (!appOk) return send(res, 401, { error: 'unauthorised' });
    if (!allowed('t:' + clientIp(req), 120)) return send(res, 429, { error: 'slow down' });
    try {
      const out = await translate(await readJson(req));
      return send(res, out.status, out.body);
    } catch (e) {
      // the error only, never the text that was being translated
      console.error('translate failed:', e?.status || '', e?.message || e);
      return send(res, 502, { error: 'translation failed' });
    }
  }

  if (url.pathname === '/crash' && req.method === 'POST') {
    if (!appOk) return send(res, 401, { error: 'unauthorised' });
    if (!allowed('c:' + clientIp(req), 10)) return send(res, 429, { error: 'slow down' });
    try {
      fs.appendFileSync(crashFile(), JSON.stringify(cleanCrash(await readJson(req, 16 * 1024))) + '\n');
      return send(res, 204, '');
    } catch {
      return send(res, 400, { error: 'bad report' });
    }
  }

  if (url.pathname === '/turn' && req.method === 'POST') {
    if (!appOk) return send(res, 401, { error: 'unauthorised' });
    if (!allowed('r:' + clientIp(req), 30)) return send(res, 429, { error: 'slow down' });
    try {
      const out = await turnServers();
      return send(res, out.status, out.body);
    } catch (e) {
      console.error('turn failed:', e?.message || e);
      return send(res, 502, { error: 'turn failed' });
    }
  }

  if (url.pathname === '/voice' && req.method === 'POST') {
    if (!appOk) return send(res, 401, { error: 'unauthorised' });
    if (!allowed('v:' + clientIp(req), 5)) return send(res, 429, { error: 'slow down' });
    try {
      const audio = await readBody(req, 10 * 1024 * 1024);
      const out = await createVoice(audio, String(req.headers['content-type'] || 'audio/mp4'), url.searchParams.get('consentAt'), url.searchParams.get('consent') || '');
      return send(res, out.status, out.body);
    } catch (e) {
      console.error('voice create failed:', e?.message || e);
      return send(res, 400, { error: 'bad recording' });
    }
  }

  const voiceDel = url.pathname.match(/^\/voice\/([A-Za-z0-9_-]{1,80})$/);
  if (voiceDel && req.method === 'DELETE') {
    if (!appOk) return send(res, 401, { error: 'unauthorised' });
    const out = await deleteVoice(voiceDel[1]).catch(() => ({ status: 502, body: { error: 'delete failed, try again' } }));
    return send(res, out.status, out.body);
  }

  if (url.pathname === '/voice/speak' && req.method === 'POST') {
    if (!appOk) return send(res, 401, { error: 'unauthorised' });
    if (!allowed('s:' + clientIp(req), 60)) return send(res, 429, { error: 'slow down' });
    try {
      const out = await speakAs(await readJson(req, 8 * 1024));
      return send(res, out.status, out.body);
    } catch (e) {
      // the error only, never the text
      console.error('voice speak failed:', e?.message || e);
      return send(res, 502, { error: 'speech failed' });
    }
  }

  // the listener fetches the clip; the unguessable id is the permission, as it only travels
  // through the call's encrypted channel
  const clip = url.pathname.match(/^\/voice\/clip\/([a-f0-9]{64})$/);
  if (clip && req.method === 'GET') {
    const c = clips.get(clip[1]);
    if (!c || c.expires < Date.now()) return send(res, 404, { error: 'gone' });
    res.writeHead(200, { 'content-type': 'audio/mpeg', 'access-control-allow-origin': '*', 'cache-control': 'no-store', 'content-length': c.audio.length });
    return res.end(c.audio);
  }

  if (url.pathname === '/crash' && req.method === 'GET') {
    if (!ADMIN_TOKEN || url.searchParams.get('key') !== ADMIN_TOKEN) return send(res, 401, { error: 'unauthorised' });
    const files = fs.readdirSync(DATA_DIR).filter((f) => f.startsWith('crashes-')).sort().slice(-7);
    const lines = files.flatMap((f) => fs.readFileSync(path.join(DATA_DIR, f), 'utf8').split('\n').filter(Boolean));
    return send(res, 200, lines.slice(-500).map((l) => JSON.parse(l)));
  }

  send(res, 404, { error: 'not found' });
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
server.on('upgrade', (req, socket, head) => {
  if (!(req.url || '').startsWith('/mqtt')) return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => {
    const stream = createWebSocketStream(ws);
    stream.on('error', () => stream.destroy());
    broker.handle(stream, req);
  });
});
// the MQTT-over-WebSocket subprotocol
wss.options.handleProtocols = (protocols) => (protocols.has('mqtt') ? 'mqtt' : false);

server.listen(PORT, () => console.log(`Translate+ server on :${PORT} (translation ${process.env.ANTHROPIC_API_KEY ? 'on' : 'off'})`));
