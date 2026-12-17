// Routes for video calls. With the app's server configured it hands out short-lived Cloudflare
// TURN credentials, so calls also connect on networks that block peer to peer (the media stays
// encrypted end to end; TURN only passes it on). Until the server is live, a free Metered relay
// (config.ts TURN_URL) does the same. Without either, or if they do not answer, the free STUN
// servers in config.ts are used.
import { APP_TOKEN, ICE_SERVERS, SERVER_URL, TURN_URL } from '../config';

export type Ice = { urls: string | string[]; username?: string; credential?: string };
let cached: { servers: Ice[]; until: number } | null = null;

/** Only well-formed entries, so a changed or broken answer can never break the call. */
export function cleanIce(list: unknown): Ice[] {
  if (!Array.isArray(list)) return [];
  return list.filter(
    (s: any) =>
      s &&
      (typeof s.urls === 'string' || (Array.isArray(s.urls) && s.urls.every((u: unknown) => typeof u === 'string'))) &&
      (s.username === undefined || typeof s.username === 'string') &&
      (s.credential === undefined || typeof s.credential === 'string')
  );
}

async function fetchJson(url: string, init: RequestInit): Promise<any | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4000);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function iceServers(): Promise<Ice[]> {
  // credentials must outlast the call that is starting: renew when less than 30 minutes are left
  if (cached && cached.until > Date.now() + 30 * 60000) return cached.servers;
  if (SERVER_URL) {
    const body = await fetchJson(SERVER_URL.replace(/\/+$/, '') + '/turn', { method: 'POST', headers: { 'x-app-token': APP_TOKEN } });
    const servers = cleanIce(body?.iceServers);
    if (servers.length) {
      cached = { servers, until: Date.now() + (Number(body.ttl) || 3600) * 1000 };
      return servers;
    }
  }
  if (TURN_URL) {
    // Metered answers with the list itself; its STUN entries come with it
    const servers = cleanIce(await fetchJson(TURN_URL, { method: 'GET' }));
    if (servers.length) {
      // Metered's credentials last longer; asking again every 2 hours is plenty
      cached = { servers: [...ICE_SERVERS, ...servers], until: Date.now() + 2 * 3600 * 1000 };
      return cached.servers;
    }
  }
  return ICE_SERVERS;
}
