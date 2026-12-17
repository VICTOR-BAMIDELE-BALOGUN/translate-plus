// What the other person sees when they open a shared call link in their browser.
// No install, no account: the link carries the room code, which is also the key.
import React, { useEffect, useRef, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { Btn, Card, ErrorText, Label, LangButton, styles } from '../components/ui';
import VoiceWave from '../components/VoiceWave';
import { usePalette } from '../theme';
import { getState, newId, updateSettings, useSettings } from '../store';
import { RoomConnection, type RoomStatus, type Wire } from '../services/room';
import { translateHeard, type ContextLine } from '../services/translator';
import { warmUp } from '../services/translate';
import { playAudio, prefetchSpeech, speak, stopSpeaking, unlockWebAudio } from '../services/tts';
import { ClonedClips, clonedAudio } from '../services/myvoice';
import { arrivalTone } from '../services/chime';
import { CALL_PAUSE_MS, lookahead, partialSender } from '../services/lookahead';
import { canRecognise, useListener } from '../services/listen';
import { langName } from '../languages';
import { defaultLinkBase, type Invite } from '../invite';
import { BUILTIN_PHRASES, spokenCorrection } from '../services/phonecall';
import { activeLang, t } from '../i18n/t';
import { VideoCall } from '../services/videocall';
import VideoPane, { VideoRequest, speakOverVideo } from '../components/VideoPane';

// one-tap replies, the same ones the app offers in a call
const CALL_PHRASES = ['b-repeat', 'b-slow', 'b-wait', 'b-yes', 'b-no', 'b-ok', 'b-thanks'].map(
  (id) => BUILTIN_PHRASES.find((p) => p.id === id)!
);

// fixes: this line corrects an earlier one; fixedBy: a later line corrected this one
// pending: said while the connection was down, waiting to go out
// cloned: played in the speaker's own cloned voice
type Line = { id: string; mine: boolean; original: string; shown: string; lang?: string; fixes?: string; fixedBy?: string; pending?: boolean; cloned?: boolean };

export default function GuestScreen(props: { invite: Invite }) {
  const { invite } = props;
  const p = usePalette();
  const s = useSettings();
  const [joined, setJoined] = useState(false);
  const [status, setStatus] = useState<RoomStatus>('connecting');
  const [lines, setLines] = useState<Line[]>([]);
  const [partial, setPartial] = useState('');
  const [text, setText] = useState('');
  // one of my lines being corrected: its text is in the box, and Send replaces it
  const [fixing, setFixing] = useState<{ id: string; lang: string; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hostHere, setHostHere] = useState(false);
  const conn = useRef<RoomConnection | null>(null);
  const list = useRef<FlatList<Line>>(null);
  // what they are saying right now, already translated
  const [live, setLive] = useState<string | null>(null);
  // video next to the translated call; the browser asks for the camera when it opens
  const [, setVideoTick] = useState(0);
  const video = useRef<VideoCall | null>(null);
  // clips of their lines in their cloned voice (myvoice.ts)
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
  const ahead = useRef(
    lookahead({
      translate: (text, from, to, speaker) => translateHeard(text, from, to, registerOf.current[speaker]),
      prefetch: prefetchSpeech,
      onLive: (_from, translated) => setLive(translated),
    })
  ).current;
  // like the app: when they declare my own language, detect it instead, in case one of us picked wrong
  const sourceOf = (lang: string | undefined) => (lang && lang !== 'auto' && lang !== s.myLang ? lang : 'auto');

  // the link carries the language the inviter expects; offer it as the starting choice
  useEffect(() => {
    // and the page itself is shown in that language too
    if (invite.lang && invite.lang !== 'auto') updateSettings({ myLang: invite.lang, uiLang: invite.lang });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const push = (line: Line) => setLines((prev) => [...prev, line].slice(-120));

  const receive = async (wire: Wire) => {
    setHostHere(true);
    if (wire.kind === 'hello') conn.current?.send('here');
    if (wire.kind === 'rtc') {
      try {
        if (wire.text) video.current?.handle(JSON.parse(wire.text), wire.from);
      } catch {}
      return;
    }
    if (wire.kind === 'voice') {
      if (wire.ref) clips.arrive(wire.ref, wire.text ?? '', wire.lang ?? '');
      return;
    }
    if (wire.text) registerOf.current[wire.from] = wire.reg;
    if (wire.kind === 'call-partial') {
      if (wire.text) ahead.partial(wire.from, wire.text, sourceOf(wire.lang), s.myLang);
      return;
    }
    if (wire.kind === 'call') ahead.partial(wire.from, null, '', '');
    if ((wire.kind !== 'chat' && wire.kind !== 'call') || !wire.text) return;
    const id = wire.id;
    // a correction of something they said before: only their own lines can be corrected
    const fixes = wire.fix && lines.some((l) => l.id === wire.fix && !l.mine) ? wire.fix : undefined;
    push({ id, mine: false, original: wire.text, shown: '…', fixes });
    if (fixes) setLines((prev) => prev.map((l) => (l.id === fixes ? { ...l, fixedBy: id } : l)));
    try {
      // the app user pays for premium translation: their words go through Claude, with context
      const context: ContextLine[] = lines
        .filter((l) => !l.fixedBy)
        .slice(-6)
        .map((l) => ({ who: l.mine ? 'them' : 'me', text: l.original }));
      const out = await translateHeard(wire.text, sourceOf(wire.lang), s.myLang, wire.reg, false, wire.ai ? { context } : undefined);
      setLines((prev) => prev.map((l) => (l.id === id ? { ...l, shown: out.text } : l)));
      await arrivalTone();
      // a line that waited for their connection to come back is shown, not read aloud as news
      if (!wire.late) {
        // in their own cloned voice when they sent one (not for corrections, which say so first)
        const audio = wire.cv && !fixes ? await clonedAudio(clips, wire.id, s.myLang) : null;
        if (audio) setLines((prev) => prev.map((l) => (l.id === id ? { ...l, cloned: true } : l)));
        speakOverVideo(video.current, () => (audio ? playAudio(audio) : speak(spokenCorrection(out.text, s.myLang, !!fixes), s.myLang, { fast: true })));
      }
      setError(null);
    } catch (e) {
      setLines((prev) => prev.map((l) => (l.id === id ? { ...l, shown: wire.text as string } : l)));
      setError(e instanceof Error ? e.message : t('Could not translate that.'));
    }
  };
  const receiveRef = useRef(receive);
  receiveRef.current = receive;

  useEffect(() => {
    if (!joined) return;
    const c = new RoomConnection(invite.code, {
      onStatus: setStatus,
      onMessage: (m) => receiveRef.current(m),
      onSent: (id) => setLines((prev) => prev.map((l) => (l.id === id ? { ...l, pending: false } : l))),
    });
    c.setInCall(true);
    conn.current = c;
    return () => {
      video.current?.hangUp();
      c.send('call-leave');
      c.close();
      conn.current = null;
      ahead.stop();
      stopSpeaking();
    };
  }, [joined, invite.code]);

  const send = (body: string, lang = s.myLang, fixes?: string) => {
    const clean = body.trim();
    if (!clean) return false;
    const wire = conn.current?.send('call', clean, lang, fixes);
    if (!wire) {
      setError(t('Not connected yet — that was not sent. Try again in a moment.'));
      return false;
    }
    setError(null);
    push({ id: wire.id, mine: true, original: clean, shown: clean, lang, fixes, pending: !!conn.current?.isQueued(wire.id) });
    if (fixes) setLines((prev) => prev.map((l) => (l.id === fixes ? { ...l, fixedBy: wire.id } : l)));
    return true;
  };

  // my unfinished words go out too, so their phone can translate ahead
  const partials = useRef(partialSender((words) => conn.current?.send('call-partial', words, s.myLang))).current;

  const mic = useListener({
    commitAfter: s.quickSend ? CALL_PAUSE_MS : undefined,
    onPartial: (words) => {
      setPartial(words);
      partials.push(words);
    },
    onFinal: (t) => {
      setPartial('');
      partials.cancel();
      send(t);
    },
  });

  // muted on purpose: nothing they say is recognised or sent, and their microphone sends nothing over video
  const [muted, setMuted] = useState(false);
  const toggleMute = async () => {
    if (mic.listening) {
      setMuted(true);
      partials.cancel();
      setPartial('');
      mic.stop();
      video.current?.setMic(false);
      return;
    }
    const ok = await mic.start(s.myLang);
    if (ok) {
      setMuted(false);
      video.current?.setMic(true);
    }
  };

  if (!joined) {
    return (
      <ScrollView contentContainerStyle={{ padding: 20, flexGrow: 1, justifyContent: 'center' }}>
        <Text style={{ color: p.text, fontSize: 26, fontWeight: '900', marginBottom: 6 }}>{t('{name} wants to talk with you', { name: invite.name })}</Text>
        <Text style={{ color: p.sub, fontSize: 15, marginBottom: 20, lineHeight: 22 }}>
          {t('You each speak your own language. Nothing to install — this page does the translating.')}
        </Text>
        <Card>
          <Label>{t('Your language')}</Label>
          <View style={{ flexDirection: 'row' }}>
            <LangButton code={s.myLang} onChange={(c) => updateSettings({ myLang: c, uiLang: c })} />
          </View>
          <Text style={{ color: p.sub, fontSize: 12, marginTop: 10 }}>
            {t('Use headphones if you can, and allow the microphone when your browser asks.')}
          </Text>
          {/* in-app browsers (Facebook, Instagram…) and Firefox cannot recognise speech: say so before they join */}
          {!canRecognise() ? (
            <Text style={{ color: p.warm, fontSize: 13, marginTop: 10, lineHeight: 19 }}>
              {t('This browser cannot hear you, so you can type instead. To speak, open the link in Chrome (Android) or Safari (iPhone).')}
            </Text>
          ) : null}
        </Card>
        <Btn
          label={t('Join in {lang}', { lang: langName(s.myLang) })}
          onPress={() => {
            stopSpeaking();
            // this tap is what lets the browser play the translations and ask for the microphone
            unlockWebAudio();
            warmUp(s.myLang);
            setJoined(true);
            // joining a voice call means talking: start listening now instead of waiting for them to
            // find the Speak button (which they often did not, so nothing they said went through)
            if (canRecognise()) mic.start(s.myLang);
          }}
        />
        <Text style={{ color: p.sub, fontSize: 11, marginTop: 16, textAlign: 'center', lineHeight: 17 }}>
          {t('Messages are encrypted with the code in this link.')}{' '}
          {t('What you say is recognised by your browser and translated by online services under their own privacy policies; Translate+ keeps no copy. Translate+ is run by Global Gain Digital.')}{' '}
          <Text style={{ color: p.accent, textDecorationLine: 'underline' }} onPress={() => Linking.openURL(defaultLinkBase() + '/privacy.html')}>
            {t('Privacy policy')}
          </Text>
        </Text>
      </ScrollView>
    );
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={{ padding: 12, borderBottomWidth: 1, borderColor: p.line, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View style={{ flex: 1 }}>
          <Text style={{ color: p.text, fontSize: 17, fontWeight: '800' }}>{invite.name}</Text>
          <Text style={{ color: status === 'online' ? p.ok : p.warm, fontSize: 12 }}>
            {status === 'online' ? (hostHere ? t('Connected') : t('Connected · waiting for them')) : status === 'connecting' ? t('Reconnecting… what you say waits and is sent when it is back') : t('Offline · retrying')}
          </Text>
        </View>
        {video.current?.state === 'idle' && hostHere ? <Btn small kind="ghost" label={t('Video')} onPress={() => video.current?.ask()} /> : null}
        {mic.listening ? <VoiceWave active size={22} style={{ marginVertical: -16, marginHorizontal: -10 }} /> : null}
        <Btn small kind={mic.listening ? 'ghost' : 'warm'} label={mic.listening ? t('Mute') : t('Unmute')} onPress={toggleMute} />
      </View>

      {muted ? <Text style={{ color: p.warm, fontSize: 13, fontWeight: '700', paddingHorizontal: 12, paddingTop: 8 }}>{t('Muted: nothing you say is sent. You still hear them.')}</Text> : null}
      {error || mic.error ? <View style={{ paddingHorizontal: 12 }}><ErrorText>{error || mic.error}</ErrorText></View> : null}

      {video.current?.state === 'asked' ? (
        <VideoRequest
          name={invite.name}
          onAccept={() => video.current?.accept().catch(() => setError(t('Video needs the camera. Allow it when your browser asks.')))}
          onDecline={() => video.current?.decline()}
        />
      ) : null}
      {video.current?.declined ? <Text style={{ color: p.warm, fontSize: 13, paddingHorizontal: 12, paddingTop: 8 }}>{t('{name} declined video', { name: invite.name })}</Text> : null}
      {video.current ? (
        <VideoPane
          call={video.current}
          name={invite.name}
          live={live ?? undefined}
          {...(() => {
            const l = [...lines].reverse().find((l) => !l.mine && !l.fixedBy && l.shown !== '…');
            return { subtitle: l?.shown, original: l?.original };
          })()}
        />
      ) : null}

      <FlatList
        ref={list}
        data={lines}
        keyExtractor={(l) => l.id}
        style={{ flex: 1 }}
        contentContainerStyle={{ padding: 16 }}
        onContentSizeChange={() => list.current?.scrollToEnd({ animated: true })}
        ListEmptyComponent={
          <Text style={{ color: p.sub, textAlign: 'center', marginTop: 40, lineHeight: 22 }}>{t('Talk normally: your microphone is on. What they say appears here in {lang}.', { lang: langName(s.myLang) })}</Text>
        }
        renderItem={({ item }) => {
          const replaced = !!item.fixedBy;
          // my own lines can be tapped to correct them, until they have been corrected once
          const canFix = item.mine && !replaced;
          return (
            <Pressable
              disabled={!canFix}
              accessibilityRole={canFix ? 'button' : undefined}
              accessibilityHint={canFix ? t('Tap to correct and send again') : undefined}
              onPress={() => {
                setFixing({ id: item.id, lang: item.lang || s.myLang, text: item.original });
                setText(item.original);
              }}
              style={{ marginBottom: 16, alignItems: item.mine ? 'flex-end' : 'flex-start', opacity: replaced ? 0.5 : 1 }}
            >
              {item.fixes ? <Text style={{ color: p.warm, fontSize: 12, fontWeight: '800' }}>{t('Correction')}</Text> : null}
              {item.pending ? <Text style={{ color: p.sub, fontSize: 12 }}>⏳ {t('Waiting for the connection…')}</Text> : null}
              <Text style={{ color: item.mine ? p.accent : p.text, fontSize: 22, lineHeight: 30, fontWeight: '600', textDecorationLine: replaced ? 'line-through' : 'none', borderBottomWidth: fixing?.id === item.id ? 2 : 0, borderColor: p.warm }}>{item.shown}</Text>
              {replaced ? <Text style={{ color: p.sub, fontSize: 12 }}>{t('Replaced by a correction')}</Text> : null}
              {item.cloned ? (
                <Text style={{ color: p.sub, fontSize: 12 }}>
                  🔊 {t('In their own voice (cloned)')}{s.hearClonedVoices ? ' · ' : ''}
                  {s.hearClonedVoices ? (
                    <Text style={{ color: p.accent, textDecorationLine: 'underline' }} onPress={() => updateSettings({ hearClonedVoices: false })}>
                      {t('Turn off')}
                    </Text>
                  ) : null}
                </Text>
              ) : null}
              {!item.mine && s.showOriginal && item.shown !== item.original ? (
                <Text style={{ color: p.sub, fontSize: 13, marginTop: 2 }}>{item.original}</Text>
              ) : null}
            </Pressable>
          );
        }}
        ListFooterComponent={
          live || partial ? (
            <View>
              {live ? <Text style={{ color: p.text, fontSize: 20, lineHeight: 28, fontStyle: 'italic' }}>{live}…</Text> : null}
              {partial ? <Text style={{ color: p.sub, fontSize: 16, textAlign: 'right' }}>🎙 {partial}</Text> : null}
            </View>
          ) : undefined
        }
      />

      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 8, paddingHorizontal: 12, paddingTop: 8 }}>
        {CALL_PHRASES.map((phrase) => (
          <Btn
            key={phrase.id}
            small
            kind="ghost"
            label={t(phrase.label ?? phrase.text)}
            onPress={() => {
              // in the page's language when it is translated there, else in English
              const shown = t(phrase.text);
              send(shown, shown === phrase.text ? 'en' : activeLang());
            }}
          />
        ))}
      </ScrollView>
      {fixing ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingTop: 8 }}>
          <Text style={{ flex: 1, color: p.warm, fontSize: 13 }} numberOfLines={1}>
            <Text style={{ fontWeight: '800' }}>{t('Correcting')}: </Text>{fixing.text}
          </Text>
          <Btn small kind="ghost" label={t('Cancel')} onPress={() => { setFixing(null); setText(''); }} />
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-end', padding: 12 }}>
        <TextInput
          value={text}
          onChangeText={setText}
          placeholder={t('Type in {lang}', { lang: langName(s.myLang) })}
          placeholderTextColor={p.sub}
          multiline
          style={[styles.input, { flex: 1, color: p.text, borderColor: p.line, backgroundColor: p.card, maxHeight: 100 }]}
        />
        <Btn
          label={t('Send')}
          disabled={!text.trim() || (!!fixing && text.trim() === fixing.text)}
          onPress={() => {
            const sent = fixing ? send(text, fixing.lang, fixing.id) : send(text);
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
