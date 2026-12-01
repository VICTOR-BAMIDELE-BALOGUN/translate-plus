// Tells the user when one of their languages becomes fully private: speech, translation and
// voice all on the phone. Checked when the app opens, whenever it comes back to the front (a
// speech pack is installed in Android's own settings, outside the app) and after a translation
// model is downloaded in Settings.
import React, { useCallback, useEffect, useState } from 'react';
import { AppState, Platform, Text, View } from 'react-native';
import { Btn } from './ui';
import { usePalette } from '../theme';
import { getSettings, updateSettings, useSettings } from '../store';
import { langName } from '../languages';
import { deviceFacts, privateLanguages } from '../services/privacy';
import { newlyPrivate } from '../services/privacyCore';
import { t } from '../i18n/t';

export default function PrivateNotice() {
  const p = usePalette();
  const s = useSettings();
  const [fresh, setFresh] = useState<string[]>([]);

  const check = useCallback(async () => {
    if (Platform.OS === 'web') return;
    const now = privateLanguages(await deviceFacts());
    const before = getSettings().privateReady;
    const added = newlyPrivate(before, now);
    if (before === null || added.length || now.length !== before.length) updateSettings({ privateReady: now });
    if (added.length) setFresh((prev) => [...new Set([...prev, ...added])]);
  }, []);

  useEffect(() => {
    check();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') check();
    });
    return () => sub.remove();
  }, [check]);

  // a translation model was just downloaded or removed
  useEffect(() => {
    check();
  }, [s.offlineLanguages.join(','), check]);

  if (!fresh.length) return null;
  const names = fresh.map(langName).join(', ');
  return (
    <View
      accessibilityRole="alert"
      style={{ margin: 12, marginBottom: 0, padding: 12, borderRadius: 14, backgroundColor: p.cardAlt, borderWidth: 1, borderColor: p.ok }}
    >
      <Text style={{ color: p.text, fontWeight: '800', fontSize: 15 }}>{t('Now fully private: {names}', { names })}</Text>
      <Text style={{ color: p.sub, fontSize: 13, marginTop: 4, lineHeight: 18 }}>
        {t('Speech, translation and voice all work on this phone, with nothing sent online.')}
        {s.privateMode ? '' : ' ' + t('Turn on Private mode to use them that way.')}
      </Text>
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
        {!s.privateMode ? (
          <Btn small label={t('Turn on Private mode')} onPress={() => { updateSettings({ privateMode: true }); setFresh([]); }} />
        ) : null}
        <Btn small kind="ghost" label={t('OK')} onPress={() => setFresh([])} />
      </View>
    </View>
  );
}
