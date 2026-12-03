// The app is portrait; full-screen video may turn with the phone, then goes back to portrait.
import * as ScreenOrientation from 'expo-screen-orientation';

export function allowRotation(on: boolean) {
  (on ? ScreenOrientation.unlockAsync() : ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP)).catch(() => {});
}
