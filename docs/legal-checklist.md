# Privacy and legal checklist (GDPR, Italy, NDPA / NDPR Nigeria)

Controller: **Global Gain Digital** (Italy and Nigeria) · contact: hello@globalgaindigital.com

Published with the web app (source in `public/`):
- Privacy policy: https://victor-bamidele-balogun.github.io/translate-plus/privacy.html
- Terms of use: https://victor-bamidele-balogun.github.io/translate-plus/terms.html

## What the app already does
| Requirement | GDPR | NDPA 2023 | In the app |
|---|---|---|---|
| Information at collection | Art. 13 | s. 27 | One-time "Your privacy" notice on first open; notice and policy link on the guest join page; policy and terms in Settings > Data |
| Lawful basis | Art. 6 | s. 25 | Contract for the service itself; consent for crash reports and voice cloning; legitimate interest only for short-lived abuse protection |
| Consent: freely given, specific, withdrawable | Art. 7 | s. 26 | Crash reports off by default; voice cloning needs an explicit "I agree" switch before recording; both can be turned off any time |
| Data minimisation, storage limitation | Art. 5 | s. 24 | No accounts or analytics; data on the phone; server keeps no messages or translation text; crash reports 30 days, scrubbed |
| Access and portability | Art. 15, 20 | s. 34, 38 | Settings > Data > Export my data (all app data as JSON) |
| Erasure | Art. 17 | s. 34 | Reset app deletes everything; deleting a cloned voice deletes it at Fish Audio and its consent record on the server |
| Privacy by design and default | Art. 25 | s. 24 | Private mode (everything on the phone); end-to-end encrypted calls; optional features off by default |
| Security | Art. 32 | s. 39 | TLS everywhere, end-to-end encryption, no message storage |
| Children | Art. 8 (Italy: 14) | s. 31 (under 18) | Stated in the policy; the app is not aimed at children |

## Still to do before charging money
1. **Sign data processing agreements**: Anthropic (Console, before AI translation goes live); the server host
   (Fly.io or other); Google Cloud if moving to the official APIs.
2. **Nigeria — NDPC registration and audits.** Under the NDPA and the NDPC's General Application and
   Implementation Directive (GAID), a "data controller of major importance" must register with the NDPC,
   designate a data protection officer, and file annual compliance audit returns through a licensed
   Data Protection Compliance Organisation (DPCO). Whether Global Gain Digital qualifies depends on the
   number of Nigerian data subjects processed; check the current thresholds with the NDPC or a DPCO as
   Nigerian users grow.
3. **Records of processing** (GDPR Art. 30): keep a short internal document listing the processing
   in the policy's table, the processors, and retention. (Small organisations are often exempt, but
   it is cheap to keep and helps with NDPC audits.)
4. **DPIA for voice cloning** (GDPR Art. 35 / NDPA s. 28): a draft is in `docs/dpia-cloned-voice.md`;
   fill in its open points and sign it before cloned voices go live. Sign the Fish Audio and Cloudflare
   data processing terms at the same time.
5. **Breach procedure**: who decides, how the Garante (72 h) and the NDPC (72 h) are notified, how users
   are told.
6. **Name the server host** in the policy (section 5) once the server runs, and add the address of
   Global Gain Digital if you register one.
7. **Before future features**: accounts, analytics, ads or recordings each need the policy, the Play
   Data safety form and this checklist updated first. (Video calls and cloned voices: done, December 2026.)

## Google Play Console > App content
- Privacy policy URL: the privacy.html address above.
- Data safety:

| Question | Answer |
|---|---|
| Does the app collect or share user data? | Yes |
| Encrypted in transit? | Yes (HTTPS / WSS; call messages also end-to-end encrypted) |
| Can users request deletion? | Yes: Reset app deletes everything on the phone; email for anything else |
| Audio: voice or sound recordings | Collected: processed ephemerally for speech recognition; (optional) a voice recording to make a cloned voice, kept as a voice model until the user deletes it; spoken clips in the cloned voice, kept in memory for 60 seconds; App functionality |
| Photos and videos: videos | Not collected: video calls go directly between the two devices, end-to-end encrypted (a TURN relay, when needed, cannot read them), never recorded. Check the current Play wording for end-to-end encrypted data; if in doubt, declare "Collected, ephemeral, App functionality" |
| Messages: other in-app messages | Collected, processed ephemerally to translate and deliver; end-to-end encrypted; App functionality |
| App info and performance: crash logs | Optional (opt-in); diagnostics; deleted after 30 days |
| Personal info, location, contacts, financial info, device IDs | Not collected |
| Advertising / analytics | None |

- Permissions: microphone, camera (photo translation and video calls) / photos, display over other apps,
  screen capture, notifications; each asked for when its feature is first used. The camera never turns on
  for video until the person accepts the request.
- Target audience: 18+ is the simplest for Nigeria (NDPA treats under-18s as children); otherwise 16+.
