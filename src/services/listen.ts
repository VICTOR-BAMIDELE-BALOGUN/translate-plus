// Speech recognition hook: continuous listening with automatic restart, live partial
// results, and a half-duplex pause while the app itself is speaking (prevents echo loops).
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { ExpoSpeechRecognitionModule } from 'expo-speech-recognition';
import { getSettings } from '../store';
import { defaultSpeechLocale, markAccentUnsupported, speechLocaleFor } from '../languages';
import { REGION_NAMES, regionOf } from './accents';
import { isSpeaking, onSpeakingChange } from './tts';
import { unsent, worthSending } from './commit';
import { t } from '../i18n/t';

type Options = {
  onPartial?: (text: string) => void;
  onFinal: (text: string) => void;
  // force the half-duplex pause on, whatever the setting says (phone-call mode needs it:
  // the translated voice plays on speaker right next to the microphone)
  halfDuplex?: boolean;
  // send what has been said so far once the speaker pauses this long (ms), instead of
  // waiting for the end of the sentence; the rest follows as its own piece
  commitAfter?: number;
};

/** Microphone clean-up from the settings; only the patched Android module has it. */
function applyAudioProcessing(on: boolean) {
  if (Platform.OS !== 'android') return;
  try {
    const s = getSettings();
    (ExpoSpeechRecognitionModule as any).setAudioProcessing?.(on && s.noiseReduction, on && s.micBoost);
  } catch {
    // an older build without the patch: recognise without it
  }
}

const BENIGN = new Set(['no-speech', 'aborted', 'speech-timeout']);

// The Google app's recogniser is the one behind Google voice typing: noticeably more accurate
// than the phone's default "Speech Services" one, especially for accents and quiet speech.
// It is used when installed; after repeated errors from it, the phone's default takes over.
const GOOGLE_APP = 'com.google.android.googlequicksearchbox';
let googleApp: boolean | null = null;
let googleAppFailures = 0;
function recognitionService(): string | undefined {
  if (Platform.OS !== 'android' || googleAppFailures >= 2) return undefined;
  if (googleApp === null) {
    try {
      googleApp = ExpoSpeechRecognitionModule.getSpeechRecognitionServices().includes(GOOGLE_APP);
    } catch {
      googleApp = false;
    }
  }
  return googleApp ? GOOGLE_APP : undefined;
}

/**
 * Android 13+: one long session that carries on through silences. Without it the recogniser
 * gives up after a second or two of quiet ("no speech") and has to be restarted over and over.
 */
const segmented = Platform.OS === 'android' && Number(Platform.Version) >= 33;

/** Continuous mode: the app records and feeds the recogniser, so it never stops between sentences. */
function continuousMode(): boolean {
  if (isWebKit) return false;
  if (Platform.OS !== 'android') return true;
  return getSettings().micMode === 'continuous';
}

// WebKit's continuous mode is unreliable: it locks the microphone up, especially
// after the app has played audio. Every iOS browser is WebKit, so this covers all
// of them. We ask for one utterance at a time and restart ourselves instead — the
// module builds a fresh recogniser on each start, which is the documented workaround.
const isWebKit =
  Platform.OS === 'web' &&
  typeof navigator !== 'undefined' &&
  /iPad|iPhone|iPod/.test(navigator.userAgent || '');

/** Whether this browser can recognise speech at all (in-app browsers such as Facebook's, and Firefox, cannot). */
export function canRecognise(): boolean {
  try {
    return ExpoSpeechRecognitionModule.isRecognitionAvailable();
  } catch {
    return false;
  }
}

/**
 * Web: the speech module answers "granted" without asking, so the browser's microphone prompt never
 * appeared and a guest could not tell why nothing was heard. Ask the browser for real; called from
 * a tap, so the prompt shows straight away. The test stream is released at once.
 */
async function webMicrophone(): Promise<'ok' | 'blocked' | 'none'> {
  const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
  if (!md?.getUserMedia) return 'ok'; // no way to ask: let recognition try and report
  try {
    const stream = await md.getUserMedia({ audio: true });
    stream.getTracks().forEach((track) => track.stop());
    return 'ok';
  } catch (e) {
    const name = (e as { name?: string })?.name;
    return name === 'NotFoundError' || name === 'OverconstrainedError' ? 'none' : name === 'NotAllowedError' || name === 'SecurityError' ? 'blocked' : 'ok';
  }
}

/** Where to allow the microphone: the browser's address bar on the web, Android's settings in the app. */
const micBlockedMessage = () =>
  Platform.OS === 'web'
    ? t('The microphone is blocked. Tap the icon next to the web address, allow the microphone, then tap Unmute.')
    : t('Microphone permission is needed. Allow it in Android settings.');

export function useListener(options: Options) {
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const want = useRef(false);
  const lang = useRef('en');
  const opts = useRef(options);
  opts.current = options;
  const failures = useRef(0);
  const quiet = useRef(0); // sessions in a row that heard nothing
  const service = useRef<string | undefined>(undefined);
  const running = useRef(false);
  const restartTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // early sending: the current utterance as it stood when its last piece was sent, and the pause timer
  const sentText = useRef('');
  const pauseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearPause = () => {
    if (pauseTimer.current) clearTimeout(pauseTimer.current);
    pauseTimer.current = null;
  };

  const begin = useCallback(() => {
    if (!want.current || running.current) return;
    if ((opts.current.halfDuplex || getSettings().pauseMicWhileSpeaking) && isSpeaking()) return;
    try {
      running.current = true;
      sentText.current = '';
      clearPause();
      const own = continuousMode();
      // boost and noise clean-up belong to "Never pause" only: on "Most accurate" they made
      // Google's recogniser mishear words (the call-style noise suppression clips speech)
      applyAudioProcessing(own);
      // Private mode: the phone's own recogniser, never an online service
      service.current = own || getSettings().privateMode ? undefined : recognitionService();
      ExpoSpeechRecognitionModule.start({
        lang: speechLocaleFor(lang.current, getSettings().accents),
        interimResults: true,
        continuous: own || segmented,
        androidRecognitionServicePackage: service.current,
        // drives the sound-wave display
        volumeChangeEventOptions: { enabled: true, intervalMillis: 90 },
        addsPunctuation: true,
        maxAlternatives: 1,
        requiresOnDeviceRecognition: getSettings().onDeviceRecognition || getSettings().privateMode,
        // Android finalises after a silence and then stops; anything said during the
        // restart is lost. Waiting longer before finalising keeps sentences whole.
        androidIntentOptions: {
          EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS: getSettings().sentencePause,
          EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS: getSettings().sentencePause,
          EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS: 1000,
        },
      });
    } catch (e) {
      running.current = false;
      setError(e instanceof Error ? e.message : t('Could not start the microphone'));
    }
  }, []);

  const scheduleRestart = useCallback(
    (delay: number) => {
      if (restartTimer.current) clearTimeout(restartTimer.current);
      restartTimer.current = setTimeout(begin, delay);
    },
    [begin]
  );

  useEffect(() => {
    const subs = [
      ExpoSpeechRecognitionModule.addListener('result', (event) => {
        const text = event.results?.[0]?.transcript ?? '';
        if (!text) return;
        failures.current = 0;
        quiet.current = 0;
        const commitAfter = opts.current.commitAfter;
        if (!commitAfter) {
          if (event.isFinal) opts.current.onFinal(text);
          else opts.current.onPartial?.(text);
          return;
        }
        clearPause();
        const rest = unsent(text, sentText.current);
        if (event.isFinal) {
          sentText.current = '';
          if (rest) opts.current.onFinal(rest);
          else opts.current.onPartial?.('');
          return;
        }
        opts.current.onPartial?.(rest);
        // nothing new for a moment: the speaker has paused, so send what they said
        pauseTimer.current = setTimeout(() => {
          pauseTimer.current = null;
          if (!worthSending(rest)) return;
          sentText.current = text;
          opts.current.onPartial?.('');
          opts.current.onFinal(rest);
        }, commitAfter);
      }),
      ExpoSpeechRecognitionModule.addListener('end', () => {
        running.current = false;
        clearPause();
        // a quiet room ends sessions one after another: wait a little longer each time, so the
        // microphone is not switched off and on several times a second
        if (want.current) scheduleRestart(Math.min(1500, quiet.current * 250));
      }),
      ExpoSpeechRecognitionModule.addListener('error', (event) => {
        running.current = false;
        if (BENIGN.has(event.error)) {
          if (event.error === 'no-speech') quiet.current++;
          return; // 'end' follows and restarts
        }
        // the Google app's recogniser refused: fall back to the phone's default and carry on
        if (service.current === GOOGLE_APP && event.error !== 'not-allowed') {
          googleAppFailures++;
          if (googleAppFailures >= 2) return;
        }
        // an accent this phone's recogniser does not have: use the language's standard one and
        // carry on, instead of stopping ('end' follows and restarts with it)
        if (event.error === 'language-not-supported') {
          const used = speechLocaleFor(lang.current, getSettings().accents);
          if (used.toLowerCase() !== defaultSpeechLocale(lang.current).toLowerCase()) {
            markAccentUnsupported(used);
            const region = regionOf(used);
            setError(
              t('This phone cannot recognise the {accent} accent yet, so the standard one is used. You can pick another in Settings → Accent.', {
                accent: region && REGION_NAMES[region] ? t(REGION_NAMES[region]) : used,
              })
            );
            return;
          }
        }
        failures.current++;
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed' || event.error === 'language-not-supported' || failures.current >= 4) {
          want.current = false;
          setListening(false);
          setError(
            event.error === 'not-allowed'
              ? micBlockedMessage()
              : event.error === 'language-not-supported'
              ? t('This language is not supported by speech recognition on this phone.')
              : event.message || t('Speech recognition stopped ({error}).', { error: event.error })
          );
        }
      }),
    ];
    const offSpeak = onSpeakingChange((speaking) => {
      if (!want.current || !(opts.current.halfDuplex || getSettings().pauseMicWhileSpeaking)) return;
      if (speaking) {
        try {
          ExpoSpeechRecognitionModule.abort();
        } catch {}
      } else scheduleRestart(60);
    });
    return () => {
      subs.forEach((s) => s.remove());
      offSpeak();
      clearPause();
      want.current = false;
      if (restartTimer.current) clearTimeout(restartTimer.current);
      try {
        ExpoSpeechRecognitionModule.abort();
      } catch {}
    };
  }, [scheduleRestart]);

  const start = useCallback(
    async (language: string) => {
      setError(null);
      if (!canRecognise()) {
        setError(
          Platform.OS === 'web'
            ? t('This browser cannot hear you, so you can type instead. To speak, open the link in Chrome (Android) or Safari (iPhone).')
            : t('Speech recognition is not available. Install or enable the Google app.')
        );
        return false;
      }
      if (Platform.OS === 'web') {
        const mic = await webMicrophone();
        if (mic !== 'ok') {
          setError(mic === 'none' ? t('No microphone was found on this device.') : micBlockedMessage());
          return false;
        }
      } else {
        const perm = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
        if (!perm.granted) {
          setError(micBlockedMessage());
          return false;
        }
      }
      const switching = want.current && lang.current !== language;
      lang.current = language;
      want.current = true;
      failures.current = 0;
      setListening(true);
      if (switching && running.current) {
        try {
          ExpoSpeechRecognitionModule.abort(); // 'end' restarts with the new language
        } catch {}
      } else begin();
      return true;
    },
    [begin]
  );

  const stop = useCallback(() => {
    want.current = false;
    clearPause();
    setListening(false);
    if (restartTimer.current) clearTimeout(restartTimer.current);
    try {
      ExpoSpeechRecognitionModule.stop();
    } catch {}
  }, []);

  return { listening, error, start, stop, currentLang: () => lang.current };
}
