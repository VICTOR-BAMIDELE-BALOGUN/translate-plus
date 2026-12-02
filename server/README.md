# Translate+ server

One small Node process with three jobs:

| Path | What it does | What it keeps |
|---|---|---|
| `/mqtt` (WebSocket) | The call relay. Phones in the same room exchange end-to-end encrypted messages through it. | Nothing. Messages are passed on and forgotten; it cannot read them. |
| `POST /translate` | Premium translation with Claude Haiku, using the last few lines of the call as context. | Nothing. Text is translated in memory and never stored or logged. |
| `POST /crash` | Crash reports, only from users who turned them on. | Error message, stack, app version, platform. No conversation text. Deleted after 30 days. |
| `GET /crash?key=…` | Read the last week's crash reports. | — |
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
| `DATA_DIR` | no | Where crash reports are kept. Default `./data`. |

## Run and test locally

```
npm install
npm test          # starts the server on a spare port and checks every job
npm start
```

## Deploy on Fly.io (about $5–10 a month for one small machine)

1. Install the Fly CLI and sign in: `fly auth login`
2. In this folder: `fly launch --no-deploy` (keep `fly.toml`; choose your app name and region)
3. Storage for crash reports: `fly volumes create tplus_data --size 1`
4. Secrets:
   ```
   fly secrets set APP_TOKEN=<random> ADMIN_TOKEN=<random> ANTHROPIC_API_KEY=<your key>
   ```
5. `fly deploy`
6. Put the address in the app's `src/config.ts`:
   `SERVER_URL = 'https://<your-app>.fly.dev'` and `APP_TOKEN = '<the same random string>'`,
   then build and publish the app. The relay address becomes `wss://<your-app>.fly.dev/mqtt`.

Any host that runs a Docker container and allows WebSockets works the same way (Railway, Render,
a small VPS with Caddy in front for HTTPS).

## Privacy (GDPR)

- The relay only ever sees encrypted bytes and a random room topic; it stores nothing.
- Translation text is processed in memory to produce the translation and discarded; it is not
  logged (errors are logged without the text). Anthropic processes it as a processor under its
  data processing agreement: sign Anthropic's DPA before going live, and list Anthropic in the
  privacy policy (see `docs/privacy-policy.md`).
- Crash reports are opt-in in the app, carry no conversation text or names, and are deleted after
  30 days.
- Server logs hold no message text. Keep the host's request logs short (Fly keeps them briefly by
  default).
