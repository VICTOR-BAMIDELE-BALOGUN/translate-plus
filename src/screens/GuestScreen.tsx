// What the other person sees when they open a shared call link in their browser.
// No install, no account: the link carries the room code, which is also the key.
import React, { useEffect, useRef, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, ScrollView, Text, TextInput, View } from 'react-native';
import { Btn, Card, ErrorText, Label, LangButton, styles } from '../components/ui';
import VoiceWave from '../components/VoiceWave';
import { usePalette } from '../theme';
import { newId, updateSettings, useSettings } from '../store';
import { RoomConnection, type RoomStatus, type Wire } from '../services/room';
import { translateHeard } from '../services/translator';
import { warmUp } from '../services/translate';
import { prefetchSpeech, speak, stopSpeaking } from '../services/tts';
import { CALL_PAUSE_MS, lookahead, partialSender } from '../services/lookahead';
import { useListener } from '../services/listen';
import { langName } from '../languages';
import type { Invite } from '../invite';
import { BUILTIN_PHRASES } from '../services/phonecall';
import { activeLang, t } from '../i18n/t';

// one-tap replies, the same ones the app offers in a call
const CALL_PHRASES = ['b-repeat', 'b-slow', 'b-wait', 'b-yes', 'b-no', 'b-ok', 'b-thanks'].map(
  (id) => BUILTIN_PHRASES.find((p) => p.id === id)!
);

type Line = { id: string; mine: boolean; original: string; shown: string };

export default function GuestScreen(props: { invite: Invite }) {
  const { invite } = props;
  const p = usePalette();
  const s = useSettings();
  const [joined, setJoined] = useState(false);
  const [status, setStatus] = useState<RoomStatus>('connecting');
  const [lines, setLines] = useState<Line[]>([]);
  const [partial, setPartial] = useState('');
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [hostHere, setHostHere] = useState(false);
  const conn = useRef<RoomConnection | null>(null);
  const list = useRef<FlatList<Line>>(null);
  // what they are saying right now, already translated
  const [live, setLive] = useState<string | null>(null);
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
    if (wire.text) registerOf.current[wire.from] = wire.reg;
    if (wire.kind === 'call-partial') {
      if (wire.text) ahead.partial(wire.from, wire.text, sourceOf(wire.lang), s.myLang);
      return;
    }
    if (wire.kind === 'call') ahead.partial(wire.from, null, '', '');
    if ((wire.kind !== 'chat' && wire.kind !== 'call') || !wire.text) return;
    const id = wire.id;
    push({ id, mine: false, original: wire.text, shown: '…' });
    try {
      const out = await translateHeard(wire.text, sourceOf(wire.lang), s.myLang, wire.reg);
      setLines((prev) => prev.map((l) => (l.id === id ? { ...l, shown: out.text } : l)));
      speak(out.text, s.myLang, { fast: true });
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
    const c = new RoomConnection(invite.code, { onStatus: setStatus, onMessage: (m) => receiveRef.current(m) });
    conn.current = c;
    return () => {
      c.send('call-leave');
      c.close();
      conn.current = null;
      ahead.stop();
      stopSpeaking();
    };
  }, [joined, invite.code]);

  const send = (body: string, lang = s.myLang) => {
    const clean = body.trim();
    if (!clean) return;
    const wire = conn.current?.send('call', clean, lang);
    if (!wire) {
      setError(t('Not connected yet — that was not sent. Try again in a moment.'));
      return;
    }
    setError(null);
    push({ id: wire.id, mine: true, original: clean, shown: clean });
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
        </Card>
        <Btn
          label={t('Join in {lang}', { lang: langName(s.myLang) })}
          onPress={() => {
            stopSpeaking();
            warmUp(s.myLang);
            setJoined(true);
          }}
        />
        <Text style={{ color: p.sub, fontSize: 11, marginTop: 16, textAlign: 'center' }}>
          {t('Messages are encrypted with the code in this link.')}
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
            {status === 'online' ? (hostHere ? t('Connected') : t('Connected · waiting for them')) : status === 'connecting' ? t('Connecting…') : t('Offline · retrying')}
          </Text>
        </View>
        {mic.listening ? <VoiceWave active size={22} style={{ marginVertical: -16, marginHorizontal: -10 }} /> : null}
        <Btn small kind={mic.listening ? 'warm' : 'primary'} label={mic.listening ? t('Stop mic') : t('Speak')} onPress={() => (mic.listening ? mic.stop() : mic.start(s.myLang))} />
      </View>

      {error || mic.error ? <View style={{ paddingHorizontal: 12 }}><ErrorText>{error || mic.error}</ErrorText></View> : null}

      <FlatList
        ref={list}
        data={lines}
        keyExtractor={(l) => l.id}
        style={{ flex: 1 }}
        contentContainerStyle={{ padding: 16 }}
        onContentSizeChange={() => list.current?.scrollToEnd({ animated: true })}
        ListEmptyComponent={
          <Text style={{ color: p.sub, textAlign: 'center', marginTop: 40, lineHeight: 22 }}>{t('Tap Speak and talk normally. What they say appears here in {lang}.', { lang: langName(s.myLang) })}</Text>
        }
        renderItem={({ item }) => (
          <View style={{ marginBottom: 16, alignItems: item.mine ? 'flex-end' : 'flex-start' }}>
            <Text style={{ color: item.mine ? p.accent : p.text, fontSize: 22, lineHeight: 30, fontWeight: '600' }}>{item.shown}</Text>
            {!item.mine && s.showOriginal && item.shown !== item.original ? (
              <Text style={{ color: p.sub, fontSize: 13, marginTop: 2 }}>{item.original}</Text>
            ) : null}
          </View>
        )}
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
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-end', padding: 12 }}>
        <TextInput
          value={text}
          onChangeText={setText}
          placeholder={t('Type in {lang}', { lang: langName(s.myLang) })}
          placeholderTextColor={p.sub}
          multiline
          style={[styles.input, { flex: 1, color: p.text, borderColor: p.line, backgroundColor: p.card, maxHeight: 100 }]}
        />
        <Btn label={t('Send')} disabled={!text.trim()} onPress={() => { send(text); setText(''); }} />
      </View>
    </KeyboardAvoidingView>
  );
}
