// Private mode: everything that hears, translates or speaks stays on this phone. The calls
// themselves still pass through the relay, end-to-end encrypted, so it can read nothing.
import { Platform } from 'react-native';
import * as Speech from 'expo-speech';
import { ExpoSpeechRecognitionModule } from 'expo-speech-recognition';
import { getSettings } from '../store';
import { LANGUAGES, speechLocaleFor } from '../languages';
import { offlineAvailable, offlineSupported } from './offline';
import { coverageFor, type Coverage, type DeviceFacts } from './privacyCore';

/** Private mode is on: nothing may be sent to an online service. */
export function isPrivate(): boolean {
  return getSettings().privateMode;
}

/** Fully on-device speech recognition needs Android 13 or newer. */
export const canRecogniseOffline = Platform.OS === 'android' && Number(Platform.Version) >= 33;

/** What this phone has installed, for working out which languages are private. */
export async function deviceFacts(): Promise<DeviceFacts> {
  const recognition: string[] = [];
  const voices: string[] = [];
  if (Platform.OS !== 'web') {
    try {
      const res: any = await (ExpoSpeechRecognitionModule as any).getSupportedLocales?.({});
      // installedLocales: the packs on the phone; on-device locales only when nothing else is reported
      for (const l of res?.installedLocales ?? []) recognition.push(l);
    } catch {
      // no recognition service that answers
    }
    try {
      for (const v of await Speech.getAvailableVoicesAsync()) if (v.language) voices.push(v.language);
    } catch {
      // no voice list
    }
  }
  return {
    canTranslateOffline: offlineAvailable(),
    canRecogniseOffline,
    downloaded: getSettings().offlineLanguages,
    recognition,
    voices,
  };
}

export function coverage(code: string, facts: DeviceFacts): Coverage {
  return coverageFor(code, speechLocaleFor(code, getSettings().accents), offlineSupported(code), facts);
}

/** The languages the app offers that are fully private on this phone right now. */
export function privateLanguages(facts: DeviceFacts): string[] {
  return LANGUAGES.map((l) => l.code).filter((code) => coverage(code, facts).private);
}
