// Checks a deployed server from the outside, after `fly deploy`:
//   node smoke.mjs https://<your-app>.fly.dev <APP_TOKEN>
// Read-only and free: it creates no voice, translates nothing, and speaks nothing.
const [base0, token] = process.argv.slice(2);
if (!base0 || !token) {
  console.log('usage: node smoke.mjs https://<your-app>.fly.dev <APP_TOKEN>');
  process.exit(2);
}
const base = base0.replace(/\/+$/, '');
let failed = 0;
const line = (ok, name, detail = '') => {
  if (ok === false) failed++;
  console.log(`${ok === true ? 'OK  ' : ok === false ? 'FAIL' : 'OFF '} ${name}${detail ? ' — ' + detail : ''}`);
};
const post = (p, body, withToken = true) =>
  fetch(base + p, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(withToken ? { 'x-app-token': token } : {}) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });

// 1. up, and which features are switched on
let health = {};
try {
  const r = await fetch(base + '/health', { signal: AbortSignal.timeout(10000) });
  health = await r.json();
  line(r.ok && health.ok === true, 'server answers', base);
} catch (e) {
  line(false, 'server answers', e.message);
  process.exit(1);
}
line(health.token === true, 'APP_TOKEN is set on the server', health.token ? '' : 'fly secrets set APP_TOKEN=…');

// 2. the token: refused without it, accepted with it
{
  const r = await post('/turn', {}, false);
  line(r.status === 401 || (r.status === 503 && !health.token), 'requests without the token are refused', `status ${r.status}`);
  const mine = await post('/voice/speak', {});
  line(mine.status !== 401, 'the token you gave is accepted', mine.status === 401 ? 'it does not match the server: check APP_TOKEN' : '');
}

// 3. the call relay (MQTT over WebSocket): a CONNECT must get a CONNACK
{
  const ws = base.replace(/^http/, 'ws') + '/mqtt';
  const id = 'smoke-' + Math.random().toString(36).slice(2, 10);
  const enc = new TextEncoder();
  const str = (s) => [s.length >> 8, s.length & 255, ...enc.encode(s)];
  const variable = [...str('MQTT'), 4, 2, 0, 30];
  const payload = str(id);
  const packet = new Uint8Array([0x10, variable.length + payload.length, ...variable, ...payload]);
  const ok = await new Promise((resolve) => {
    const sock = new WebSocket(ws, ['mqtt']);
    sock.binaryType = 'arraybuffer';
    const timer = setTimeout(() => (sock.close(), resolve('no answer in 10 s')), 10000);
    sock.onopen = () => sock.send(packet);
    // the reply can come in pieces: CONNACK is 4 bytes
    let got = [];
    sock.onmessage = (m) => {
      got = got.concat([...new Uint8Array(m.data)]);
      if (got.length < 4) return;
      clearTimeout(timer);
      sock.close();
      resolve(got[0] === 0x20 && got[3] === 0 ? true : `unexpected reply ${got.join(',')}`);
    };
    sock.onerror = () => (clearTimeout(timer), resolve('could not connect'));
  });
  line(ok === true, 'call relay accepts connections', ok === true ? ws : ok);
}

// 4. video route (Cloudflare TURN)
if (!health.turn) line(null, 'video relay (Cloudflare TURN)', 'not configured: video uses free STUN only');
else {
  const r = await post('/turn', {});
  const body = await r.json().catch(() => ({}));
  const urls = (body.iceServers || []).flatMap((s) => [].concat(s.urls || []));
  line(r.ok && urls.some((u) => /^turns?:/.test(u)), 'video relay (Cloudflare TURN)', r.ok ? `${urls.length} routes` : `status ${r.status}: check CF_TURN_KEY_ID / CF_TURN_KEY_TOKEN`);
}

// 5. cloned voices (Fish Audio): an unknown voice must be refused by our consent check, not by a missing key
if (!health.voices) line(null, 'cloned voices (Fish Audio)', 'not configured: Speak in my voice stays hidden');
else {
  const r = await post('/voice/speak', { voice: 'smoke-test-no-such-voice', text: 'test', speed: 1 });
  line(r.status === 403 || r.status === 404, 'cloned voices (Fish Audio)', `unknown voice refused (status ${r.status}); a real voice is checked from the app`);
}

// 6. premium translation
line(health.translate ? true : null, 'AI translation (Anthropic)', health.translate ? 'key set (not called, to keep this free)' : 'not configured: the free engine is used');

console.log(failed ? `\n${failed} problem(s) to fix.` : '\nAll set. Put the address and token in GitHub (docs/go-live.md, step 6).');
process.exitCode = failed ? 1 : 0;
