// Starts the server on a spare port and checks every job it does:
//   node test.mjs
// Uses the app's own MQTT client (paho-mqtt) from the project root, like a phone would.
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(path.resolve('..', 'package.json'));
const Paho = require('paho-mqtt');

const PORT = 18000 + Math.floor(Math.random() * 1000);
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'tplus-'));
const base = `http://127.0.0.1:${PORT}`;
const env = { ...process.env, PORT: String(PORT), APP_TOKEN: 'app-secret', ADMIN_TOKEN: 'admin-secret', DATA_DIR: DATA, ANTHROPIC_API_KEY: '' };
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
} finally {
  proc.kill();
  fs.rmSync(DATA, { recursive: true, force: true });
}
const failed = results.filter(([, ok]) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
