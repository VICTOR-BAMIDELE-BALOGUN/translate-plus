// Settings > Private mode: the switch, and for each language what works on the phone and what is
// still missing, with a download button where the app can fetch it itself.
import React, { useCallback, useEffect, useState } from 'react';
import { Alert, AppState, Platform, Text, View } from 'react-native';
import { Btn, Card, ErrorText, Label, ToggleRow } from './ui';
import { usePalette } from '../theme';
import { updateSettings, useSettings } from '../store';
import { LANGUAGES, langName } from '../languages';
import { canRecogniseOffline, coverage, deviceFacts } from '../services/privacy';
import { downloadOfflineModel } from '../services/offline';
import type { Coverage, DeviceFacts, Part } from '../services/privacyCore';
import { t } from '../i18n/t';

export default function PrivateCard() {
  const p = usePalette();
  const s = useSettings();
  const [facts, setFacts] = useState<DeviceFacts | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    deviceFacts().then(setFacts).catch(() => {});
  }, []);

  useEffect(() => {
    refresh();
    // speech packs and voices are installed in Android's own settings: look again on return
    const sub = AppState.addEventListener('change', (state) => state === 'active' && refresh());
    return () => sub.remove();
  }, [refresh, s.offlineLanguages.join(',')]);

  if (Platform.OS === 'web') {
    return (
      <Card>
        <Label>{t('Private mode')}</Label>
        <Text style={{ color: p.sub, fontSize: 13, lineHeight: 19 }}>{t('Private mode needs the Translate+ app: a browser cannot translate or recognise speech on its own.')}</Text>
      </Card>
    );
  }

  const download = async (code: string) => {
    setBusy(code);
    setError(null);
    try {
      await downloadOfflineModel(code);
      // translation on the phone goes through English, so it is always fetched too
      const next = [...new Set([...s.offlineLanguages, code, 'en'])];
      if (code !== 'en' && !s.offlineLanguages.includes('en')) await downloadOfflineModel('en');
      updateSettings({ offlineLanguages: next });
    } catch (e) {
      setError(e instanceof Error ? e.message : t('Download failed. Check your connection.'));
    } finally {
      setBusy(null);
    }
  };

  const inPlay = [...new Set([s.myLang, s.targetLang])];
  const codes = showAll ? [...inPlay, ...LANGUAGES.map((l) => l.code).filter((c) => !inPlay.includes(c))] : inPlay;

  const part = (label: string, value: Part, fix?: React.ReactNode) => (
    <Text style={{ color: value === 'ready' ? p.ok : value === 'missing' ? p.warm : p.sub, fontSize: 12, lineHeight: 18 }}>
      {value === 'ready' ? '✓ ' : value === 'missing' ? '○ ' : '✕ '}
      {label}
      {fix}
    </Text>
  );

  const row = (code: string, c: Coverage) => (
    <View key={code} style={{ paddingVertical: 8, borderTopWidth: 1, borderColor: p.line }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Text style={{ flex: 1, color: p.text, fontWeight: '700', fontSize: 15 }}>{langName(code)}</Text>
        <Text style={{ color: c.private ? p.ok : p.sub, fontWeight: '700', fontSize: 12 }}>{c.private ? t('Fully private') : t('Needs the internet')}</Text>
      </View>
      {!c.private ? (
        <View style={{ marginTop: 4 }}>
          {part(t('Translation'), c.translation, c.translation === 'missing' ? ' · ' + t('download it below') : c.translation === 'unsupported' ? ' · ' + t('no offline model for this language yet') : '')}
          {part(t('Speech recognition'), c.speech, c.speech === 'missing' ? ' · ' + t('Android Settings → Speech → On-device recognition') : c.speech === 'unsupported' ? ' · ' + t('needs Android 13 or newer') : '')}
          {part(t('Voice'), c.voice, c.voice === 'missing' ? ' · ' + t('Android Settings → Text-to-speech → install voice data') : '')}
          {c.translation === 'missing' ? (
            <Btn
              small
              kind="ghost"
              style={{ alignSelf: 'flex-start', marginTop: 6 }}
              label={busy === code ? t('downloading…') : t('Download translation (about 30 MB)')}
              disabled={!!busy}
              onPress={() => download(code)}
            />
          ) : null}
        </View>
      ) : null}
    </View>
  );

  return (
    <Card>
      <Label>{t('Private mode')}</Label>
      <ToggleRow
        title={t('Keep everything on this phone')}
        hint={t('Speech is recognised, translated and spoken on the phone itself, with nothing sent to any online service. Calls still pass through the relay, end-to-end encrypted. Translations are a little less polished than online, and the person you call should use the app too: a browser translates online.')}
        value={s.privateMode}
        onChange={(v) => {
          updateSettings({ privateMode: v });
          if (v && !canRecogniseOffline) {
            Alert.alert(t('Private mode'), t('This phone needs Android 13 or newer to recognise speech without the internet, so speech may still be sent to Google. Translation and voice stay on the phone.'));
          }
        }}
      />
      <Text style={{ color: p.sub, fontSize: 12, marginTop: 6, marginBottom: 4, lineHeight: 18 }}>
        {t('You will be told when another language becomes fully private.')}
      </Text>
      {facts ? codes.map((code) => row(code, coverage(code, facts))) : null}
      <ErrorText>{error}</ErrorText>
      <Btn
        small
        kind="ghost"
        style={{ alignSelf: 'flex-start', marginTop: 6 }}
        label={showAll ? t('Show fewer') : t('Show all {length} languages', { length: LANGUAGES.length })}
        onPress={() => setShowAll(!showAll)}
      />
    </Card>
  );
}
