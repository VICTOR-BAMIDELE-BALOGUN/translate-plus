// WebRTC in the browser (the call page): the browser's own objects, shaped like rtc.ts.
import React, { useEffect, useRef } from 'react';
import { unstable_createElement } from 'react-native-web';

export const RTCPeerConnection: any = typeof window !== 'undefined' ? (window as any).RTCPeerConnection : undefined;
export const mediaDevices: any = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;

export type Stream = MediaStream;

// one <video> element per stream, so its volume can be set from outside
const elements = new WeakMap<MediaStream, HTMLVideoElement>();
const volumes = new WeakMap<MediaStream, number>();

export function VideoView(props: { stream: Stream; mirror?: boolean; style?: any; cover?: boolean }) {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = props.stream;
    elements.set(props.stream, el);
    applyVolume(el, props.mirror ? 0 : volumes.get(props.stream) ?? 1);
    el.play?.().catch(() => {});
  }, [props.stream]);
  return unstable_createElement('video', {
    ref,
    autoPlay: true,
    playsInline: true,
    // your own camera is shown without sound, or you would hear yourself
    muted: !!props.mirror,
    style: [
      { objectFit: props.cover === false ? 'contain' : 'cover', backgroundColor: '#000' },
      props.mirror ? { transform: [{ scaleX: -1 }] } : null,
      props.style,
    ],
  });
}

/**
 * Front or back camera. The browser has to open the other camera, so the new track is returned
 * for the call to send instead of the old one.
 */
export async function switchCamera(stream: Stream): Promise<MediaStreamTrack | null> {
  const current = stream.getVideoTracks()[0];
  if (!current || !mediaDevices) return null;
  const facing = current.getSettings?.().facingMode === 'environment' ? 'user' : 'environment';
  try {
    const next = await mediaDevices.getUserMedia({ video: { facingMode: facing } });
    const track = next.getVideoTracks()[0];
    stream.removeTrack(current);
    current.stop();
    stream.addTrack(track);
    return track;
  } catch {
    return null; // only one camera
  }
}

export function setRemoteVolume(stream: Stream, volume: number) {
  volumes.set(stream, volume);
  const el = elements.get(stream);
  if (el) applyVolume(el, volume);
}

// iPhones ignore a video's volume (it is always full), so silence also has to be set as muted
function applyVolume(el: HTMLVideoElement, volume: number) {
  el.muted = volume <= 0;
  try {
    el.volume = Math.max(0, Math.min(1, volume));
  } catch {}
}
