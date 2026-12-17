// Where the app's own server lives (see server/README.md). Empty until it is deployed: the app
// then uses the free public relay and the free translation engine, and premium translation and
// crash reports are unavailable.
//
// Set at build time (docs/go-live.md): GitHub's build reads the repository variables SERVER_URL and
// APP_TOKEN (Settings > Secrets and variables > Actions > Variables) into these. APP_TOKEN must match
// the server's APP_TOKEN secret. For a local build: EXPO_PUBLIC_SERVER_URL=… EXPO_PUBLIC_APP_TOKEN=….
// (Written out in full so the bundler can put the values in; the token ends up inside the app anyway.)
export const SERVER_URL: string = (process.env.EXPO_PUBLIC_SERVER_URL || '').trim();
export const APP_TOKEN: string = (process.env.EXPO_PUBLIC_APP_TOKEN || '').trim();

/** The free public relay the app used before it had its own server. */
export const PUBLIC_RELAY = 'wss://broker.emqx.io:8084/mqtt';

/** The relay calls go through: the app's own server when there is one. */
export const RELAY_URL = SERVER_URL ? SERVER_URL.replace(/^http/, 'ws').replace(/\/$/, '') + '/mqtt' : PUBLIC_RELAY;

/**
 * A free TURN relay for video until the app's own server (and its Cloudflare TURN) is live: the
 * credentials URL of a free Metered "Open Relay" account, set at build time like SERVER_URL
 * (repository variable TURN_URL), e.g. https://<app>.metered.live/api/v1/turn/credentials?apiKey=…
 * Its key is meant for the browser and only hands out relay credentials. Empty: STUN only.
 */
export const TURN_URL: string = (process.env.EXPO_PUBLIC_TURN_URL || '').trim();

/**
 * How video calls find a direct route between two phones. STUN is free and works on most networks;
 * on the rest (mobile carriers and some offices) a TURN relay is needed: the server's Cloudflare
 * TURN, or until then TURN_URL above (turn.ts).
 */
export const ICE_SERVERS: { urls: string | string[]; username?: string; credential?: string }[] = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
];
