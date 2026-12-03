// The video part of a translated call: the other person large, me small in a corner, their latest
// translation as a subtitle over the picture, and the controls. Shared by the app and the call page.
import React, { useEffect } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Btn } from './ui';
import { usePalette } from '../theme';
import { VideoView, setRemoteVolume } from '../services/rtc';
import type { VideoCall } from '../services/videocall';
import { t } from '../i18n/t';

/** Their original voice under the translation: quiet enough for the translated voice to be clear. */
export const ORIGINAL_VOICE_VOLUME = 0.35;

// a video fills its box exactly; on the web a <video> otherwise keeps its own height and spills out
const FILL = { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%' } as const;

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

export default function VideoPane(props: { call: VideoCall; name: string; subtitle?: string; live?: string }) {
  const p = usePalette();
  const { call } = props;

  useEffect(() => {
    if (call.remote) setRemoteVolume(call.remote, ORIGINAL_VOICE_VOLUME);
  }, [call.remote]);

  if (call.state === 'asking') {
    return (
      <View style={{ margin: 12, padding: 12, borderRadius: 14, backgroundColor: p.cardAlt, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Text style={{ color: p.text, flex: 1 }}>{t('Asking {name} to turn on video…', { name: props.name })}</Text>
        <Btn small kind="ghost" label={t('Cancel')} onPress={() => call.hangUp()} />
      </View>
    );
  }
  if (call.state !== 'connecting' && call.state !== 'live') return null;

  const caption = props.live || props.subtitle;
  return (
    <View style={{ height: 300, backgroundColor: '#000', overflow: 'hidden' }}>
      {call.remote ? (
        <VideoView stream={call.remote} style={FILL} />
      ) : (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ color: '#fff' }}>{t('Connecting video…')}</Text>
        </View>
      )}
      {call.local ? (
        <View style={{ position: 'absolute', top: 10, right: 10, width: 92, height: 124, borderRadius: 10, overflow: 'hidden', borderWidth: 1, borderColor: '#ffffff88', backgroundColor: '#222' }}>
          {call.cameraOn ? (
            <VideoView stream={call.local} mirror style={FILL} />
          ) : (
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
              <Text style={{ color: '#fff', fontSize: 11, textAlign: 'center' }}>{t('Your camera is off')}</Text>
            </View>
          )}
        </View>
      ) : null}
      {/* their words, translated, over the picture: live while they speak, then the finished line */}
      {caption ? (
        <View style={{ position: 'absolute', left: 10, right: 10, bottom: 56, alignItems: 'center' }}>
          <Text
            style={{
              color: '#fff', fontSize: 18, lineHeight: 24, fontWeight: '700', textAlign: 'center',
              backgroundColor: '#000000aa', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8,
              fontStyle: props.live ? 'italic' : 'normal',
            }}
            numberOfLines={3}
          >
            {caption}
          </Text>
        </View>
      ) : null}
      <View style={{ position: 'absolute', left: 0, right: 0, bottom: 8, flexDirection: 'row', justifyContent: 'center', gap: 10 }}>
        <Control label={call.cameraOn ? t('Camera off') : t('Camera on')} onPress={() => call.setCamera(!call.cameraOn)} />
        <Control label={t('Switch camera')} onPress={() => call.switchCamera()} />
        <Control label={t('End video')} danger onPress={() => call.hangUp()} />
      </View>
    </View>
  );
}

function Control(props: { label: string; onPress: () => void; danger?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onPress}
      style={({ pressed }) => ({
        paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999,
        backgroundColor: props.danger ? '#c62828' : '#ffffff26', opacity: pressed ? 0.75 : 1,
      })}
    >
      <Text style={{ color: '#fff', fontWeight: '700', fontSize: 13 }}>{props.label}</Text>
    </Pressable>
  );
}
