// Starting the floating translator from the app: permissions, languages and theme colours.
import { Platform } from 'react-native';
import { ExpoSpeechRecognitionModule } from 'expo-speech-recognition';
import { LiveOverlay } from '../../modules/live-overlay';
import { getSettings } from '../store';
import { ALL_LANGUAGES, LANGUAGES, langName, speechLocaleFor } from '../languages';
import type { Palette } from '../themes';
import { t } from '../i18n/t';

export { LiveOverlay };

/** '#RRGGBB' or 'rgba(r, g, b, a)' → '#AARRGGBB', with the alpha replaced when given. */
export function argb(color: string, alpha?: number): string {
  let r = 0, g = 0, b = 0, a = 1;
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  const rgba = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/i.exec(color);
  if (hex) [r, g, b] = [hex[1], hex[2], hex[3]].map((h) => parseInt(h, 16));
  else if (rgba) {
    [r, g, b] = [rgba[1], rgba[2], rgba[3]].map(Number);
    if (rgba[4] !== undefined) a = Number(rgba[4]);
  }
  const two = (n: number) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, '0').toUpperCase();
  return '#' + two((alpha ?? a) * 255) + two(r) + two(g) + two(b);
}

export type FloatingResult = 'started' | 'declined' | 'needs-overlay' | 'needs-mic' | 'unsupported';

/**
 * Opens the floating window, translating what is heard from `from` into `to`.
 * mode 'device': what this phone plays (videos, streams, radio apps); 'mic': the room.
 * from 'auto' detects the language being spoken, and follows it when it changes.
 */
export async function startFloating(
  mode: 'device' | 'mic',
  from: string,
  to: string,
  p: Palette
): Promise<FloatingResult> {
  if (Platform.OS !== 'android' || !LiveOverlay.isSupported()) return 'unsupported';
  if (!LiveOverlay.canDrawOverlays()) {
    LiveOverlay.openOverlaySettings();
    return 'needs-overlay';
  }
  // capturing what the phone plays also counts as recording audio
  const perm = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
  if (!perm.granted) return 'needs-mic';
  const s = getSettings();
  const auto = from === 'auto';
  const names: Record<string, string> = {};
  for (const l of ALL_LANGUAGES) names[l.code] = langName(l.code);
  const ok = await LiveOverlay.start({
    mode,
    from,
    to,
    locale: auto ? '' : speechLocaleFor(from, s.accents),
    languages: JSON.stringify(LANGUAGES.map((l) => ({ code: l.code, name: langName(l.code) }))),
    names: JSON.stringify(names),
    // languages to listen for when detecting: the one you usually translate into, your own,
    // and the one you are translating into now (a video in your own language is common too)
    hints: JSON.stringify(
      [...new Set([s.targetLang, s.myLang, to].filter((c) => c && c !== 'auto'))].map((c) => speechLocaleFor(c, s.accents))
    ),
    translationMode: s.privateMode ? 'offlineOnly' : s.translationMode,
    offlineLanguages: JSON.stringify(s.offlineLanguages),
    provider: s.provider,
    opacity: s.liveOpacity,
    saveAudio: s.liveSaveAudio,
    autoName: t('Detecting'),
    // {n} stays in, for the window to fill with the speaker's number
    speaker: t('Speaker {n}', { n: '{n}' }),
    opacityLabel: t('Opacity'),
    compact: t('Subtitles only'),
    full: t('Show the top bar'),
    chooseLanguage: t('Translate into'),
    timeLabel: t('Time translating'),
    notification: mode === 'device' ? t('Translating what this phone plays') : t('Translating what the microphone hears'),
    title: `Translate+ · ${auto ? t('Detect language') : langName(from)} → ${langName(to)}`,
    noTranslation: t('Translation unavailable — retrying'),
    stopped: t('Speech recognition stopped. Tap ✕ and start again.'),
    listening: mode === 'device' ? t('Play a video, stream or radio — the translation appears here.') : t('Listening…'),
    noLanguage: t('{lang} is not available for live translation on this phone. Download it in Android Settings → Speech → On-device recognition.', { lang: langName(from) }),
    minimize: t('Minimise'),
    close: t('Stop'),
    expand: t('Show subtitles'),
    bg: argb(p.bg, 1),
    line: argb(p.line),
    text: argb(p.text, 1),
    sub: argb(p.sub, 1),
    accent: argb(p.accent, 1),
    onAccent: argb(p.accentText, 1),
    fontSize: Math.max(16, Math.min(28, s.captionSize || 19)),
  });
  return ok ? 'started' : 'declined';
}
