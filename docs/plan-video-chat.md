# Plan: translated video chat (subtitles, translated audio, cloned voice)

Goal: two people see and hear each other on video, each in their own language, with a choice of
**translated subtitles**, **translated audio**, or both, and the option of hearing the translation
in **the speaker's own (cloned) voice**. Works app-to-app and app-to-browser (call link), like today's calls.

## How it fits what exists

Today a call is **text over an encrypted relay**: each phone recognises its own user's speech, sends
the words (end-to-end encrypted) through the MQTT relay, and the other side translates, shows and
speaks them. Video adds a **media connection** next to that; translation keeps working the same way.

```
 Phone A                                                        Phone B / browser
 camera + mic ──── WebRTC (peer to peer, DTLS-SRTP encrypted) ──── video + original voice
 mic ─▶ speech recognition ─▶ words ─▶ encrypted relay (today's) ─▶ translate ─▶ subtitles
                                                                          └─▶ translated voice
 (cloned voice: A translates + synthesises in A's voice, sends the clip) ─▶ play, original ducked
```

- **WebRTC** for video and audio: peer to peer, encrypted, free when phones can reach each other.
- **Signalling** (offer/answer/ICE) goes over the existing encrypted room channel: no new server for it.
- **STUN** to find the route; **TURN** relay for the ~15–20% of networks where peer to peer fails
  (mobile carriers, offices). TURN carries encrypted media it cannot read.
- **Subtitles and translated voice** reuse the call pipeline already built: lookahead, "They hear /
  Means", corrections, the arrival tone, summaries, AI translation with context.

## The hard parts (do these first)

1. **One microphone, two users of it.** WebRTC sends the microphone to the other person while speech
   recognition also needs it; on Android two captures at once often leaves one with silence. Options,
   in order of preference:
   - feed the recogniser from WebRTC's own audio (the app already feeds the recogniser itself in
     "Never pause" mode, through the patched speech module; extend that to take WebRTC's frames);
   - on-device recognition from an audio stream (Android 13+ `EXTRA_AUDIO_SOURCE`);
   - recognition on the server from the audio (cost, and audio leaves the phone: privacy impact).
2. **Echo and ducking.** When the translated voice plays, the other side's original voice must drop
   to ~20% and the translated voice must not leak back into the microphone. WebRTC's echo
   cancellation handles audio it plays itself, so the translated voice should be played *through*
   WebRTC's audio path (a local audio track), not a separate player.
3. **Latency of the cloned voice.** Speech end → translation → synthesis → playback is about
   1.5–3 s. Subtitles appear first (≈0.5–1 s, already translated ahead), the voice follows.

## Phase 0 result (3 December 2026)

Tested on a Redmi Note 13 Pro (Android 15) with the developer screen (hold the version line in
Settings > Data): a real WebRTC call, looped back to the phone, capturing camera and microphone,
while speech recognition ran at the same time.

| Run | Result |
|---|---|
| WebRTC video and audio | Works: camera and microphone captured, sent and received |
| WebRTC + the phone's default recogniser (Google's on-device speech service), video started first | **Both work at once**: WebRTC sent the microphone (level up to 0.22) while recognition kept transcribing |
| Google app recogniser | Not installed on this phone (calls already fall back to the default) |
| Speech started first; other brands (Samsung, low-end phones) | Not tested yet |

So the microphone can be shared without the workarounds in "The hard parts" (1) on this phone. Still
to check during phase 1: the start order, two or three other phones, and accuracy with WebRTC's own
noise suppression active.

## Phase 1 status (3 December 2026): built and tested

- **Video** button in the call bar (app) and the call page header (browser). The other person must
  **accept** before any camera turns on; declining, or refusing camera permission, tells the asker.
- Set-up (offer/answer/ICE) goes over the call's encrypted relay, queued like messages while offline;
  media is peer to peer (DTLS-SRTP). STUN only for now: `ICE_SERVERS` in `src/config.ts` takes a TURN
  server once one is chosen.
- Their picture large, yours mirrored in the corner; camera on/off, switch camera, end video (the
  translated call carries on); Mute also mutes video; ICE restart when the network changes.
- **Translated subtitles over the video** already (live while they speak, then the final line), and
  their original voice turned down to 35% so the translated voice is clear: an early part of phases 2–3.
- Tests: 8 unit tests (`videocore.ts` with fake WebRTC); browser ↔ browser over the real relay
  (14/14 checks); phone (Redmi, Android 15) ↔ PC browser: request, accept, both videos, Italian line
  shown as an English subtitle over the video, end video on both sides, camera released.
- Still to do (TURN and audio-only fallback: done in phases 4 and 5): landscape,
  testing on two real phones on different networks.

## Phase 4 status (3 December 2026): cloned voice (option B) and Cloudflare TURN

Decisions: cloned voices on **Global Gain Digital's Fish Audio account** through the server
(option B); **Cloudflare** TURN.

- Server: `POST /turn` (Cloudflare credentials, 4 h, key secret stays on the server);
  `POST /voice` (create, only with consent: when, and the exact words, recorded in `voices.json`);
  `DELETE /voice/:id` (deletes the voice and the consent record); `POST /voice/speak` (only voices
  with a consent record; the clip is held in memory ≤ 60 s); `GET /voice/clip/:id`.
- App: with `SERVER_URL` set, no Fish Audio key for users; consent wording names Global Gain
  Digital and Fish Audio. **Speak in my voice** (Settings > Calls, off by default, not in Private
  mode): the line goes out marked `cv`, the speaker's phone sends the clip id through the
  encrypted relay (clips are too big for the relay's 16 KB limit), the listener waits up to 4 s,
  plays it labelled "In their own voice (cloned)", else the usual voice. **Hear cloned voices**
  (on by default) and a **Turn off** link on the call page.
- Video gets TURN routes from the server, falling back to STUN.
- Tests: server 14/14 (fake Fish Audio and Cloudflare); app 63/63; end to end in Chrome with the
  real server: 9/9 (cloned voice heard and labelled, turned off, video over server routes, no clip
  on disk).
- Privacy policy updated (cloned voice as processor, consent record, clips, video, Cloudflare).
- Before launch: sign Fish Audio's and Cloudflare's data processing terms, DPIA for cloned voices,
  set `FISH_MODEL` to a paid model, deploy the server and set `SERVER_URL`/`APP_TOKEN`.

## One-tap video call (4 December 2026)
- Calls tab: **Start a video call** under "Start a translated call", and a camera button next to each
  contact. One tap starts the translated call, asks for the camera, and asks the other person for video
  as soon as they are there (the call page counts). They still accept it first: no camera turns on by
  surprise. Until they join: "Video starts when they join. They accept it first."
- Tested: the app and the call page in Chrome 11/11; earlier suites unchanged (14/14, 15/15, 7/7, 14/14).
- Test safety: Chrome's speech recognition uses the PC's real microphone even with fake devices, so
  browser tests now replace it with a silent stand-in before any page loads, and refuse to run without it.

## Echo protection (4 December 2026)
- The translated voice plays through the phone's media player, outside WebRTC's own echo cancellation,
  so the microphone could send it back to the other person (they would hear their own words
  translated). Playing it inside WebRTC's audio would need native audio code in react-native-webrtc.
- Instead, while a translation plays during video, **my microphone sends nothing over video**
  (`holdMic` in videocore.ts, used by `speakOverVideo`), at the same moment their voice is turned
  down. Works whatever the phone's echo cancellation does. Speech recognition has its own microphone
  and keeps listening, so what I say meanwhile is still translated; only my original voice over video
  pauses for those seconds. With *Subtitles* chosen nothing plays, so the microphone is never held.
- The call's mute is kept: a translation ending never turns a muted microphone back on, and muting
  before video starts now also applies when video starts (it did not before).
- Tested: unit tests 69/69; two browsers over real WebRTC 7/7 (microphone held for the ~5 s the
  translation spoke, their voice at 20% meanwhile, both back after); earlier suites 15/15, 14/14, 14/14.
- On the phone: to check that the other side hears no echo of the translation.

## Phase 5 status (3 December 2026): weak connections, data saving, battery, compliance
- **Weak connection → sound only, by itself**: every 2 s the call reads the connection's statistics
  (sending speed, loss, round trip; `linkQuality` in videocore.ts). After about 6 s of a poor
  connection my picture pauses and the voice and translation carry on; after about 20 s of a good one it
  comes back. "Try video again" brings it back at once.
- **They see why** the picture stopped: camera off, weak connection, or the app in the background (a
  new `cam` signal; older versions ignore it).
- **Data saver** (Settings > Calls, and in the video Subtitles panel): half-size picture, 15 frames a
  second, at most 200 kbit/s, about 100 MB an hour instead of up to 375; changes mid-call.
- **Battery**: with the app in the background the camera rests and the other side is told.
- **Status line** in a call: the connection quality is shown only when it is slow or weak, so it stays
  on one line.
- **Compliance**: DPIA draft for cloned voices (`docs/dpia-cloned-voice.md`); Play Data safety and
  permissions updated in `docs/legal-checklist.md`.
- Tested: unit tests 67/67; two browsers over real WebRTC 15/15 (weak-connection pause shown with
  faked statistics, data saver halves the picture actually sent); earlier video suite 14/14; server
  14/14; minified Android build.
- **Still to do on real phones**: low-end Android phones (CPU, heat, battery per hour of video), the
  background pause, full screen and rotation, and how the pause behaves on a really bad mobile
  network. (Echo protection: done, see above.)

## Phases 2–3 status (3 December 2026): subtitles and translated voice

- **Their words**, chosen during video and remembered: *Subtitles*, *Voice* or *Both* (default).
  Subtitles only: nothing is spoken and their voice stays at full volume. Voice only: no subtitles.
- Their original voice plays at full volume and is **turned down to 20% only while a translation
  speaks**, and comes back after at most 15 s even if speech never reports that it finished.
- Subtitles: three sizes, bottom or top, optionally their own words under the translation (for
  learners), live (italic) while they speak, then the final line.
- **Full screen** video, which may turn to landscape with the phone and returns to portrait after.
- Tested in Chrome: 14/14 subtitle checks (Italian ↔ English) and 14/14 call checks.
- Build fix: release builds shrink code with R8, which removed WebRTC classes; WebRTC is now kept
  (`expo-build-properties` in app.json, and the local proguard rules).
- Still to do: test full screen and rotation on the phone; play the translated voice through
  WebRTC's audio so echo cancellation covers it (now only if the phone's own echo cancellation does).

## Phases

| Phase | What ships | Effort |
|---|---|---|
| **0. Spikes** | Dev build with `react-native-webrtc`; a 1:1 video call between two phones and phone↔browser; prove recognition works while WebRTC uses the mic (option 1 above); measure CPU, heat, battery | 1 week |
| **1. Video call** | Start video from a call or the Calls tab; guest page gets video; camera on/off, front/back switch, mute; picture-in-picture of yourself; reconnect after network changes (re-ICE); audio-only fallback on weak connections (reuses the connection indicator) | 2 weeks |
| **2. Translated subtitles** | Subtitles over the video in your language, live (translated ahead) then final; optional original text below; size and position settings; works in landscape | 1 week |
| **3. Translated audio** | Choice per person: *Subtitles*, *Translated voice*, or *Both*; original voice ducked while the translation plays; native-speaker or phone voice | 1–2 weeks |
| **4. Cloned voice** | "Speak in my voice": the speaker's phone translates into the listener's language and synthesises with the speaker's cloned voice, sending the clip; the listener can turn it off; falls back to the native voice when it is slow or fails | 2 weeks |
| **5. Compliance, polish, tests** | Privacy policy, Play Data safety (camera, video), DPIA, consent screens; tests on 3–4 low-end Android phones; battery and data-saving modes | 1 week |

About 8–9 weeks for one developer. Group video (3+ people) is a later phase: it needs a media server
(SFU, e.g. LiveKit or mediasoup), and its own pricing.

## Voice cloning: the decision to make

Who owns the cloned voice and pays for its speech?
- **A. The user's own Fish Audio key (as today).** No cost to you; fiddly for users; only the speaker's
  phone can synthesise, so synthesis must happen on the speaker's side (as in the diagram).
- **B. Global Gain Digital's account, through your server (recommended for the paid tier).** One tap for
  users, included in Pro; you pay per character; the voice model belongs to your account, so consent,
  deletion and the DPIA matter more. The server endpoint is small (like `/translate`).

Either way: only the user's **own** voice, explicit consent before recording (already in the app),
deletion removes the model, and the listener always sees a "cloned voice" label.

## Privacy (GDPR / NDPA)

- Video and voice are personal data; media stays **peer to peer and encrypted** (TURN cannot read it).
  No recording, no storage of video or audio anywhere.
- Speech is recognised as today (on the phone in Private mode, where Private mode then also uses the
  phone voice only and no cloning).
- A cloned voice is sensitive: explicit consent, a visible label to the listener, deletion at any time,
  and a **DPIA** before launch. Under the NDPA, treat it as sensitive processing and record the consent.
- Update the privacy policy (camera, video, TURN provider, voice synthesis provider), the Data safety
  form, and the checklist before release.

## Costs per call hour (estimates, to check against real prices)

| Item | When | Estimate |
|---|---|---|
| WebRTC peer to peer | most calls | $0 |
| TURN relay | ~15–20% of calls, ~0.5–1 GB/hour of video | ~$0.05–0.10 per relayed hour (e.g. Cloudflare TURN), or a small self-hosted coturn server |
| Translation | as today | free engine, or ~$0.09 with Haiku |
| Native-speaker voice | translated audio on | official Google TTS ~$0.14–0.58 |
| Cloned voice | option B | depends on Fish Audio's per-character price; budget ~$0.50–1.50 per hour of speech |

Suggested packaging: video with subtitles in **Plus**; translated audio and cloned voice in **Pro**.

## Decisions
1. Cloned voice: **B**, the company account (decided 3 December 2026).
2. TURN: **Cloudflare** (decided 3 December 2026).
3. Group video in the first release, or 1:1 only (recommended)?
4. Should the guest web page also offer translated voice and cloned voice, or subtitles only at first?

## First step
Phase 0, one week: a development build with WebRTC and a proof that speech recognition keeps working
while the camera call uses the microphone. Everything else depends on that answer.
