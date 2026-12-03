// The microphone test needs the phone's WebRTC library, which has no web version: in the browser
// the test is simply not offered.
export default function MicTestScreen(_props: { onClose: () => void }) {
  return null;
}
