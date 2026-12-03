// The video call with this platform's WebRTC: react-native-webrtc in the app (rtc.ts), the
// browser's own on the call page (rtc.web.ts). The rules live in videocore.ts.
import { mediaDevices, RTCPeerConnection, switchCamera } from './rtc';
import { ICE_SERVERS } from '../config';
import { VideoCallCore, type Signal } from './videocore';

export { nextState, type Signal, type VideoState } from './videocore';

export class VideoCall extends VideoCallCore {
  constructor(me: string, send: (s: Signal) => void, changed: () => void) {
    super(me, send, changed, {
      // the phone library and the browser type these differently; the call uses what both share
      getUserMedia: (c) => (mediaDevices as any).getUserMedia(c),
      createPeer: () => new (RTCPeerConnection as any)({ iceServers: ICE_SERVERS }),
      flipCamera: (stream) => switchCamera(stream as any),
    });
  }
}
