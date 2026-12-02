// Where the app's own server lives (see server/README.md). Empty until it is deployed: the app
// then uses the free public relay and the free translation engine, and premium translation and
// crash reports are unavailable.
//
// After `fly deploy`, set SERVER_URL to e.g. 'https://translate-plus.fly.dev' and APP_TOKEN to
// the same value as the server's APP_TOKEN secret, then rebuild and publish the app.
export const SERVER_URL: string = '';
export const APP_TOKEN: string = '';

/** The free public relay the app used before it had its own server. */
export const PUBLIC_RELAY = 'wss://broker.emqx.io:8084/mqtt';

/** The relay calls go through: the app's own server when there is one. */
export const RELAY_URL = SERVER_URL ? SERVER_URL.replace(/^http/, 'ws').replace(/\/$/, '') + '/mqtt' : PUBLIC_RELAY;
