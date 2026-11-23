// Live: translated subtitles in a floating window over every app.
// The sound comes from what the phone plays (videos, live streams, radio apps) or from the
// microphone (a TV, radio or speaker in the room).
import React, { useCallback, useEffect, useState } from 'react';
import { AppState, Pressable, ScrollView, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Btn, Card, Choice, Label, LangButton, surface, ToggleRow } from '../components/ui';
import { usePalette } from '../theme';
import { updateSettings, useSettings } from '../store';
import { LiveOverlay, startFloating } from '../services/floating';
import type { Recording } from '../../modules/live-overlay';
import { langName } from '../languages';
import { t } from '../i18n/t';

export default function LiveScreen() {
  const p = usePalette();
  const s = useSettings();
  const [running, setRunning] = useState(() => LiveOverlay.isRunning());
  const [note, setNote] = useState<string | null>(null);
  const supported = LiveOverlay.isSupported();
  // "Display over other apps" is switched on in Android's settings, so it is re-checked whenever
  // the person comes back to the app
  const [canFloat, setCanFloat] = useState(() => LiveOverlay.canDrawOverlays());
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'active') {
        setCanFloat(LiveOverlay.canDrawOverlays());
        setRunning(LiveOverlay.isRunning());
      }
    });
    return () => sub.remove();
  }, []);
  const device = s.liveSource === 'device';
  const to = s.liveTo ?? s.myLang;

  // past sessions, to listen to again or share
  const [recordings, setRecordings] = useState<Recording[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const loadRecordings = useCallback(() => {
    LiveOverlay.listRecordings().then(setRecordings).catch(() => setRecordings([]));
  }, []);
  useEffect(loadRecordings, [loadRecordings]);

  // choices made in the floating window are kept for next time
  useEffect(() => {
    const a = LiveOverlay.onTarget((e) => updateSettings({ liveTo: e.to }));
    const b = LiveOverlay.onOpacity((e) => updateSettings({ liveOpacity: e.opacity }));
    return () => {
      a.remove();
      b.remove();
    };
  }, []);

  const exportRecording = async (r: Recording, share: boolean) => {
    setBusy(r.id);
    try {
      const where = await LiveOverlay.exportRecording(r.id, share, t('Share the translation'));
      if (!share) setNote(t('Saved to {folder}.', { folder: where }));
    } catch (e) {
      setNote(t('Could not save the recording: {message}', { message: String((e as Error)?.message ?? e) }));
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    const sub = LiveOverlay.onState((e) => {
      setRunning(e.state === 'running');
      if (e.state === 'stopped') setTimeout(loadRecordings, 600);
      if (e.state === 'error') {
        setNote(
          e.message === 'language'
            ? t('{lang} is not available for live translation on this phone. Download it in Android Settings → Speech → On-device recognition.', { lang: s.liveFrom === 'auto' ? t('A language') : langName(s.liveFrom) })
            : t('Live translation stopped: {message}', { message: e.message ?? '' })
        );
      }
    });
    return () => sub.remove();
  }, [s.liveFrom, loadRecordings]);

  const start = async () => {
    setNote(null);
    const result = await startFloating(s.liveSource, s.liveFrom, to, p);
    if (result === 'started') setRunning(true);
    else if (result === 'needs-overlay') setNote(t('Allow "Display over other apps" for Translate+, then come back and tap Start again.'));
    else if (result === 'needs-mic') setNote(t('Microphone permission is needed. Allow it in Android settings.'));
    else if (result === 'declined') setNote(t('Capture was not allowed. Tap Start again and choose "Start" (pick the entire screen if asked).'));
    else setNote(t('Live translation in a floating window needs Android 13 or later.'));
  };

  return (
    <>
      <ScrollView contentContainerStyle={{ padding: 16, paddingTop: 4 }} keyboardShouldPersistTaps="handled">
        <Text accessibilityRole="header" style={{ color: p.text, fontSize: 28, fontWeight: '900', letterSpacing: -0.5, lineHeight: 34 }}>
          {t('Subtitles for anything you hear.')}
        </Text>
        <Text style={{ color: p.sub, fontSize: 15, marginTop: 6, marginBottom: 16, lineHeight: 21 }}>
          {t('Videos, live streams, radio and TV, translated in a floating window that stays on top while you use other apps.')}
        </Text>

        <Card>
          <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
            <LangButton allowAuto caption={t('They speak')} code={s.liveFrom} onChange={(c) => updateSettings({ liveFrom: c })} />
            <Ionicons name="arrow-forward" size={20} color={p.sub} />
            <LangButton caption={t('I read')} code={to} onChange={(c) => updateSettings({ liveTo: c })} />
          </View>
          {s.liveFrom === 'auto' ? (
            <Text style={{ color: p.sub, fontSize: 13, marginTop: 8, lineHeight: 18 }}>
              {t('The language is detected as it is spoken, and followed when it changes. You can change what it is translated into in the floating window too.')}
            </Text>
          ) : null}

          <View style={{ height: 14 }} />
          <Label>{t('Sound from')}</Label>
          <Choice
            value={s.liveSource}
            onChange={(v) => updateSettings({ liveSource: v })}
            options={[
              { value: 'device', label: t('This phone') },
              { value: 'mic', label: t('Microphone') },
            ]}
          />

          <Text style={{ color: p.sub, fontSize: 13, marginTop: 10, lineHeight: 19 }}>
            {device
              ? t('Everything the phone plays is translated, in every app. When Android asks, choose "Start".')
              : t('For a TV, radio or speaker in the room. The window floats over every app.')}
          </Text>

          <View style={{ height: 6 }} />
          <ToggleRow
            title={t('Keep the translation as audio')}
            hint={t('Read aloud by a native voice, to listen to or share later')}
            value={s.liveSaveAudio}
            onChange={(v) => updateSettings({ liveSaveAudio: v })}
          />

          <View style={{ height: 16 }} />
          {supported && !canFloat && !running ? (
            <View style={[surface(p, true), { padding: 14, marginBottom: 12, borderColor: p.warm, borderWidth: p.borderOn }]}>
              <Text style={{ color: p.text, fontSize: 15, fontWeight: '800' }}>{t('One-time step: let Translate+ float over other apps')}</Text>
              <Text style={{ color: p.sub, fontSize: 13, marginTop: 4, lineHeight: 19 }}>
                {t('Tap Allow, switch on "Allow display over other apps" (on Xiaomi: "Display pop-up windows"), then come back here.')}
              </Text>
              <Btn label={t('Allow')} onPress={() => LiveOverlay.openOverlaySettings()} style={{ marginTop: 10 }} />
            </View>
          ) : null}
          {running ? (
            <Btn kind="danger" label={t('Stop the floating window')} onPress={() => LiveOverlay.stop()} />
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('Start live subtitles')}
              disabled={!supported || !canFloat}
              onPress={start}
              style={({ pressed }) => ({
                minHeight: 58, borderRadius: Math.max(14, p.radius - 4), backgroundColor: p.accent,
                flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10,
                opacity: !supported || !canFloat ? 0.4 : pressed ? 0.85 : 1,
              })}
            >
              <Ionicons name="albums" size={22} color={p.accentText} />
              <Text style={{ color: p.accentText, fontSize: 17, fontWeight: '800' }}>
                {t('Start live subtitles')}
              </Text>
            </Pressable>
          )}
          {running ? (
            <Text style={{ color: p.ok, fontSize: 13, marginTop: 8 }}>
              {t('The floating window is on. Drag it up or down; ◐ sets how see-through it is, ⊟ shows the subtitles only, – shrinks it to a bubble.')}
            </Text>
          ) : null}
          {note ? <Text style={{ color: p.warm, fontSize: 13, marginTop: 8, lineHeight: 18 }}>{note}</Text> : null}
          {!supported ? (
            <Text style={{ color: p.sub, fontSize: 13, marginTop: 8 }}>{t('Live translation in a floating window needs Android 13 or later.')}</Text>
          ) : null}
        </Card>

        {recordings.length ? (
          <Card>
            <Label>{t('Translated sessions')}</Label>
            {recordings.map((r) => (
              <View key={r.id} style={{ paddingVertical: 10, borderBottomWidth: 1, borderColor: p.line }}>
                <Text style={{ color: p.text, fontSize: 15, fontWeight: '800' }}>
                  {new Date(r.started).toLocaleString()} · {clock(r.seconds)}
                </Text>
                <Text style={{ color: p.sub, fontSize: 13, marginTop: 2 }}>
                  {(r.from === 'auto' ? t('Detect language') : langName(r.from)) + ' → ' + langName(r.to)} ·{' '}
                  {r.audio ? t('{count} sentences, with audio', { count: r.lines }) : t('{count} sentences, text only', { count: r.lines })}
                </Text>
                <View style={{ flexDirection: 'row', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                  <Btn small label={t('Share')} disabled={busy === r.id} onPress={() => exportRecording(r, true)} />
                  <Btn small kind="ghost" label={t('Save to Downloads')} disabled={busy === r.id} onPress={() => exportRecording(r, false)} />
                  <Btn
                    small
                    kind="ghost"
                    label={t('Delete')}
                    onPress={() => LiveOverlay.deleteRecording(r.id).then(loadRecordings)}
                  />
                </View>
              </View>
            ))}
          </Card>
        ) : null}

        <Card>
          <Label>{t('Good to know')}</Label>
          <Text style={{ color: p.text, fontSize: 14, lineHeight: 21 }}>
            {t('• The first time, allow "Display over other apps", then "Start recording or casting?" — that is how Android lets an app hear what other apps play. Only the translation is kept, if you choose to keep it.\n• Netflix-style protected apps and phone or WhatsApp calls block this; use Microphone for those.\n• Recognition runs on the phone: if a language is missing, download it in Android Settings → Speech → On-device recognition.')}
          </Text>
        </Card>
      </ScrollView>

    </>
  );
}

/** 75 → "1:15", 3725 → "1:02:05" */
function clock(seconds: number) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor(seconds / 60) % 60;
  const sec = Math.floor(seconds % 60);
  const two = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(sec)}` : `${m}:${two(sec)}`;
}
