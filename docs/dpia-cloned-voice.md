# DPIA draft: cloned voice in calls (GDPR Art. 35, NDPA s. 28)

Draft prepared from the app as built (December 2026). **Global Gain Digital must review it, fill in the
open points and sign it before cloned voices go live.** Keep the signed copy with the records of
processing (legal-checklist.md, item 3). Review it again when the provider, the model or the feature changes.

## 1. What the processing is
| | |
|---|---|
| Controller | Global Gain Digital |
| Feature | "Speak in my voice": in a translated call, the other person hears my translated words spoken in a copy of my own voice |
| Who | Users who switch it on (off by default), and the people they call (who hear the voice) |
| Data | A voice recording of at least 10 seconds; the voice model made from it at Fish Audio; the text of each translated line while it is being spoken; the spoken clip; a consent record (time and wording, no name, no phone number) |
| Where | Phone → Translate+ server (Fly.io, region to fill in) → Fish Audio (processor). Clips go back through the server to the listener's phone |
| Kept | Recording: not kept by the server (forwarded to Fish Audio). Voice model and consent record: until the user deletes the voice. Clip: in the server's memory for at most 60 seconds, never on disk. Line text: not kept |
| Not done | No voice prints for identification, no profiling, no training of other models on the user's voice (to confirm in the Fish Audio agreement), no recordings of calls |

## 2. Why a DPIA
- New technology applied to voice, which can identify a person and can be misused to impersonate them.
- Under the NDPA, treated as sensitive processing; under GDPR, the voice model is not used to identify
  people (so arguably not Art. 9 biometric data), but we treat it with the same care and ask explicit consent.
- Listeners may not know they hear a synthetic voice unless told.

## 3. Necessity and proportionality
- **Lawful basis**: explicit consent (GDPR Art. 6(1)(a) and 9(2)(a); NDPA s. 25 and s. 30). The user
  turns on "I agree" with the exact wording shown, then records. The server stores the time and the
  English wording (COMPANY_VOICE_CONSENT in src/services/fish.ts) with the voice.
- **Minimum data**: one short recording; no account, name or contact details are sent with it.
- **Optional**: calls work fully without it (the usual voice reads translations).
- **Withdrawal**: deleting the voice in Settings deletes the model at Fish Audio and the consent record.
  Turning off "Speak in my voice" stops its use straight away.
- **Transparency**: the privacy policy section on cloned voices; the listener sees "In their own voice
  (cloned)" on every line and can turn cloned voices off (Settings, or "Turn off" on the call page).

## 4. Risks and measures
| Risk | Likelihood / severity before | Measures in the app | After |
|---|---|---|---|
| Someone clones another person's voice | Possible / high | Consent wording says "This is my own voice"; voice is private on the company account and usable only through the app's server; only voices in the server's consent ledger can speak; rate limits (5 voices/min, 60 lines/min per IP) | Low / high. Open point: a short read-aloud phrase check, or limits per device |
| Listener is deceived into thinking it is a real recording | Possible / medium | Every cloned line is labelled as cloned; the listener can turn it off | Low |
| Voice used to say things the owner did not say | Unlikely / high | The server speaks only text sent by the app with a valid app token; clips live 60 s and are fetched by an unguessable 64-character id that travels only inside the end-to-end encrypted call | Low. Open point: per-user authentication once accounts exist |
| Leak of recordings or models at the provider | Unlikely / high | Private models; provider DPA; deletion when the user deletes the voice | Depends on Fish Audio's terms (open point) |
| Transfer outside the EU / Nigeria | Likely / medium | Standard contractual clauses in the provider DPA; to check where Fish Audio processes data | Open point |
| Retention longer than needed | Possible / low | Clips in memory only, 60 s; no logs of line text; consent record deleted with the voice | Low |
| Children use it | Unlikely / medium | The privacy policy says the app is not intended for children; set the Play target audience to 18+ (open point) | Low |

## 5. Open points before launch
1. Sign Fish Audio's data processing agreement; confirm in it: no training on user voices, deletion on
   request, location of processing and the transfer mechanism.
2. Confirm the Fly.io region and sign its DPA.
3. Decide whether an extra check is needed that the recording is the user's own voice (for example,
   reading a phrase shown on screen).
4. Name a contact for voice misuse reports in the privacy policy and set how fast they are handled.
5. Decide whether the NDPC registration (legal-checklist.md, item 2) applies.

## 6. Conclusion (to be completed)
Residual risk: ______ . Proceed: yes / no / with conditions: ______ .
Signed for Global Gain Digital: ______ Date: ______
