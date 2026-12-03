// Routes for video calls. With the app's server configured it hands out short-lived Cloudflare
// TURN credentials, so calls also connect on networks that block peer to peer (the media stays
// encrypted end to end; TURN only passes it on). Without it, or if it does not answer, the free
// STUN servers in config.ts are used.
import { APP_TOKEN, ICE_SERVERS, SERVER_URL } from '../config';

type Ice = { urls: string | string[]; username?: string; credential?: string };
let cached: { servers: Ice[]; until: number } | null = null;

export async function iceServers(): Promise<Ice[]> {
  if (!SERVER_URL) return ICE_SERVERS;
  // credentials must outlast the call that is starting: renew when less than 30 minutes are left
  if (cached && cached.until > Date.now() + 30 * 60000) return cached.servers;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4000);
  try {
    const res = await fetch(SERVER_URL.replace(/\/+$/, '') + '/turn', { method: 'POST', signal: ctrl.signal, headers: { 'x-app-token': APP_TOKEN } });
    if (!res.ok) return ICE_SERVERS;
    const body = await res.json();
    if (!Array.isArray(body?.iceServers) || !body.iceServers.length) return ICE_SERVERS;
    cached = { servers: body.iceServers, until: Date.now() + (Number(body.ttl) || 3600) * 1000 };
    return cached.servers;
  } catch {
    return ICE_SERVERS;
  } finally {
    clearTimeout(timer);
  }
}
