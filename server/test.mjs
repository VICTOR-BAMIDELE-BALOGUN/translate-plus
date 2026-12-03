// Starts the server on a spare port and checks every job it does:
//   node test.mjs
// Uses the app's own MQTT client (paho-mqtt) from the project root, like a phone would.
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import http from 'node:http';

const require = createRequire(path.resolve('..', 'package.json'));
const Paho = require('paho-mqtt');

const PORT = 18000 + Math.floor(Math.random() * 1000);
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'tplus-'));
const base = `http://127.0.0.1:${PORT}`;
// fake Fish Audio and Cloudflare, so the tests need no accounts and cost nothing
const upstream = [];
const FAKE_MP3 = Buffer.alloc(30000, 7);
const fake = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    upstream.push({ method: req.method, url: req.url, auth: req.headers.authorization, model: req.headers.model, type: req.headers['content-type'], body });
    if (req.url.endsWith('/credentials/generate-ice-servers')) {
      res.writeHead(201, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ iceServers: [{ urls: ['stun:stun.cloudflare.com:3478'] }, { urls: ['turn:turn.cloudflare.com:3478?transport=udp'], username: 'u', credential: 'p' }] }));
    }
    if (req.url === '/model' && req.method === 'POST') {
      res.writeHead(201, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ _id: 'voice123', title: 'x' }));
    }
    if (req.url.startsWith('/model/') && req.method === 'DELETE') return res.writeHead(200).end();
    if (req.url === '/v1/tts') {
      res.writeHead(200, { 'content-type': 'audio/mpeg' });
      return res.end(FAKE_MP3);
    }
    res.writeHead(404).end();
  });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
const FAKE = `http://127.0.0.1:${fake.address().port}`;
const env = {
  ...process.env, PORT: String(PORT), APP_TOKEN: 'app-secret', ADMIN_TOKEN: 'admin-secret', DATA_DIR: DATA, ANTHROPIC_API_KEY: '',
  FISH_API_KEY: 'fish-company-key', FISH_BASE: FAKE, CF_TURN_KEY_ID: 'key1', CF_TURN_KEY_TOKEN: 'turn-secret', CF_TURN_BASE: FAKE,
};
const proc = spawn(process.execPath, ['index.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
proc.stdout.on('data', (d) => (log += d));
proc.stderr.on('data', (d) => (log += d));

const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push([name, true]);
    console.log('PASS', name);
  } catch (e) {
    results.push([name, false]);
    console.log('FAIL', name, '—', e.message);
  }
}

const connect = (id) =>
  new Promise((resolve, reject) => {
    const c = new Paho.Client(`ws://127.0.0.1:${PORT}/mqtt`, id);
    c.connect({ useSSL: false, timeout: 5, cleanSession: true, onSuccess: () => resolve(c), onFailure: (e) => reject(new Error(e.errorMessage)) });
  });

try {
  for (let i = 0; i < 50 && !log.includes('server on'); i++) await new Promise((r) => setTimeout(r, 100));

  await check('health', async () => {
    const r = await fetch(`${base}/health`);
    assert.equal(r.status, 200);
  });

  await check('relay passes messages between two phones on a tplus/ topic', async () => {
    const a = await connect('a-' + Date.now());
    const b = await connect('b-' + Date.now());
    const got = new Promise((resolve) => (b.onMessageArrived = (m) => resolve(m.payloadString)));
    await new Promise((resolve) => b.subscribe('tplus/v1/room1', { qos: 1, onSuccess: resolve }));
    a.send('tplus/v1/room1', 'sealed-bytes', 1, false);
    assert.equal(await Promise.race([got, new Promise((_, r) => setTimeout(() => r(new Error('no message')), 3000))]), 'sealed-bytes');
    a.disconnect();
    b.disconnect();
  });

  await check('relay refuses other topics and wildcards (it is not a general broker)', async () => {
    const b = await connect('c-' + Date.now());
    const granted = await new Promise((resolve) => b.subscribe('#', { qos: 1, onSuccess: (r) => resolve(r.grantedQos), onFailure: () => resolve('refused') }));
    assert.ok(granted === 'refused' || granted === 128 || (Array.isArray(granted) && granted[0] === 128), `granted ${JSON.stringify(granted)}`);
    b.disconnect();
  });

  await check('translate needs the app token', async () => {
    const r = await fetch(`${base}/translate`, { method: 'POST', body: '{}' });
    assert.equal(r.status, 401);
  });

  await check('translate says when no API key is configured (the app then uses the free engine)', async () => {
    const r = await fetch(`${base}/translate`, { method: 'POST', headers: { 'x-app-token': 'app-secret' }, body: JSON.stringify({ text: 'ciao', to: 'en' }) });
    assert.equal(r.status, 503);
  });

  await check('crash reports keep technical fields only', async () => {
    const r = await fetch(`${base}/crash`, {
      method: 'POST',
      headers: { 'x-app-token': 'app-secret' },
      body: JSON.stringify({ message: 'TypeError: x is undefined', stack: 'at RoomScreen', version: '1.2.0', platform: 'android', said: 'my bank PIN is 1234', name: 'Victor' }),
    });
    assert.equal(r.status, 204);
    const list = await (await fetch(`${base}/crash?key=admin-secret`)).json();
    assert.equal(list.length, 1);
    assert.equal(list[0].message, 'TypeError: x is undefined');
    assert.equal(JSON.stringify(list).includes('1234'), false, 'free text must not be stored');
    assert.equal(JSON.stringify(list).includes('Victor'), false, 'names must not be stored');
  });

  await check('crash reports are private to the admin key', async () => {
    assert.equal((await fetch(`${base}/crash?key=wrong`)).status, 401);
  });
  const app = { 'x-app-token': 'app-secret' };

  await check('TURN credentials come from Cloudflare with the key secret, only for the app', async () => {
    assert.equal((await fetch(`${base}/turn`, { method: 'POST' })).status, 401);
    const r = await fetch(`${base}/turn`, { method: 'POST', headers: app });
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.iceServers[1].username, 'u');
    const call = upstream.find((u) => u.url.includes('/v1/turn/keys/key1/credentials/generate-ice-servers'));
    assert.ok(call, 'called Cloudflare');
    assert.equal(call.auth, 'Bearer turn-secret');
    assert.ok(JSON.parse(call.body).ttl >= 3600, 'credentials last a whole call');
  });

  const recording = Buffer.alloc(20000, 1);
  await check('no voice is cloned without consent', async () => {
    const r = await fetch(`${base}/voice`, { method: 'POST', headers: { ...app, 'content-type': 'audio/mp4' }, body: recording });
    assert.equal(r.status, 400);
    assert.equal(upstream.filter((u) => u.url === '/model').length, 0, 'nothing sent to Fish Audio');
  });

  let voice = '';
  await check('a voice is cloned on the company account, with the consent recorded', async () => {
    const at = Date.now() - 1000;
    const r = await fetch(`${base}/voice?consentAt=${at}&consent=${encodeURIComponent('I agree to my voice being cloned')}`, { method: 'POST', headers: { ...app, 'content-type': 'audio/mp4' }, body: recording });
    assert.equal(r.status, 200);
    voice = (await r.json()).id;
    assert.equal(voice, 'voice123');
    const call = upstream.find((u) => u.url === '/model');
    assert.equal(call.auth, 'Bearer fish-company-key');
    assert.ok(call.body.includes(Buffer.from('private')), 'the model is private');
    const ledger = JSON.parse(fs.readFileSync(path.join(DATA, 'voices.json'), 'utf8'));
    assert.equal(ledger.voice123.consentAt, new Date(at).toISOString());
    assert.match(ledger.voice123.consent, /I agree/);
  });

  let clip = '';
  await check('a line is spoken in the cloned voice and held for the listener', async () => {
    const r = await fetch(`${base}/voice/speak`, { method: 'POST', headers: app, body: JSON.stringify({ voice, text: 'Ciao, come stai?' }) });
    assert.equal(r.status, 200);
    clip = (await r.json()).clip;
    assert.match(clip, /^[a-f0-9]{64}$/);
    const tts = upstream.find((u) => u.url === '/v1/tts');
    assert.equal(JSON.parse(tts.body).reference_id, 'voice123');
    const audio = await fetch(`${base}/voice/clip/${clip}`);
    assert.equal(audio.status, 200);
    assert.equal(audio.headers.get('content-type'), 'audio/mpeg');
    assert.equal(Buffer.from(await audio.arrayBuffer()).length, FAKE_MP3.length);
  });

  await check('clips are never written to disk', async () => {
    const files = fs.readdirSync(DATA);
    assert.ok(files.every((f) => f === 'voices.json' || f.startsWith('crashes-')), files.join(','));
  });

  await check('only voices made here can speak, and only for the app', async () => {
    assert.equal((await fetch(`${base}/voice/speak`, { method: 'POST', headers: app, body: JSON.stringify({ voice: 'someone-else', text: 'hi' }) })).status, 403);
    assert.equal((await fetch(`${base}/voice/speak`, { method: 'POST', body: JSON.stringify({ voice, text: 'hi' }) })).status, 401);
    assert.equal((await fetch(`${base}/voice/clip/${'0'.repeat(64)}`)).status, 404);
  });

  await check('deleting a voice removes the model and its consent record', async () => {
    const r = await fetch(`${base}/voice/${voice}`, { method: 'DELETE', headers: app });
    assert.equal(r.status, 204);
    assert.ok(upstream.some((u) => u.method === 'DELETE' && u.url === '/model/voice123'));
    const ledger = JSON.parse(fs.readFileSync(path.join(DATA, 'voices.json'), 'utf8'));
    assert.equal(ledger.voice123, undefined);
    assert.equal((await fetch(`${base}/voice/speak`, { method: 'POST', headers: app, body: JSON.stringify({ voice, text: 'hi' }) })).status, 403);
  });
} finally {
  fake.close();
  proc.kill();
  fs.rmSync(DATA, { recursive: true, force: true });
}
const failed = results.filter(([, ok]) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
