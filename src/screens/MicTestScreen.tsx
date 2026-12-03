// Video chat, phase 0: can WebRTC send the microphone (as in a video call) while speech
// recognition hears it too? On Android two captures of the microphone at once often leave one with
// silence. This screen runs both at the same time and measures each.
//
// Developer screen (hold the version line in Settings > Data). Plain English on purpose: it is a
// test, not a feature. Results also go to the log with the prefix MICTEST, for adb logcat.
import React, { useEffect, useRef, useState } from 'react';
import { PermissionsAndroid, Platform, ScrollView, Text, View } from 'react-native';
import { RTCPeerConnection, RTCView, mediaDevices, type MediaStream } from 'react-native-webrtc';
import { ExpoSpeechRecognitionModule } from 'expo-speech-recognition';
import { Btn, Card, Choice, Label } from '../components/ui';
import { usePalette } from '../theme';
import { useSettings } from '../store';
import { speechLocaleFor } from '../languages';

type Recogniser = 'google' | 'device' | 'default';
type Order = 'webrtc-first' | 'speech-first';

const log = (what: string, data?: unknown) => console.log('MICTEST', what, data === undefined ? '' : JSON.stringify(data));

/** The loudest audio level WebRTC reports for what it is sending and receiving (0–1). */
async function audioLevel(pcs: RTCPeerConnection[]): Promise<number> {
  let level = 0;
  for (const pc of pcs) {
    try {
      const stats: any = await pc.getStats();
      stats.forEach((r: any) => {
        if ((r.type === 'media-source' || r.type === 'inbound-rtp' || r.type === 'track') && typeof r.audioLevel === 'number') {
          level = Math.max(level, r.audioLevel);
        }
      });
    } catch {}
  }
  return level;
}

export default function MicTestScreen(props: { onClose: () => void }) {
  const p = usePalette();
  const s = useSettings();
  const [recogniser, setRecogniser] = useState<Recogniser>('google');
  const [order, setOrder] = useState<Order>('webrtc-first');
  const [running, setRunning] = useState(false);
  const [local, setLocal] = useState<MediaStream | null>(null);
  const [remote, setRemote] = useState<MediaStream | null>(null);
  const [level, setLevel] = useState(0);
  const [peak, setPeak] = useState(0);
  const [heard, setHeard] = useState('');
  const [words, setWords] = useState(0);
  const [events, setEvents] = useState<string[]>([]);
  const pcs = useRef<RTCPeerConnection[]>([]);
  const stream = useRef<MediaStream | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const speechOn = useRef(false);

  const note = (e: string) => {
    log('event', e);
    setEvents((prev) => [`${new Date().toLocaleTimeString()}  ${e}`, ...prev].slice(0, 30));
  };

  // speech recognition events
  useEffect(() => {
    const subs = [
      ExpoSpeechRecognitionModule.addListener('start', () => note('speech: started')),
      ExpoSpeechRecognitionModule.addListener('end', () => {
        note('speech: ended');
        // keep listening for the whole test, as a call would
        if (speechOn.current) setTimeout(() => speechOn.current && startSpeech(), 300);
      }),
      ExpoSpeechRecognitionModule.addListener('result', (e) => {
        const text = e.results?.[0]?.transcript ?? '';
        if (!text) return;
        setHeard(text);
        if (e.isFinal) {
          setWords((n) => n + text.split(/\s+/).filter(Boolean).length);
          note(`speech: heard "${text}"`);
        }
      }),
      ExpoSpeechRecognitionModule.addListener('error', (e) => note(`speech error: ${e.error} ${e.message ?? ''}`)),
    ];
    return () => subs.forEach((x) => x.remove());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recogniser]);

  const startSpeech = () => {
    try {
      ExpoSpeechRecognitionModule.start({
        lang: speechLocaleFor(s.myLang, s.accents),
        interimResults: true,
        continuous: true,
        requiresOnDeviceRecognition: recogniser === 'device',
        androidRecognitionServicePackage: recogniser === 'google' ? 'com.google.android.googlequicksearchbox' : undefined,
        addsPunctuation: true,
      });
    } catch (e) {
      note(`speech start failed: ${e instanceof Error ? e.message : e}`);
    }
  };

  /** A real WebRTC call, looped back to this phone: the microphone and camera are captured and sent. */
  const startWebrtc = async () => {
    const media = (await mediaDevices.getUserMedia({ audio: true, video: { facingMode: 'user', width: 480, height: 640, frameRate: 15 } })) as MediaStream;
    stream.current = media;
    setLocal(media);
    const a = new RTCPeerConnection({ iceServers: [] });
    const b = new RTCPeerConnection({ iceServers: [] });
    pcs.current = [a, b];
    (a as any).addEventListener('icecandidate', (e: any) => e.candidate && b.addIceCandidate(e.candidate));
    (b as any).addEventListener('icecandidate', (e: any) => e.candidate && a.addIceCandidate(e.candidate));
    (b as any).addEventListener('track', (e: any) => e.streams?.[0] && setRemote(e.streams[0]));
    media.getTracks().forEach((track) => a.addTrack(track, media));
    const offer = await a.createOffer({});
    await a.setLocalDescription(offer);
    await b.setRemoteDescription(offer);
    const answer = await b.createAnswer();
    await b.setLocalDescription(answer);
    await a.setRemoteDescription(answer);
    note('webrtc: call connected (loopback), microphone and camera sending');
  };

  const start = async () => {
    setEvents([]);
    setHeard('');
    setWords(0);
    setPeak(0);
    if (Platform.OS === 'android') {
      const r = await PermissionsAndroid.requestMultiple([PermissionsAndroid.PERMISSIONS.CAMERA, PermissionsAndroid.PERMISSIONS.RECORD_AUDIO]);
      if (Object.values(r).some((v) => v !== 'granted')) return note('permissions refused');
    }
    const perm = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
    if (!perm.granted) return note('speech permission refused');
    log('start', { recogniser, order, lang: speechLocaleFor(s.myLang, s.accents), android: Platform.Version });
    setRunning(true);
    try {
      if (order === 'webrtc-first') {
        await startWebrtc();
        speechOn.current = true;
        startSpeech();
      } else {
        speechOn.current = true;
        startSpeech();
        await new Promise((r) => setTimeout(r, 1500));
        await startWebrtc();
      }
    } catch (e) {
      note(`webrtc failed: ${e instanceof Error ? e.message : e}`);
    }
    timer.current = setInterval(async () => {
      const l = await audioLevel(pcs.current);
      setLevel(l);
      setPeak((pk) => Math.max(pk, l));
    }, 400);
  };

  const stop = () => {
    speechOn.current = false;
    try {
      ExpoSpeechRecognitionModule.abort();
    } catch {}
    if (timer.current) clearInterval(timer.current);
    pcs.current.forEach((pc) => pc.close());
    pcs.current = [];
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    setLocal(null);
    setRemote(null);
    setRunning(false);
    log('result', { recogniser, order, webrtcPeak: Number(peak.toFixed(3)), wordsHeard: words });
  };

  useEffect(() => () => stop(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const webrtcHears = peak > 0.02;
  const speechHears = words > 0;
  const verdict = !running && !events.length
    ? ''
    : webrtcHears && speechHears
    ? 'BOTH WORK: WebRTC sends your voice and speech recognition hears it.'
    : webrtcHears
    ? 'Speech recognition heard nothing while WebRTC used the microphone.'
    : speechHears
    ? 'WebRTC got silence while speech recognition used the microphone.'
    : 'Nothing heard yet: speak for 10–15 seconds.';

  return (
    <ScrollView contentContainerStyle={{ padding: 16 }}>
      <Text style={{ color: p.text, fontSize: 20, fontWeight: '800' }}>Video chat microphone test</Text>
      <Text style={{ color: p.sub, fontSize: 13, lineHeight: 19, marginVertical: 8 }}>
        Starts a real video call looped back to this phone (camera and microphone sent over WebRTC) and speech recognition at the same time. Press Start, then count from one to twenty out loud. Both bars should move.
      </Text>

      <Card>
        <Label>Recogniser</Label>
        <Choice
          value={recogniser}
          onChange={(v) => !running && setRecogniser(v)}
          options={[
            { value: 'google', label: 'Google app (calls today)' },
            { value: 'device', label: 'On the phone' },
            { value: 'default', label: 'Phone default' },
          ]}
        />
        <View style={{ height: 8 }} />
        <Label>Start order</Label>
        <Choice
          value={order}
          onChange={(v) => !running && setOrder(v)}
          options={[
            { value: 'webrtc-first', label: 'Video first' },
            { value: 'speech-first', label: 'Speech first' },
          ]}
        />
        <View style={{ flexDirection: 'row', gap: 8, marginTop: 12 }}>
          {running ? <Btn kind="danger" label="Stop" onPress={stop} /> : <Btn label="Start" onPress={start} />}
          <Btn kind="ghost" label="Close" onPress={() => { stop(); props.onClose(); }} />
        </View>
      </Card>

      {local || remote ? (
        <View style={{ flexDirection: 'row', gap: 8, marginBottom: 12 }}>
          {local ? <RTCView streamURL={local.toURL()} mirror style={{ flex: 1, height: 160, backgroundColor: '#000' }} objectFit="cover" /> : null}
          {remote ? <RTCView streamURL={remote.toURL()} style={{ flex: 1, height: 160, backgroundColor: '#000' }} objectFit="cover" /> : null}
        </View>
      ) : null}

      <Card>
        <Label>WebRTC microphone level (what the other person would hear)</Label>
        <View style={{ height: 14, backgroundColor: p.cardAlt, borderRadius: 7, overflow: 'hidden' }}>
          <View style={{ width: `${Math.min(100, level * 300)}%`, height: 14, backgroundColor: webrtcHears ? p.ok : p.warm }} />
        </View>
        <Text style={{ color: p.sub, fontSize: 12, marginTop: 4 }}>now {level.toFixed(3)} · peak {peak.toFixed(3)}</Text>

        <View style={{ height: 12 }} />
        <Label>Speech recognition (what gets translated)</Label>
        <Text style={{ color: p.text, fontSize: 16, minHeight: 22 }}>{heard || '…'}</Text>
        <Text style={{ color: p.sub, fontSize: 12, marginTop: 4 }}>{words} words recognised</Text>

        {verdict ? (
          <Text style={{ color: webrtcHears && speechHears ? p.ok : p.warm, fontSize: 15, fontWeight: '800', marginTop: 12 }}>{verdict}</Text>
        ) : null}
      </Card>

      <Card>
        <Label>Events</Label>
        {events.map((e, i) => (
          <Text key={i} style={{ color: p.sub, fontSize: 11, fontFamily: Platform.OS === 'android' ? 'monospace' : undefined }}>{e}</Text>
        ))}
      </Card>
    </ScrollView>
  );
}
