// A conversation: translated chat plus an in-app translated call.
// In a call each phone turns speech into text, sends the text (tiny, so it is fast even
// on weak data) and the other phone translates it and speaks it aloud.
import React, { useEffect, useRef, useState } from 'react';
import { AppState, FlatList, KeyboardAvoidingView, PermissionsAndroid, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { VideoCall } from '../services/videocall';
import { ClonedClips, clonedAudio, sendMyVoice } from '../services/myvoice';
import { playAudio } from '../services/tts';
import VideoPane, { VideoRequest, speakOverVideo } from '../components/VideoPane';
import { PEER_SILENT_MS, type Quality } from '../services/connection';
import * as Clipboard from 'expo-clipboard';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { Btn, ErrorText, styles } from '../components/ui';
import VoiceWave from '../components/VoiceWave';
import { usePalette } from '../theme';
import { addMessage, getSettings, getState, patchMessage, useStore, type ChatMessage, type Room } from '../store';
import { RoomConnection, type RoomStatus, type Wire } from '../services/room';
import { aiAvailable, translateHeard, whatTheyHear, type ContextLine } from '../services/translator';
import { warmUp } from '../services/translator';
import { prefetchSpeech, speak, stopSpeaking } from '../services/tts';
import { arrivalTone } from '../services/chime';
import { CALL_PAUSE_MS, lookahead, partialSender } from '../services/lookahead';
import { useListener } from '../services/listen';
import InviteSheet, { inviteLinkFor } from '../components/InviteSheet';
import RecapSheet from '../components/RecapSheet';
import { BUILTIN_PHRASES, spokenCorrection } from '../services/phonecall';
import { activeLang, t } from '../i18n/t';

// one-tap replies during a call, the ones people reach for when the line is hard to follow
const CALL_PHRASES = ['b-repeat', 'b-slow', 'b-wait', 'b-yes', 'b-no', 'b-ok', 'b-thanks'].map(
  (id) => BUILTIN_PHRASES.find((p) => p.id === id)!
);


/** Lines for a recap: theirs with my translation, mine with the translation they got. */
function recapEntries(lines: ChatMessage[]) {
  return lines.map((m) => ({
    who: m.mine ? t('Me') : m.name,
    mine: m.mine,
    original: m.text,
    translated: m.mine ? m.heard : m.translated,
    ts: m.ts,
  }));
}

export default function RoomScreen(props: { room: Room; onBack: () => void; autoCall?: boolean | 'video' }) {
  const { room } = props;
  const p = usePalette();
  const { messages, settings } = useStore();
  const list = messages[room.code] ?? [];
  const [status, setStatus] = useState<RoomStatus>('connecting');
  const [quality, setQuality] = useState<Quality>('good');
  // re-renders the connection line every few seconds during a call, so a silent peer shows
  const [, setTick] = useState(0);
  const [peers, setPeers] = useState<Record<string, { name: string; seen: number; inCall: boolean }>>({});
  const [text, setText] = useState('');
  const [inCall, setInCall] = useState(false);
  // muted: the call stays on and I still hear them, but nothing I say is sent
  const [muted, setMuted] = useState(false);
  // one of my lines being corrected: its text is in the box, and Send replaces it
  const [fixing, setFixing] = useState<{ id: string; kind: 'chat' | 'call'; lang: string; text: string } | null>(null);
  const mutedRef = useRef(false);
  const [partial, setPartial] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [recapOpen, setRecapOpen] = useState(false);
  // after a call: what was said in that call, with its key details, shown when it ends
  const [summary, setSummary] = useState<ChatMessage[] | null>(null);
  const callFrom = useRef(0);
  const conn = useRef<RoomConnection | null>(null);
  const inCallRef = useRef(false);
  const flat = useRef<FlatList<ChatMessage>>(null);
  // what the other person is saying right now, already translated
  const [live, setLive] = useState<Record<string, string>>({});
  // video next to the translated call (videocall.ts); the tick re-renders when it changes
  const [, setVideoTick] = useState(0);
  const video = useRef<VideoCall | null>(null);
  // clips of their lines in their cloned voice, waiting to be played (myvoice.ts)
  const clips = useRef(new ClonedClips()).current;
  if (!video.current) {
    video.current = new VideoCall(
      getState().deviceId,
      (signal) => conn.current?.send('rtc', JSON.stringify(signal)),
      () => setVideoTick((n) => n + 1)
    );
  }
  // how each speaker wants to address me (formal or informal), as their messages say
  const registerOf = useRef<Record<string, 'formal' | 'informal' | undefined>>({});
  // the language the other person speaks, as their own messages say; until they have said
  // anything, the one I expect them to speak
  const theirLang = useRef<string | null>(null);
  const ahead = useRef(
    lookahead({
      translate: (text, from, to, speaker) => translateHeard(text, from, to, registerOf.current[speaker]),
      prefetch: prefetchSpeech,
      onLive: (from, translated) =>
        setLive((prev) => {
          const next = { ...prev };
          if (translated) next[from] = translated;
          else delete next[from];
          return next;
        }),
    })
  ).current;
  const sourceOf = (lang: string | undefined) => (lang && lang !== getSettings().myLang ? lang : 'auto');

  const receive = async (wire: Wire) => {
    // measured on this phone's own clock: the sender's clock may be minutes off
    const arrived = Date.now();
    setPeers((prev) => ({
      ...prev,
      [wire.from]: {
        name: wire.name,
        seen: Date.now(),
        inCall: wire.kind === 'call-join' || wire.kind === 'call' ? true : wire.kind === 'call-leave' ? false : prev[wire.from]?.inCall ?? false,
      },
    }));
    if (wire.kind === 'hello') conn.current?.send(inCallRef.current ? 'call-join' : 'here');
    // setting up video: handled by the video call, never shown as a message
    if (wire.kind === 'rtc') {
      try {
        if (wire.text) video.current?.handle(JSON.parse(wire.text), wire.from);
      } catch {}
      return;
    }
    // their line in their own cloned voice: kept until the line it speaks is ready to be played
    if (wire.kind === 'voice') {
      if (wire.ref) clips.arrive(wire.ref, wire.text ?? '', wire.lang ?? '');
      return;
    }
    if (wire.text) registerOf.current[wire.from] = wire.reg;
    if (wire.text && wire.lang && wire.lang !== 'auto' && (wire.kind === 'call' || wire.kind === 'chat')) theirLang.current = wire.lang;
    if (wire.kind === 'call-partial') {
      if (inCallRef.current && wire.text) ahead.partial(wire.from, wire.text, sourceOf(wire.lang), getSettings().myLang);
      return;
    }
    if (wire.kind === 'call') ahead.partial(wire.from, null, '', '');
    if ((wire.kind !== 'chat' && wire.kind !== 'call') || !wire.text) return;
    const s = getSettings();
    // a correction of something they said before: only their own messages can be corrected
    const fixes = wire.fix && list.some((m) => m.id === wire.fix && m.from === wire.from && !m.mine) ? wire.fix : undefined;
    addMessage(room.code, { id: wire.id, from: wire.from, name: wire.name, kind: wire.kind, text: wire.text, lang: wire.lang ?? 'auto', ts: wire.ts, mine: false, fixes });
    if (fixes) patchMessage(room.code, fixes, { fixedBy: wire.id });
    const needs = s.autoTranslateChats || wire.kind === 'call';
    if (!needs) return;
    try {
      // same source as the lookahead used, so a phrase it already translated comes from the cache
      // premium (theirs or mine): Claude, with the last lines of this conversation as context
      const premium = wire.ai || (s.aiTranslate && aiAvailable());
      const context: ContextLine[] = list
        .filter((m) => !m.fixedBy)
        .slice(-6)
        .map((m) => ({ who: m.from === wire.from ? 'me' : 'them', text: m.text }));
      const out = await translateHeard(wire.text, sourceOf(wire.lang), s.myLang, wire.reg, false, premium ? { context } : undefined);
      patchMessage(room.code, wire.id, { translated: out.text });
      // a soft tone first, so it is noticed with the phone on the table (Settings > Calls)
      await arrivalTone();
      // speak calls only while I am in the call myself, and only if translating it was quick
      // enough that the phrase is still relevant; a correction says so first
      // a line that waited for their connection to come back is shown, not read aloud as news
      // during video: spoken, subtitled or both as chosen, their voice turned down while it speaks
      if (wire.kind === 'call' && !wire.late && inCallRef.current && Date.now() - arrived < 20000) {
        // in their own cloned voice when they sent one (not for corrections, which say so first)
        const audio = wire.cv && !fixes ? await clonedAudio(clips, wire.id, s.myLang) : null;
        if (audio) patchMessage(room.code, wire.id, { clonedVoice: true });
        speakOverVideo(video.current, () => (audio ? playAudio(audio) : speak(spokenCorrection(out.text, s.myLang, !!fixes), s.myLang, { fast: true })));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : t('Translation failed'));
      if (wire.kind === 'call' && inCallRef.current) setError(t('Could not translate what they said. Check your connection.'));
    }
  };
  const receiveRef = useRef(receive);
  receiveRef.current = receive;

  useEffect(() => {
    const c = new RoomConnection(room.code, {
      onStatus: setStatus,
      onMessage: (m) => receiveRef.current(m),
      onQuality: setQuality,
      // something said while the line was down has now gone out
      onSent: (id) => patchMessage(room.code, id, { pending: false }),
    });
    conn.current = c;
    // back in the app after the network changed: reconnect now rather than at the next retry
    const sub = AppState.addEventListener('change', (state) => state === 'active' && c.retryNow());
    return () => {
      sub.remove();
      if (inCallRef.current) c.send('call-leave');
      video.current?.hangUp();
      c.close();
      conn.current = null;
      ahead.stop();
      stopSpeaking();
      deactivateKeepAwake('tplus-call').catch(() => {});
    };
  }, [room.code, settings.brokerUrl]);

  const post = (kind: 'chat' | 'call', body: string, lang = getSettings().myLang, fixes?: string) => {
    const clean = body.trim();
    if (!clean) return false;
    const wire = conn.current?.send(kind, clean, lang, fixes);
    if (!wire) {
      setError(t('Not connected. Your message was not sent — try again in a moment.'));
      return false;
    }
    setError(null);
    // while the connection is down it waits, and goes out by itself when it is back
    const pending = !!conn.current?.isQueued(wire.id);
    addMessage(room.code, { id: wire.id, from: wire.from, name: wire.name, kind, text: clean, lang: wire.lang ?? '', ts: wire.ts, mine: true, fixes, pending });
    if (fixes) patchMessage(room.code, fixes, { fixedBy: wire.id });
    // what they get, and what it means back in my language, under my bubble
    const s = getSettings();
    // marked `cv`: they hear it in my cloned voice, sent as a clip right after (myvoice.ts)
    if (wire.cv) sendMyVoice((clip, l, ref) => conn.current?.send('voice', clip, l, undefined, ref), wire.id, clean, lang, theirLang.current ?? s.targetLang, s.register);
    if (s.showHeard) {
      whatTheyHear(clean, lang, theirLang.current ?? s.targetLang, s.register)
        .then((out) => {
          if (out) patchMessage(room.code, wire.id, { heard: out.heard, heardMeans: out.means });
        })
        .catch(() => {}); // only a preview: their phone translates it anyway
    }
    return true;
  };

  // while I talk, my unfinished words go out too, so their phone can translate ahead
  const partials = useRef(partialSender((words) => conn.current?.send('call-partial', words, getSettings().myLang))).current;

  const mic = useListener({
    // in a call, send at each short pause so the other person is not left waiting
    commitAfter: inCall && settings.quickSend ? CALL_PAUSE_MS : undefined,
    onPartial: (words) => {
      setPartial(words);
      if (inCallRef.current) partials.push(words);
    },
    onFinal: (t) => {
      setPartial('');
      partials.cancel();
      if (inCallRef.current) post('call', t);
      else setText((prev) => (prev ? prev + ' ' : '') + t);
    },
  });

  const setMute = (on: boolean) => {
    mutedRef.current = on;
    setMuted(on);
    // muted means they hear nothing from me, on video too
    video.current?.setMic(!on);
  };

  /** Ask the other person to turn on video, once this phone may use the camera. */
  const askVideo = async () => {
    if (Platform.OS === 'android') {
      const r = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA);
      if (r !== 'granted') return setError(t('Video needs the camera. Allow it in Android settings.'));
    }
    video.current?.ask();
  };

  const acceptVideo = async () => {
    if (Platform.OS === 'android') {
      const r = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA);
      if (r !== 'granted') {
        video.current?.decline();
        return setError(t('Video needs the camera. Allow it in Android settings.'));
      }
    }
    await video.current?.accept().catch(() => setError(t('Video needs the camera. Allow it in Android settings.')));
  };

  const toggleMute = async () => {
    if (!inCallRef.current) return;
    if (mutedRef.current) {
      const ok = await mic.start(getSettings().myLang);
      if (ok) setMute(false);
      return;
    }
    // set first, so the microphone stopping is not mistaken for the call failing
    setMute(true);
    partials.cancel();
    setPartial('');
    mic.stop();
  };

  /** A quick reply, in the app's language when it is translated there, else in English. */
  const sendPhrase = (text: string) => {
    const shown = t(text);
    post('call', shown, shown === text ? 'en' : activeLang());
  };

  /** After a call: its own lines (corrected ones replaced), if anything was said in it. */
  const showSummary = () => {
    const said = (getState().messages[room.code] ?? []).slice(callFrom.current).filter((m) => !m.fixedBy);
    if (said.some((m) => m.kind === 'call')) setSummary(said);
  };

  const toggleCall = async () => {
    if (inCall) {
      inCallRef.current = false;
      setInCall(false);
      setMute(false);
      mic.stop();
      stopSpeaking();
      conn.current?.send('call-leave');
      deactivateKeepAwake('tplus-call').catch(() => {});
      video.current?.hangUp();
      wantVideo.current = false;
      showSummary();
      return;
    }
    warmUp(getSettings().myLang);
    const ok = await mic.start(getSettings().myLang);
    if (!ok) return;
    callFrom.current = (getState().messages[room.code] ?? []).length;
    inCallRef.current = true;
    setMute(false);
    setInCall(true);
    conn.current?.send('call-join');
    activateKeepAwakeAsync('tplus-call').catch(() => {});
  };

  // in a call: quicker reconnection, more frequent signs of life, and a connection line that stays current
  useEffect(() => {
    conn.current?.setInCall(inCall);
    if (!inCall) return;
    const timer = setInterval(() => setTick((n) => n + 1), 3000);
    return () => clearInterval(timer);
  }, [inCall]);

  // a call started before the connection was up: tell the other side once it is
  useEffect(() => {
    if (status === 'online' && inCallRef.current) conn.current?.send('call-join');
  }, [status]);

  // opened from the Call screen: the call starts straight away; a video call also asks for the
  // camera now, and asks them for video as soon as they are in the call (they still accept it)
  const wantVideo = useRef(false);
  const [, setWantTick] = useState(0);
  useEffect(() => {
    if (!props.autoCall) return;
    (async () => {
      if (props.autoCall === 'video') {
        const ok = Platform.OS !== 'android' || (await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA)) === 'granted';
        if (ok) {
          wantVideo.current = true;
          setWantTick((n) => n + 1);
        } else setError(t('Video needs the camera. Allow it in Android settings.'));
      }
      toggleCall();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // if the microphone stops on its own (permission refused, recognition failed), end the call
  // instead of leaving it looking active while nothing is being heard (muting stops it on purpose)
  useEffect(() => {
    if (inCall && !mic.listening && !mutedRef.current) {
      inCallRef.current = false;
      setInCall(false);
      stopSpeaking();
      conn.current?.send('call-leave');
      deactivateKeepAwake('tplus-call').catch(() => {});
      video.current?.hangUp();
      showSummary();
    }
  }, [inCall, mic.listening]);

  const now = Date.now();
  const online = Object.values(peers).filter((x) => now - x.seen < 70000);
  const peerInCall = online.some((x) => x.inCall);
  // a video call: ask for video once they are here (the call page counts as in the call; they still accept)
  useEffect(() => {
    if (wantVideo.current && inCall && online.length > 0 && status === 'online' && video.current?.state === 'idle') {
      wantVideo.current = false;
      video.current.ask();
    }
  });
  // in a call they say they are there every few seconds: this long without a sign, they dropped
  const peerSilent = inCall && peerInCall && online.every((x) => !x.inCall || now - x.seen > PEER_SILENT_MS);
  const qualityText = quality === 'good' ? '' : quality === 'slow' ? t('Slow connection') : t('Weak connection');
  const statusText =
    status === 'online'
      ? peerSilent
        ? t('They may have lost their connection')
        : online.length
        ? [online.map((x) => x.name).join(', '), peerInCall ? t('in call') : t('online'), qualityText].filter(Boolean).join(' · ')
        : [t('Connected · waiting for the other person'), qualityText].filter(Boolean).join(' · ')
      : status === 'connecting'
      ? t('Reconnecting… what you say waits and is sent when it is back')
      : t('Offline · retrying');
  const statusColor = status !== 'online' || peerSilent || quality === 'weak' ? p.warm : quality === 'slow' ? p.sub : p.ok;

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
      <InviteSheet room={inviting ? room : null} onClose={() => setInviting(false)} />
      <RecapSheet
        visible={recapOpen}
        title={t('Conversation with {name}', { name: room.name })}
        entries={recapEntries(list.filter((m) => !m.fixedBy))}
        onClose={() => setRecapOpen(false)}
      />
      <RecapSheet
        visible={!!summary}
        title={t('Call summary · {name}', { name: room.name })}
        entries={recapEntries(summary ?? [])}
        onClose={() => setSummary(null)}
      />
      <View style={{ flexDirection: 'row', alignItems: 'center', padding: 12, gap: 8, borderBottomWidth: 1, borderColor: p.line }}>
        <Btn small kind="ghost" label={t('‹ Back')} onPress={props.onBack} />
        <View style={{ flex: 1 }}>
          <Text numberOfLines={1} style={{ color: p.text, fontSize: 17, fontWeight: '800' }}>{room.name}</Text>
          <Text numberOfLines={2} style={{ color: statusColor, fontSize: 12 }}>{statusText}</Text>
        </View>
        {list.length ? <Btn small kind="ghost" label={t('Recap')} onPress={() => setRecapOpen(true)} /> : null}
        <Btn small kind="ghost" label={t('Invite')} onPress={() => setInviting(true)} />
        <Btn small kind={inCall ? 'danger' : 'primary'} label={inCall ? t('End call') : t('Call')} onPress={toggleCall} />
      </View>

      {video.current?.state === 'asked' ? (
        <VideoRequest name={online[0]?.name ?? room.name} onAccept={acceptVideo} onDecline={() => video.current?.decline()} />
      ) : null}
      {video.current?.declined ? (
        <Text style={{ color: p.warm, fontSize: 13, paddingHorizontal: 12, paddingTop: 8 }}>{t('{name} declined video', { name: online[0]?.name ?? room.name })}</Text>
      ) : null}
      {video.current ? (
        <VideoPane
          call={video.current}
          name={online[0]?.name ?? room.name}
          live={Object.values(live)[0]}
          {...lastHeard(list)}
        />
      ) : null}

      <Text
        accessibilityRole="button"
        accessibilityLabel={t('Copy invite code')}
        onPress={async () => {
          const payload = inviteLinkFor(room) || room.code;
          await Clipboard.setStringAsync(payload).catch(() => {});
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
        style={{ color: p.sub, fontSize: 12, paddingHorizontal: 12, paddingVertical: 6 }}
      >
        {t('Invite code:')}{' '}<Text style={{ color: p.text, fontWeight: '700' }}>{room.code}</Text> ·{' '}
        {copied ? 'copied' : inviteLinkFor(room) ? t('tap to copy the call link') : t('tap to copy')}
      </Text>

      {inCall ? (
        <View style={{ padding: 12, backgroundColor: p.cardAlt, flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          <VoiceWave active={mic.listening} size={34} style={{ marginVertical: -20, marginLeft: -16, marginRight: -10 }} />
          <View style={{ flex: 1 }}>
          <Text style={{ color: p.text, fontWeight: '700' }}>
            {t('Translated call is on')}{peerInCall ? '' : t(' — waiting for the other person to tap Call')}
          </Text>
          {wantVideo.current && !online.length ? (
            <Text style={{ color: p.sub, fontSize: 13, marginTop: 2 }}>{t('Video starts when they join. They accept it first.')}</Text>
          ) : null}
          <Text style={{ color: muted ? p.warm : p.sub, fontSize: 13, marginTop: 2, fontWeight: muted ? '700' : '400' }}>
            {muted
              ? t('Muted: nothing you say is sent. You still hear them.')
              : partial
              ? '🎙 ' + partial
              : t('Speak normally. They hear you in their language. Headphones give the best result.')}
          </Text>
          {Object.entries(live).map(([from, text]) => (
            <Text key={from} style={{ color: p.text, fontSize: 16, marginTop: 6, fontStyle: 'italic' }}>
              🗣 {peers[from]?.name ?? ''}: {text}…
            </Text>
          ))}
          </View>
          {/* in the call bar, not the header: the header has no room left on a phone */}
          <View style={{ gap: 6 }}>
            <Btn small kind={muted ? 'warm' : 'ghost'} label={muted ? t('Unmute') : t('Mute')} onPress={toggleMute} />
            {video.current?.state === 'idle' ? <Btn small kind="ghost" label={t('Video')} onPress={askVideo} /> : null}
          </View>
        </View>
      ) : null}
      {inCall ? (
        // quick replies: tap and they hear it in their language at once
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 8, paddingHorizontal: 12, paddingVertical: 8 }}>
          {CALL_PHRASES.map((phrase) => (
            <Btn key={phrase.id} small kind="ghost" label={t(phrase.label ?? phrase.text)} onPress={() => sendPhrase(phrase.text)} />
          ))}
        </ScrollView>
      ) : null}
      {error || mic.error ? <View style={{ paddingHorizontal: 12 }}><ErrorText>{error || mic.error}</ErrorText></View> : null}

      <FlatList
        ref={flat}
        data={list}
        keyExtractor={(m) => m.id}
        style={{ flex: 1 }}
        contentContainerStyle={{ padding: 12 }}
        onContentSizeChange={() => flat.current?.scrollToEnd({ animated: false })}
        ListEmptyComponent={
          <Text style={{ color: p.sub, textAlign: 'center', marginTop: 40, lineHeight: 22 }}>{t('Send the invite code to the other person. You each write in your own language.')}</Text>
        }
        renderItem={({ item }) => {
          const main = item.mine ? item.text : item.translated ?? item.text;
          const showOrig = !item.mine && settings.showOriginal && item.translated && item.translated !== item.text;
          const replaced = !!item.fixedBy;
          // my own lines can be tapped to correct them, until they have been corrected once
          const canFix = item.mine && !replaced;
          return (
            <View style={{ alignItems: item.mine ? 'flex-end' : 'flex-start', marginBottom: 10 }}>
              <Pressable
                disabled={!canFix}
                accessibilityRole={canFix ? 'button' : undefined}
                accessibilityHint={canFix ? t('Tap to correct and send again') : undefined}
                onPress={() => {
                  setFixing({ id: item.id, kind: item.kind, lang: item.lang || getSettings().myLang, text: item.text });
                  setText(item.text);
                }}
                style={({ pressed }) => ({
                  maxWidth: '85%', backgroundColor: item.mine ? p.accent : p.card, borderColor: fixing?.id === item.id ? p.warm : p.line,
                  borderWidth: fixing?.id === item.id ? 2 : item.mine ? 0 : 1, borderRadius: 16, padding: 10,
                  opacity: replaced ? 0.55 : pressed ? 0.85 : 1,
                })}
              >
                {!item.mine ? <Text style={{ color: p.sub, fontSize: 11, marginBottom: 2 }}>{item.name}{item.kind === 'call' ? t(' · call') : ''}</Text> : null}
                {item.fixes ? (
                  <Text style={{ color: item.mine ? p.accentText : p.warm, fontSize: 11, fontWeight: '800', marginBottom: 2 }}>{t('Correction')}</Text>
                ) : null}
                <Text selectable={!canFix} style={{ color: item.mine ? p.accentText : p.text, fontSize: 16, lineHeight: 22, textDecorationLine: replaced ? 'line-through' : 'none' }}>{main}</Text>
                {replaced ? (
                  <Text style={{ color: item.mine ? p.accentText : p.sub, fontSize: 11, marginTop: 2 }}>{t('Replaced by a correction')}</Text>
                ) : null}
                {item.mine && item.pending ? (
                  <Text style={{ color: p.accentText, fontSize: 11, marginTop: 2, opacity: 0.85 }}>⏳ {t('Waiting for the connection…')}</Text>
                ) : null}
                {showOrig ? <Text selectable style={{ color: p.sub, fontSize: 13, marginTop: 4 }}>{item.text}</Text> : null}
                {item.mine && settings.showHeard && item.heard ? (
                  <View style={{ marginTop: 6, paddingTop: 6, borderTopWidth: 1, borderColor: p.accentText, opacity: 0.85 }}>
                    <Text selectable style={{ color: p.accentText, fontSize: 13, lineHeight: 18 }}>
                      <Text style={{ fontWeight: '800' }}>{t('They hear')}: </Text>{item.heard}
                    </Text>
                    {item.heardMeans ? (
                      <Text selectable style={{ color: p.accentText, fontSize: 13, lineHeight: 18, marginTop: 2, fontStyle: 'italic' }}>
                        <Text style={{ fontWeight: '800', fontStyle: 'normal' }}>{t('Means')}: </Text>{item.heardMeans}
                      </Text>
                    ) : null}
                  </View>
                ) : null}
                {!item.mine && item.translated ? (
                  <Text style={{ color: p.sub, fontSize: 10, marginTop: 4 }} onPress={() => speak(item.translated as string, settings.myLang)}>
                    {item.clonedVoice ? t('In their own voice (cloned) · tap to listen') : t('Translated · tap to listen')}
                  </Text>
                ) : null}
              </Pressable>
            </View>
          );
        }}
      />

      {fixing ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingTop: 8 }}>
          <Text style={{ flex: 1, color: p.warm, fontSize: 13 }} numberOfLines={1}>
            <Text style={{ fontWeight: '800' }}>{t('Correcting')}: </Text>{fixing.text}
          </Text>
          <Btn small kind="ghost" label={t('Cancel')} onPress={() => { setFixing(null); setText(''); }} />
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-end', padding: 12 }}>
        {/* in a call the microphone is already on: typing is for when speaking is not possible */}
        {!inCall ? (
          <Btn small kind={mic.listening ? 'warm' : 'ghost'} label={mic.listening ? t('Stop') : t('Mic')} onPress={() => (mic.listening ? mic.stop() : mic.start(settings.myLang))} />
        ) : null}
        <TextInput
          value={!inCall && mic.listening && partial ? (text ? text + ' ' : '') + partial : text}
          onChangeText={setText}
          placeholder={t('Message in your language')}
          placeholderTextColor={p.sub}
          multiline
          style={[styles.input, { flex: 1, color: p.text, borderColor: p.line, backgroundColor: p.card, maxHeight: 110 }]}
        />
        {/* typed during a call, it is spoken to them like anything I say */}
        <Btn
          label={t('Send')}
          disabled={!text.trim() || (!!fixing && text.trim() === fixing.text)}
          onPress={() => {
            // a correction goes out as the same kind, in the same language, as the line it replaces
            const sent = fixing ? post(fixing.kind, text, fixing.lang, fixing.id) : post(inCall ? 'call' : 'chat', text);
            if (sent) {
              setText('');
              setFixing(null);
            }
          }}
        />
      </View>
    </KeyboardAvoidingView>
  );
}

/** Their latest finished line, for the subtitle over the video: translated, and their own words. */
function lastHeard(list: ChatMessage[]) {
  const m = [...list].reverse().find((m) => !m.mine && !m.fixedBy && m.translated);
  return { subtitle: m?.translated, original: m?.text };
}
