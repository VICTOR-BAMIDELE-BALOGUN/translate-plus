// Crash reports, only for users who turned them on (Settings > Data). A report holds the error,
// where in the code it happened, the app version and the platform: never conversation text. They
// go to the app's own server (server/README.md), which deletes them after 30 days.
// A crash that closes the app is kept on the phone and sent the next time it opens.
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import { APP_TOKEN, SERVER_URL } from '../config';
import { getSettings } from '../store';
import { scrub } from './crash-scrub';

const PENDING = 'tplus-crash-pending';

type Report = { message: string; stack?: string; version?: string; platform: string; os: string; fatal: boolean };

function reportFor(error: unknown, fatal: boolean): Report {
  const e = error instanceof Error ? error : new Error(String(error));
  return {
    message: scrub(`${e.name}: ${e.message}`),
    // file names and line numbers only: the stack has no user data
    stack: (e.stack || '').split('\n').slice(0, 25).map(scrub).join('\n'),
    version: Constants.expoConfig?.version,
    platform: Platform.OS,
    os: String(Platform.Version ?? ''),
    fatal,
  };
}

async function post(report: Report): Promise<boolean> {
  try {
    const res = await fetch(SERVER_URL.replace(/\/$/, '') + '/crash', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-app-token': APP_TOKEN },
      body: JSON.stringify(report),
    });
    return res.ok;
  } catch {
    return false;
  }
}

function record(error: unknown, fatal: boolean) {
  if (!SERVER_URL || !getSettings().crashReports) return;
  const report = reportFor(error, fatal);
  // kept first, so a crash that closes the app is still sent next time
  AsyncStorage.setItem(PENDING, JSON.stringify(report))
    .then(() => post(report))
    .then((ok) => (ok ? AsyncStorage.removeItem(PENDING) : undefined))
    .catch(() => {});
}

/** Sends a report left over from a crash that closed the app last time. */
async function sendPending() {
  try {
    const raw = await AsyncStorage.getItem(PENDING);
    if (!raw) return;
    if (!getSettings().crashReports) {
      await AsyncStorage.removeItem(PENDING); // consent was withdrawn: drop it
      return;
    }
    if (await post(JSON.parse(raw))) await AsyncStorage.removeItem(PENDING);
  } catch {}
}

let installed = false;

/** Call once the settings are loaded. Does nothing until the app has a server. */
export function installCrashReporting() {
  if (installed || !SERVER_URL) return;
  installed = true;
  const g: any = globalThis;
  const previous = g.ErrorUtils?.getGlobalHandler?.();
  g.ErrorUtils?.setGlobalHandler?.((error: unknown, isFatal?: boolean) => {
    record(error, !!isFatal);
    previous?.(error, isFatal);
  });
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    window.addEventListener('error', (e) => record(e.error ?? e.message, false));
    window.addEventListener('unhandledrejection', (e) => record(e.reason, false));
  }
  sendPending();
}
