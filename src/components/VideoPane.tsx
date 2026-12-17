// The video part of a translated call: the other person large, me small in a corner, their words
// translated as subtitles over the picture and/or spoken, and the controls. Shared by the app and
// the call page.
import React, { useEffect, useState } from 'react';
import { AppState, Platform, Pressable, Text, View, useWindowDimensions } from 'react-native';
import { Btn } from './ui';
import { usePalette } from '../theme';
import { VideoView, setRemoteVolume } from '../services/rtc';
import type { VideoCall } from '../services/videocall';
import { allowRotation } from '../services/orientation';
import { stopSpeaking } from '../services/tts';
import { getSettings, updateSettings, useSettings, type Settings } from '../store';
import { t } from '../i18n/t';

// a video fills its box exactly; on the web a <video> otherwise keeps its own height and spills out
const FILL = { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%' } as const;

/** Their original voice while the translation speaks, when it is on: there, but under it. */
export const DUCKED_VOLUME = 0.2;

/**
 * Their real voice over video. By default only the translated voice is heard: their own voice is
 * silent, unless "Hear their real voice" is on. With subtitles only, nothing is spoken for them, so
 * their own voice is what carries the call.
 */
export function originalVolume(s: Pick<Settings, 'videoTranslation' | 'hearOriginalVoice'> = getSettings()): number {
  return s.videoTranslation === 'subtitles' || s.hearOriginalVoice ? 1 : 0;
}

const SUB_SIZE: Record<Settings['subtitleSize'], number> = { s: 15, m: 19, l: 25 };

// how many translations are speaking now (one can start before another ends)
let speaking = 0;
// their voice comes back after this even if the speech never says it finished
export const MAX_DUCK_MS = 15000;

/**
 * Speaks a translation during video, turning their original voice down while it plays, and
 * holding my microphone so the translation does not go back to them as an echo.
 * With "Subtitles" chosen nothing is spoken and their voice stays as it is.
 */
export async function speakOverVideo(call: VideoCall | null | undefined, play: () => Promise<void>) {
  const video = call && (call.state === 'live' || call.state === 'connecting');
  if (!video) return play();
  if (getSettings().videoTranslation === 'subtitles') return;
  const remote = call.remote;
  speaking++;
  if (remote) setRemoteVolume(remote, Math.min(originalVolume(), DUCKED_VOLUME));
  // echo protection: my microphone sends nothing over video while the translation plays (videocore.ts)
  const releaseMic = call.holdMic();
  try {
    await Promise.race([play(), new Promise((r) => setTimeout(r, MAX_DUCK_MS))]);
  } finally {
    releaseMic();
    speaking--;
    // back to its usual volume, unless the call or the stream changed meanwhile
    if (remote && speaking === 0 && call.remote === remote) setRemoteVolume(remote, originalVolume());
  }
}

export function VideoRequest(props: { name: string; onAccept: () => void; onDecline: () => void }) {
  const p = usePalette();
  return (
    <View accessibilityRole="alert" style={{ margin: 12, padding: 12, borderRadius: 14, backgroundColor: p.cardAlt, borderWidth: 1, borderColor: p.accent }}>
      <Text style={{ color: p.text, fontWeight: '800', fontSize: 15 }}>{t('{name} wants to turn on video', { name: props.name })}</Text>
      <Text style={{ color: p.sub, fontSize: 12, marginTop: 4, lineHeight: 17 }}>
        {t('Your camera turns on only if you accept. Video goes directly between your phones, encrypted, and is never recorded.')}
      </Text>
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
        <Btn small label={t('Accept')} onPress={props.onAccept} />
        <Btn small kind="ghost" label={t('Decline')} onPress={props.onDecline} />
      </View>
    </View>
  );
}

export default function VideoPane(props: { call: VideoCall; name: string; subtitle?: string; original?: string; live?: string }) {
  const p = usePalette();
  const s = useSettings();
  const { call } = props;
  const { height } = useWindowDimensions();
  const [full, setFull] = useState(false);
  const [options, setOptions] = useState(false);
  const active = call.state === 'connecting' || call.state === 'live';

  // their real voice: silent unless chosen, and under the translation while one speaks (speakOverVideo)
  useEffect(() => {
    if (call.remote && speaking === 0) setRemoteVolume(call.remote, originalVolume(s));
  }, [call.remote, s.hearOriginalVoice, s.videoTranslation]);

  // subtitles only: their own voice, never a translated one over it
  useEffect(() => {
    if (s.videoTranslation !== 'subtitles') return;
    stopSpeaking();
    speaking = 0;
    if (call.remote) setRemoteVolume(call.remote, 1);
  }, [s.videoTranslation, call.remote]);

  // data saver, also mid-call
  useEffect(() => {
    call.setSaver(s.videoDataSaver);
  }, [s.videoDataSaver, call]);

  // the app in the background: the camera rests (Android would freeze it anyway), saving battery
  useEffect(() => {
    if (Platform.OS === 'web') return;
    const sub = AppState.addEventListener('change', (state) => call.setAway(state !== 'active'));
    return () => sub.remove();
  }, [call]);

  // full screen may turn with the phone; leaving it, or the video ending, goes back to portrait
  useEffect(() => {
    allowRotation(full && active);
    return () => allowRotation(false);
  }, [full, active]);
  useEffect(() => {
    if (!active) setFull(false);
  }, [active]);

  if (call.state === 'asking') {
    return (
      <View style={{ margin: 12, padding: 12, borderRadius: 14, backgroundColor: p.cardAlt, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Text style={{ color: p.text, flex: 1 }}>{t('Asking {name} to turn on video…', { name: props.name })}</Text>
        <Btn small kind="ghost" label={t('Cancel')} onPress={() => call.hangUp()} />
      </View>
    );
  }
  if (!active) return null;

  const showSubs = s.videoTranslation !== 'voice';
  const caption = props.live || props.subtitle;
  const size = SUB_SIZE[s.subtitleSize] ?? SUB_SIZE.m;
  const box = full
    ? ({ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 20, elevation: 20 } as const)
    : { height: Math.min(300, Math.round(height * 0.4)) };

  return (
    <View style={[{ backgroundColor: '#000', overflow: 'hidden' }, box]}>
      {call.remote ? (
        <>
          <VideoView stream={call.remote} style={FILL} cover={!full} />
          {call.theirPause ? (
            <View style={[FILL, { backgroundColor: '#111', alignItems: 'center', justifyContent: 'center', padding: 24 }]}>
              <Text style={{ color: '#fff', textAlign: 'center', fontSize: 14, lineHeight: 20 }}>{theirPauseText(call.theirPause, props.name)}</Text>
            </View>
          ) : null}
        </>
      ) : (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ color: '#fff' }}>{t('Connecting video…')}</Text>
        </View>
      )}
      {call.local ? (
        <View style={{ position: 'absolute', top: 10, right: 10, width: full ? 110 : 92, height: full ? 148 : 124, borderRadius: 10, overflow: 'hidden', borderWidth: 1, borderColor: '#ffffff88', backgroundColor: '#222' }}>
          {call.cameraOn && !call.myPause ? (
            <VideoView stream={call.local} mirror style={FILL} />
          ) : (
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 4 }}>
              <Text style={{ color: '#fff', fontSize: 11, textAlign: 'center' }}>{call.cameraOn ? t('Weak connection') : t('Your camera is off')}</Text>
            </View>
          )}
        </View>
      ) : null}

      {/* their words, translated, over the picture: live while they speak, then the finished line */}
      {showSubs && caption ? (
        <View
          pointerEvents="none"
          style={[{ position: 'absolute', left: 10, right: 10, alignItems: 'center' }, s.subtitleTop ? { top: full ? 24 : 12, right: full ? 130 : 112 } : { bottom: 56 }]}
        >
          <View style={{ backgroundColor: '#000000b3', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8, maxWidth: '100%' }}>
            <Text
              style={{ color: '#fff', fontSize: size, lineHeight: Math.round(size * 1.3), fontWeight: '700', textAlign: 'center', fontStyle: props.live ? 'italic' : 'normal' }}
              numberOfLines={3}
            >
              {caption}
            </Text>
            {s.subtitleOriginal && !props.live && props.original && props.original !== caption ? (
              <Text style={{ color: '#ffffffcc', fontSize: Math.round(size * 0.7), textAlign: 'center', marginTop: 2 }} numberOfLines={2}>
                {props.original}
              </Text>
            ) : null}
          </View>
        </View>
      ) : null}

      {call.myPause === 'weak' ? (
        <View style={{ position: 'absolute', left: 10, right: full ? 130 : 112, top: 10, padding: 8, borderRadius: 10, backgroundColor: '#000000c0', gap: 6 }}>
          <Text style={{ color: '#fff', fontSize: 12, lineHeight: 16 }}>{t('Weak connection: your video is paused so your voice keeps going.')}</Text>
          <View style={{ flexDirection: 'row' }}>
            <Chip label={t('Try video again')} onPress={() => call.retryVideo()} />
          </View>
        </View>
      ) : null}

      {options ? <SubtitleOptions onClose={() => setOptions(false)} /> : null}

      <View style={{ position: 'absolute', left: 6, right: 6, bottom: 8, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 6 }}>
        <Control label={call.cameraOn ? t('Camera off') : t('Camera on')} onPress={() => call.setCamera(!call.cameraOn)} />
        <Control label={t('Switch camera')} onPress={() => call.switchCamera()} />
        <Control label={t('Subtitles')} active={options} onPress={() => setOptions(!options)} />
        <Control label={full ? t('Exit full screen') : t('Full screen')} onPress={() => setFull(!full)} />
        <Control label={t('End video')} danger onPress={() => call.hangUp()} />
      </View>
    </View>
  );
}

function theirPauseText(why: 'off' | 'weak' | 'away', name: string) {
  if (why === 'weak') return t('{name}’s video is paused because the connection is weak. You can still hear them.', { name });
  if (why === 'away') return t('{name} left the app for a moment. Their video comes back when they return.', { name });
  return t('{name} turned their camera off.', { name });
}

/** How their words reach me during video, and how subtitles look. Saved for next time. */
function SubtitleOptions(props: { onClose: () => void }) {
  const s = useSettings();
  return (
    <View style={{ position: 'absolute', left: 8, right: 8, top: 8, padding: 10, borderRadius: 12, backgroundColor: '#000000e0', gap: 8 }}>
      <Row label={t('Their words')}>
        <Chip label={t('Subtitles')} on={s.videoTranslation === 'subtitles'} onPress={() => updateSettings({ videoTranslation: 'subtitles' })} />
        <Chip label={t('Voice')} on={s.videoTranslation === 'voice'} onPress={() => updateSettings({ videoTranslation: 'voice' })} />
        <Chip label={t('Both')} on={s.videoTranslation === 'both'} onPress={() => updateSettings({ videoTranslation: 'both' })} />
      </Row>
      <Row label={t('Size')}>
        <Chip label="A" small on={s.subtitleSize === 's'} onPress={() => updateSettings({ subtitleSize: 's' })} />
        <Chip label="A" on={s.subtitleSize === 'm'} onPress={() => updateSettings({ subtitleSize: 'm' })} />
        <Chip label="A" large on={s.subtitleSize === 'l'} onPress={() => updateSettings({ subtitleSize: 'l' })} />
      </Row>
      <Row label={t('Position')}>
        <Chip label={t('Bottom')} on={!s.subtitleTop} onPress={() => updateSettings({ subtitleTop: false })} />
        <Chip label={t('Top')} on={s.subtitleTop} onPress={() => updateSettings({ subtitleTop: true })} />
      </Row>
      {s.videoTranslation !== 'subtitles' ? (
        <Row label="">
          <Chip label={t('Hear their real voice')} on={s.hearOriginalVoice} onPress={() => updateSettings({ hearOriginalVoice: !s.hearOriginalVoice })} />
        </Row>
      ) : null}
      <Row label={t('Data')}>
        <Chip label={t('Save data')} on={s.videoDataSaver} onPress={() => updateSettings({ videoDataSaver: !s.videoDataSaver })} />
      </Row>
      <Row label="">
        <Chip label={t('Their own words too')} on={s.subtitleOriginal} onPress={() => updateSettings({ subtitleOriginal: !s.subtitleOriginal })} />
        <Chip label={t('Done')} onPress={props.onClose} />
      </Row>
    </View>
  );
}

function Row(props: { label: string; children: React.ReactNode }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
      {props.label ? <Text style={{ color: '#ffffffb3', fontSize: 12, width: 78 }}>{props.label}</Text> : null}
      {props.children}
    </View>
  );
}

function Chip(props: { label: string; on?: boolean; onPress: () => void; small?: boolean; large?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: !!props.on }}
      onPress={props.onPress}
      style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, backgroundColor: props.on ? '#ffffff' : '#ffffff26' }}
    >
      <Text style={{ color: props.on ? '#000' : '#fff', fontWeight: '700', fontSize: props.small ? 11 : props.large ? 17 : 13 }}>{props.label}</Text>
    </Pressable>
  );
}

function Control(props: { label: string; onPress: () => void; danger?: boolean; active?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onPress}
      style={({ pressed }) => ({
        paddingHorizontal: 11, paddingVertical: 7, borderRadius: 999,
        backgroundColor: props.danger ? '#c62828' : props.active ? '#ffffff59' : '#ffffff26', opacity: pressed ? 0.75 : 1,
      })}
    >
      <Text style={{ color: '#fff', fontWeight: '700', fontSize: 12 }}>{props.label}</Text>
    </Pressable>
  );
}
