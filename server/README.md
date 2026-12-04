# Translate+ server

One small Node process with these jobs:

| Path | What it does | What it keeps |
|---|---|---|
| `/mqtt` (WebSocket) | The call relay. Phones in the same room exchange end-to-end encrypted messages through it. | Nothing. Messages are passed on and forgotten; it cannot read them. |
| `POST /translate` | Premium translation with Claude Haiku, using the last few lines of the call as context. | Nothing. Text is translated in memory and never stored or logged. |
| `POST /crash` | Crash reports, only from users who turned them on. | Error message, stack, app version, platform. No conversation text. Deleted after 30 days. |
| `GET /crash?key=…` | Read the last week's crash reports. | — |
| `POST /turn` | Short-lived Cloudflare TURN credentials for video calls on networks that block peer to peer. | Nothing. |
| `POST /voice` | Make a cloned voice on the company's Fish Audio account from a recording, with the user's consent. | The voice id, and when and to what the user consented, until the voice is deleted. The recording is not kept. |
| `DELETE /voice/:id` | Delete a cloned voice and its consent record. | — |
| `POST /voice/speak` | Speak a translated call line in the speaker's cloned voice. | The clip, in memory, for at most one minute. |
| `GET /voice/clip/:id` | The listener's phone fetches that clip. | — |
| `GET /health` | For the hosting platform. | — |

It runs on the standard HTTPS port behind the host's TLS, so it also works on office, school and
hotel networks that block the public relay's port 8084.

## Settings (environment variables)

| Name | Needed | Meaning |
|---|---|---|
| `ANTHROPIC_API_KEY` | for premium translation | From console.anthropic.com. Without it `/translate` answers 503 and the app uses the free engine. |
| `APP_TOKEN` | yes | Any long random string. The same value goes in the app's `src/config.ts`. Requests without it are refused. |
| `ADMIN_TOKEN` | yes | Another long random string, for reading crash reports. Keep it private. |
| `PORT` | no | Default 8080. |
| `DATA_DIR` | no | Where crash reports and the voice consent record are kept. Default `./data`. |
| `CF_TURN_KEY_ID`, `CF_TURN_KEY_TOKEN` | for video on strict networks | A Cloudflare TURN key (see below). Without them `/turn` answers 503 and video uses free STUN only. |
| `FISH_API_KEY` | for cloned voices | The company's Fish Audio API key (fish.audio → API keys). Without it the voice endpoints answer 503. |
| `FISH_MODEL` | no | Fish Audio model. Default `s2.1-pro` (paid, $15 per million characters in December 2026), as the app. |

## Run and test locally

```
npm install
npm test          # starts the server on a spare port and checks every job
npm start
```

## Deploy on Fly.io (about $5–10 a month for one small machine)

1. Install the Fly CLI and sign in: `fly auth login`
2. In this folder: `fly launch --no-deploy` (keep `fly.toml`; choose your app name and region)
3. Storage for crash reports and the voice consent record: `fly volumes create tplus_data --size 1`
   (the container hands it to its unprivileged user at start: `entrypoint.sh`)
4. Secrets:
   ```
   fly secrets set APP_TOKEN=<random> ADMIN_TOKEN=<random> ANTHROPIC_API_KEY=<your key>
   fly secrets set CF_TURN_KEY_ID=<key id> CF_TURN_KEY_TOKEN=<key secret> FISH_API_KEY=<company key>
   ```
5. `fly deploy`
6. Check it from outside (free, read-only): `node smoke.mjs https://<your-app>.fly.dev <APP_TOKEN>`
7. Point the app at it: on GitHub, repository variables `SERVER_URL` and `APP_TOKEN`
   (Settings → Secrets and variables → Actions → Variables), then rebuild the APK and the web app.
   The relay address becomes `wss://<your-app>.fly.dev/mqtt`. Step by step: `docs/go-live.md`.

### Cloudflare TURN key (once)

1. Cloudflare dashboard → Realtime → TURN Server → Create (or with an API token that has
   "Realtime Admin": `POST https://api.cloudflare.com/client/v4/accounts/<account id>/calls/turn_keys`).
2. It shows a **key id** (`uid`) and a **secret**. The secret is shown only once: put them in
   `CF_TURN_KEY_ID` and `CF_TURN_KEY_TOKEN`.
3. The server asks Cloudflare for credentials valid 4 hours each time a video call starts; the key
   secret never leaves the server.

### Fish Audio (company account, once)

1. Make the company account at fish.audio, add a payment method, create an API key → `FISH_API_KEY`.
2. Sign Fish Audio's data processing terms before going live: it processes users' voice recordings
   for Global Gain Digital. Voices are created as **private** models.

Any host that runs a Docker container and allows WebSockets works the same way (Railway, Render,
a small VPS with Caddy in front for HTTPS).

## Privacy (GDPR)

- The relay only ever sees encrypted bytes and a random room topic; it stores nothing.
- Translation text is processed in memory to produce the translation and discarded; it is not
  logged (errors are logged without the text). Anthropic processes it as a processor under its
  data processing agreement: sign Anthropic's DPA before going live, and list Anthropic in the
  privacy policy (see `docs/privacy-policy.md`).
- Cloned voices: made only after the user consents in the app; the server records when and the
  exact words agreed to (`voices.json` in `DATA_DIR`), and deletes the record with the voice. Only
  voices with a consent record can speak. Spoken clips stay in memory for a minute at most.
- TURN relays encrypted video it cannot decrypt; the key secret stays on the server.
- Crash reports are opt-in in the app, carry no conversation text or names, and are deleted after
  30 days.
- Server logs hold no message text. Keep the host's request logs short (Fly keeps them briefly by
  default).
