// A soft two-note tone when a translation arrives, so it is noticed with the phone on a table or
// in a pocket. The sound is a 0.2 s file shipped with the app (assets/sounds/arrive.wav), so it
// plays offline and at once. Failure to play is never an error: the translation matters, the
// tone does not.
import { createAudioPlayer, type AudioPlayer } from 'expo-audio';
import { getSettings } from '../store';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const SOUND = require('../../assets/sounds/arrive.wav');
const LENGTH_MS = 200;

let player: AudioPlayer | null = null;

/**
 * Plays the arrival tone if the setting is on, and resolves when it has finished (or at once
 * when it is off or cannot play), so speech that follows does not talk over it.
 */
export async function arrivalTone(): Promise<void> {
  if (!getSettings().arrivalSound) return;
  try {
    player ??= createAudioPlayer(SOUND);
    player.seekTo(0);
    player.play();
  } catch {
    return;
  }
  await new Promise((resolve) => setTimeout(resolve, LENGTH_MS + 40));
}
