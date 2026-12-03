// Shown once, when the app is first opened: who is responsible, what happens to what is said, and
// where the full policy is (GDPR Art. 13 and NDPA s. 27: information at the time data is collected).
import React from 'react';
import { Linking, Text, View } from 'react-native';
import { Btn } from './ui';
import { usePalette } from '../theme';
import { updateSettings, useSettings } from '../store';
import { PUBLISHED_LINK_BASE } from '../invite';
import { t } from '../i18n/t';

export default function PrivacyNotice() {
  const p = usePalette();
  const s = useSettings();
  if (s.privacyNoticeSeen) return null;
  return (
    <View
      accessibilityRole="alert"
      style={{ margin: 12, marginBottom: 0, padding: 12, borderRadius: 14, backgroundColor: p.cardAlt, borderWidth: 1, borderColor: p.line }}
    >
      <Text style={{ color: p.text, fontWeight: '800', fontSize: 15 }}>{t('Your privacy')}</Text>
      <Text style={{ color: p.sub, fontSize: 13, marginTop: 4, lineHeight: 19 }}>
        {t('Translate+ is run by Global Gain Digital. Your chats and settings stay on this phone. To recognise, translate and speak, what is said passes through Google and other services under their own privacy policies; Translate+ keeps no copy, and call messages are end-to-end encrypted. Private mode keeps everything on the phone. You can export or delete your data in Settings > Data.')}
      </Text>
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
        <Btn small kind="ghost" label={t('Privacy policy')} onPress={() => Linking.openURL(PUBLISHED_LINK_BASE + '/privacy.html')} />
        <Btn small label={t('OK')} onPress={() => updateSettings({ privacyNoticeSeen: true })} />
      </View>
    </View>
  );
}
