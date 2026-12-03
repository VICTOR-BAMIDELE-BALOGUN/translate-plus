// WebRTC on the phone (react-native-webrtc). rtc.web.ts gives the browser's own WebRTC the same
// shape, so the video call code is shared between the app and the call page.
import React from 'react';
import { mediaDevices, RTCPeerConnection, RTCView } from 'react-native-webrtc';

export { mediaDevices, RTCPeerConnection };

export type Stream = { getTracks(): any[]; getAudioTracks(): any[]; getVideoTracks(): any[]; toURL?: () => string };

/** Shows a stream. `mirror` for your own camera, which people expect to see as in a mirror. */
export function VideoView(props: { stream: Stream; mirror?: boolean; style?: any; cover?: boolean }) {
  return React.createElement(RTCView as any, {
    streamURL: props.stream.toURL?.(),
    mirror: props.mirror,
    objectFit: props.cover === false ? 'contain' : 'cover',
    zOrder: props.mirror ? 1 : 0,
    style: props.style,
  });
}

/** Front or back camera. On the phone the same track switches, so there is no new one to send. */
export async function switchCamera(stream: Stream): Promise<any | null> {
  for (const t of stream.getVideoTracks()) t._switchCamera?.();
  return null;
}

/**
 * How loud the other person's original voice plays (0–1), so a translation can be heard over it.
 * The library's scale has 1 as normal volume (up to 10 to amplify), so 0–1 only ever turns it down.
 */
export function setRemoteVolume(stream: Stream, volume: number) {
  for (const t of stream.getAudioTracks()) t._setVolume?.(Math.max(0, Math.min(1, volume)));
}
