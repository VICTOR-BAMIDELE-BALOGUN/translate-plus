# Go live: the app's own server

What it turns on, all at once:
- **Calls through your own relay** instead of a free public one.
- **Video on every network**: Cloudflare relays video when a direct connection is not possible
  (about 15–20% of calls).
- **Cloned voices**: "Speak in my voice", on the company's Fish Audio account.
- **AI translation** (premium, optional) and crash reports.

Each step says who does it. Steps marked **you** need your accounts, payment details or signature.
Steps marked **Claude** can be done for you in Claude Code once you are signed in. Keys never need to
be pasted into the chat (step 5).

## Before the server: free TURN for video (you, 5 minutes)
Until the server is live, video on mobile data and strict networks can use Metered's free
"Open Relay" (20 GB of relayed video a month, roughly 50–100 hours; no card).
1. Sign up at metered.ca/tools/openrelay, create an app, and copy its **TURN credentials URL**:
   `https://<your-app>.metered.live/api/v1/turn/credentials?apiKey=<key>`
2. On github.com: Repository → Settings → Secrets and variables → Actions → **Variables** →
   New repository variable: `TURN_URL` = that URL.
3. Run "Build Android APK" and "Deploy web app" again (or push any change).
The key only hands out relay credentials, and video stays encrypted end to end through the relay.
Once the server's Cloudflare TURN works, the app uses it first; TURN_URL can then be deleted.
Name Metered in the privacy policy as a processor (it sees the IP addresses of relayed calls).

## 1. Accounts and keys (you)
| Account | What to get | Cost (check current prices) |
|---|---|---|
| fly.io | Account with a payment card | One small machine and a 1 GB volume: about $5–10 a month |
| Cloudflare | Dashboard → Realtime → TURN Server → Create: a **key id** and a **secret** (shown once) | Generous free monthly allowance, then per GB relayed |
| Fish Audio (company account) | fish.audio → API keys: one key; add a payment method | $15 per million characters spoken (model s2.1-pro): about $0.80 per hour of speech |
| Anthropic (optional) | console.anthropic.com → API key | Per use; only if AI translation is offered |

## 2. Fly CLI and sign-in (Claude installs, you sign in)
- Install (Windows): `iwr https://fly.io/install.ps1 -useb | iex`
- Sign in: type `! fly auth login` in Claude Code. A browser opens for you to log in.

## 3. Create the server (Claude, after you say yes: it starts billing)
In `server/`:
```
fly apps create <name>            # e.g. translate-plus-ggd; then put the same name in fly.toml (app = …)
fly volumes create tplus_data --size 1 --region fra
```
Region: `fra` (Frankfurt) suits Italy and is reasonable for Nigeria; `jnb` or `lhr` are alternatives.

## 4. Two random passwords (Claude)
APP_TOKEN (shared by the app and the server) and ADMIN_TOKEN (only for reading crash reports).
Claude generates them; keep ADMIN_TOKEN somewhere private.

## 5. Keys into the server (you, without pasting them in the chat)
1. Open `server/secrets.env` in Notepad (it is ignored by git) and fill in:
   ```
   APP_TOKEN=<from step 4>
   ADMIN_TOKEN=<from step 4>
   CF_TURN_KEY_ID=<Cloudflare key id>
   CF_TURN_KEY_TOKEN=<Cloudflare secret>
   FISH_API_KEY=<Fish Audio key>
   FISH_MODEL=s2.1-pro
   ANTHROPIC_API_KEY=<optional>
   ```
2. Load them into Fly by typing in Claude Code: `! cd server && cat secrets.env | fly secrets import`
   (Fly answers with the names only, never the values).
3. Delete `server/secrets.env`.

## 6. Deploy and check (Claude)
```
fly deploy
node smoke.mjs https://<name>.fly.dev <APP_TOKEN>
```
`smoke.mjs` is free and read-only. It checks that the server answers, the token is required and
accepted, the call relay accepts connections, Cloudflare gives video routes, and cloned voices are
switched on. Every line should say OK, or OFF only for something left out on purpose.

## 7. Point the app at the server (you, 1 minute, on github.com)
Repository → Settings → Secrets and variables → Actions → **Variables** → New repository variable:
- `SERVER_URL` = `https://<name>.fly.dev`
- `APP_TOKEN` = the same APP_TOKEN as step 4

Then Actions → run "Build Android APK" and "Deploy web app" again (or push any change). The new APK
and the call page now use your server. Nothing in the code needs editing.

**Everyone needs the new version.** An older APK still uses the public relay and cannot reach the
new one (and the other way round). Today there are no outside users, so this costs nothing.

## 8. Before inviting real users (you)
- Sign the data processing terms of Fly.io, Cloudflare, Fish Audio (and Anthropic if used).
- Fill in and sign the DPIA: `docs/dpia-cloned-voice.md`.
- Name the server host (Fly.io, region) in the privacy policy (`docs/legal-checklist.md`, item 6).
- Try one real call with video and "Speak in my voice" between two phones.

## Later
- `fly logs` shows errors (never the text of calls, which the server cannot read).
- Crash reports (last 7 days): open `https://<name>.fly.dev/crash?key=<ADMIN_TOKEN>`.
- To change a key: `fly secrets set NAME=value` (restarts the server in a few seconds).
