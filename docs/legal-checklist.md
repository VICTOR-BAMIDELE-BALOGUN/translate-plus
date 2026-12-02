# Legal and GDPR checklist before charging money

The privacy policy and terms are published with the web app:
`https://victor-bamidele-balogun.github.io/translate-plus/privacy.html` and `…/terms.html`
(source: `public/privacy.html`, `public/terms.html`). The app links to both from Settings > Data.

## Fill in before publishing (yellow boxes in both pages)
- Controller: your full legal name or company name, and postal address.
- Contact email for data requests.
- The data protection authority for your country.
- Hosting provider of the server (e.g. Fly.io), once chosen.
- Governing law (country) in the terms.

## Contracts to sign
- **Anthropic data processing agreement (DPA)** before premium translation goes live
  (Console > settings / legal). It covers processing on your behalf and transfers outside the EU.
- **Hosting provider DPA** (Fly.io and most hosts offer one to accept online).
- Google Cloud terms + DPA if you move to the official Google Translation / Text-to-Speech APIs.

## Google Play Console > App content
- **Privacy policy URL**: the privacy.html address above.
- **Data safety** answers (matching what the app does today):

| Question | Answer |
|---|---|
| Does the app collect or share user data? | Yes |
| Is all data encrypted in transit? | Yes (HTTPS / WSS; call messages also end-to-end encrypted) |
| Can users request deletion? | Yes: Reset app deletes everything on the phone; contact email for anything else |
| Audio: Voice or sound recordings | Collected (processed ephemerally for speech recognition, not stored); purpose: App functionality; not shared for other purposes; optional (typing works too) |
| Messages: Other in-app messages | Collected (processed ephemerally to translate and to deliver, end-to-end encrypted, not stored by the app's servers); purpose: App functionality |
| App info and performance: Crash logs | Collected only if the user opts in; purpose: App functionality / diagnostics; deleted after 30 days |
| Personal info (name, email, phone…) | Not collected (the display name stays on the phone and travels only inside encrypted call messages) |
| Location, contacts, photos, financial info, device IDs | Not collected (photos are translated on demand and not kept) |
| Advertising / analytics | None |

"Processed ephemerally" means handled in memory only to provide the feature and not kept, which
Play allows you to declare.

- **Permissions**: microphone (speech), camera / photos (photo translation), display over other apps
  and screen capture (floating live translator), notifications (foreground service). Each is asked
  for only when the feature is first used.
- **Target audience**: 16+ (or 13+ with parental consent where allowed); not designed for children.

## Ongoing
- Keep server logs free of message text (the server already logs errors without content).
- If you add accounts, analytics or ads later, update the policy and the Data safety form first.
- Answer data requests within one month.
