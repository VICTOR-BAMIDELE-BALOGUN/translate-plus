// The home screen: a translated call is the main thing the app does. Pick the two languages,
// start a call and send the link; or join one; talk face to face on one phone; or caption a
// WhatsApp / phone call.
import React, { useState } from 'react';
import { Alert, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Btn, Card, ErrorText, Label, LangButton, styles, surface } from '../components/ui';
import { usePalette } from '../theme';
import { addRoom, removeRoom, updateSettings, useStore, type Room } from '../store';
import { formatCode, generateCode, isValidCode } from '../services/codec';
import { warmUp } from '../services/translator';
import InviteSheet from '../components/InviteSheet';
import { langName } from '../languages';
import { activeLang, t } from '../i18n/t';

/** How a conversation opens: just open it, start a translated call, or a call with video. */
export type StartMode = false | true | 'video';

export default function CallScreen(props: { onOpen: (room: Room, start: StartMode) => void; onCaptions: () => void; onFace: () => void }) {
  const p = usePalette();
  const { settings: s, rooms, messages } = useStore();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [inviting, setInviting] = useState<Room | null>(null);
  // the new call starts with video once the invite is sent
  const [withVideo, setWithVideo] = useState(false);
  const start = (video = false) => {
    setWithVideo(video);
    // open the translation and voice connections now, so the first sentence is quick
    warmUp(s.myLang);
    const room: Room = { code: generateCode(), name: t('Call in {lang}', { lang: langName(s.targetLang) }), createdAt: Date.now() };
    addRoom(room);
    setError(null);
    setInviting(room);
  };

  const join = () => {
    if (!isValidCode(code)) {
      setError(t('That code looks too short. Paste the full code you were sent.'));
      return;
    }
    const room: Room = { code: formatCode(code), name: t('Call'), createdAt: Date.now() };
    addRoom(room);
    setCode('');
    setError(null);
    warmUp(s.myLang);
    props.onOpen(room, true);
  };

  const swap = () => updateSettings({ myLang: s.targetLang, targetLang: s.myLang });
  // the app's own words can follow the language I speak
  const appInMyLang = activeLang() === s.myLang.split('-')[0] || activeLang() === s.myLang;

  return (
    <>
      <InviteSheet
        room={inviting}
        onClose={() => {
          const room = inviting;
          setInviting(null);
          if (room) props.onOpen(room, withVideo ? 'video' : true);
        }}
      />
      <ScrollView contentContainerStyle={{ padding: 16, paddingTop: 4 }} keyboardShouldPersistTaps="handled">
        <Text accessibilityRole="header" style={{ color: p.text, fontSize: 28, fontWeight: '900', letterSpacing: -0.5, lineHeight: 34 }}>
          {t('Talk to anyone, in their language.')}
        </Text>
        <Text style={{ color: p.sub, fontSize: 15, marginTop: 6, marginBottom: 16, lineHeight: 21 }}>
          {t('You speak {mine}, they hear {theirs}. They answer in {theirs}, you hear {mine}. They only need the link.', {
            mine: langName(s.myLang),
            theirs: langName(s.targetLang),
          })}
        </Text>

        <Card>
          <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
            <LangButton caption={t('I speak')} code={s.myLang} onChange={(c) => updateSettings({ myLang: c })} />
            <Btn small kind="ghost" label="⇄" onPress={swap} />
            <LangButton caption={t('They speak')} code={s.targetLang} onChange={(c) => updateSettings({ targetLang: c })} />
          </View>
          {!appInMyLang ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => updateSettings({ uiLang: s.myLang })}
              style={({ pressed }) => ({ marginTop: 10, paddingVertical: 8, opacity: pressed ? 0.7 : 1 })}
            >
              <Text style={{ color: p.accent, fontSize: 14, fontWeight: '700' }}>
                {t('Show Translate+ in {lang}', { lang: langName(s.myLang) })} ›
              </Text>
            </Pressable>
          ) : null}

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('Start a translated call')}
            onPress={() => start()}
            style={({ pressed }) => [
              {
                marginTop: 12, minHeight: 58, borderRadius: Math.max(14, p.radius - 4), backgroundColor: p.accent,
                flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, opacity: pressed ? 0.85 : 1,
              },
              p.shadow !== 'none' ? ({ boxShadow: `0px 6px 18px ${p.glowA}` } as object) : null,
            ]}
          >
            <Ionicons name="call" size={22} color={p.accentText} />
            <Text style={{ color: p.accentText, fontSize: 17, fontWeight: '800' }}>{t('Start a translated call')}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('Start a video call')}
            onPress={() => start(true)}
            style={({ pressed }) => ({
              marginTop: 8, minHeight: 48, borderRadius: Math.max(14, p.radius - 4), borderWidth: 1, borderColor: p.accent,
              flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, opacity: pressed ? 0.75 : 1,
            })}
          >
            <Ionicons name="videocam" size={20} color={p.accent} />
            <Text style={{ color: p.accent, fontSize: 15, fontWeight: '800' }}>{t('Start a video call')}</Text>
          </Pressable>
          <Text style={{ color: p.sub, fontSize: 12, marginTop: 8, lineHeight: 17 }}>
            {t('You get a link to send by WhatsApp, SMS or email. It opens in their browser — no app, no account. Calls are end-to-end encrypted.')}
          </Text>
        </Card>

        <Card>
          <Label>{t('Join a call')}</Label>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <TextInput
              value={code}
              onChangeText={setCode}
              autoCapitalize="characters"
              autoCorrect={false}
              accessibilityLabel={t('Invite code')}
              placeholder={t('XXXX-XXXX-XXXX-XXXX')}
              placeholderTextColor={p.sub}
              style={[styles.input, { flex: 1, color: p.text, borderColor: p.line, backgroundColor: p.cardAlt }]}
            />
            <Btn kind="ghost" label={t('Join')} onPress={join} disabled={!code.trim()} />
          </View>
          <ErrorText>{error}</ErrorText>
        </Card>

        <Card>
          <Label>{t('Face to face')}</Label>
          <Text style={{ color: p.text, fontSize: 14, lineHeight: 20, marginBottom: 10 }}>
            {t('Same room, one phone: put it between you. Each of you speaks, and the other reads and hears it in their language.')}
          </Text>
          <Btn kind="ghost" label={t('Talk face to face')} onPress={props.onFace} />
        </Card>

        <Card>
          <Label>{t('On a WhatsApp or phone call?')}</Label>
          <Text style={{ color: p.text, fontSize: 14, lineHeight: 20, marginBottom: 10 }}>
            {t('Put the call on speaker: Translate+ shows what they say in {mine}, and speaks your typed replies in {theirs}.', {
              mine: langName(s.myLang),
              theirs: langName(s.targetLang),
            })}
          </Text>
          <Btn kind="ghost" label={t('Open live captions')} onPress={props.onCaptions} />
        </Card>

        {rooms.length ? (
          <>
            <Text style={{ color: p.sub, fontSize: 12, fontWeight: '700', letterSpacing: 0.9, textTransform: 'uppercase', marginTop: 4, marginBottom: 8 }}>
              {t('Calls and chats')}
            </Text>
            {rooms.map((room) => {
              const last = (messages[room.code] ?? []).slice(-1)[0];
              return (
                <View key={room.code} style={[surface(p), { flexDirection: 'row', alignItems: 'center', marginBottom: 8, overflow: 'hidden' }]}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('Open the conversation with {name}', { name: room.name })}
                    accessibilityHint={t('Long-press to delete')}
                    onPress={() => props.onOpen(room, false)}
                    onLongPress={() =>
                      Alert.alert(room.name, t('Delete this conversation from this phone?'), [
                        { text: t('Cancel'), style: 'cancel' },
                        { text: t('Delete'), style: 'destructive', onPress: () => removeRoom(room.code) },
                      ])
                    }
                    style={({ pressed }) => ({ flex: 1, padding: 14, minHeight: 60, justifyContent: 'center', opacity: pressed ? 0.75 : 1 })}
                  >
                    <Text style={{ color: p.text, fontSize: 16, fontWeight: '700' }} numberOfLines={1}>{room.name}</Text>
                    <Text style={{ color: p.sub, fontSize: 13, marginTop: 2 }} numberOfLines={1}>
                      {last ? (last.mine ? t('You: ') : '') + (last.translated || last.text) : t('No messages yet · long-press to delete')}
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('Video call {name}', { name: room.name })}
                    onPress={() => {
                      warmUp(s.myLang);
                      props.onOpen(room, 'video');
                    }}
                    style={({ pressed }) => ({
                      width: 48, height: 48, marginRight: 8, borderRadius: 24, alignItems: 'center', justifyContent: 'center',
                      borderWidth: 1, borderColor: p.accent, opacity: pressed ? 0.75 : 1,
                    })}
                  >
                    <Ionicons name="videocam" size={22} color={p.accent} />
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('Call {name} again', { name: room.name })}
                    onPress={() => {
                      warmUp(s.myLang);
                      props.onOpen(room, true);
                    }}
                    style={({ pressed }) => ({
                      width: 48, height: 48, marginRight: 10, borderRadius: 24, alignItems: 'center', justifyContent: 'center',
                      backgroundColor: p.accent, opacity: pressed ? 0.8 : 1,
                    })}
                  >
                    <Ionicons name="call" size={22} color={p.accentText} />
                  </Pressable>
                </View>
              );
            })}
          </>
        ) : null}
      </ScrollView>
    </>
  );
}
