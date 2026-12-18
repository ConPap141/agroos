import Constants from 'expo-constants';
import { useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useData } from '../../lib/data';
import { t } from '../../lib/i18n';
import { useSession } from '../../lib/session';
import { SyncBar } from '../../ui/SyncBar';
import { colors, radius } from '../../ui/theme';

export default function Settings() {
  const { session, signOut } = useSession();
  const { org, sync, wipe } = useData();
  const [busy, setBusy] = useState(false);

  async function leave() {
    setBusy(true);
    await wipe();
    await signOut();
  }

  function confirmLogout() {
    const unsent = sync.pending + sync.conflicts;
    if (unsent === 0) return void leave();
    // Never lose the person's work without telling them.
    Alert.alert(t('settings.logout'), t('settings.logoutWarn'), [
      { text: t('settings.cancel'), style: 'cancel' },
      { text: t('settings.logoutAnyway'), style: 'destructive', onPress: () => void leave() },
    ]);
  }

  return (
    <ScrollView contentContainerStyle={styles.body}>
      <SyncBar />
      <View style={styles.card}>
        <Text style={styles.label}>{t('settings.account')}</Text>
        <Text style={styles.value}>{session?.user.email}</Text>
        <Text style={[styles.label, { marginTop: 10 }]}>{t('settings.org')}</Text>
        <Text style={styles.value}>{org?.name ?? '–'}</Text>
        <Text style={[styles.label, { marginTop: 10 }]}>{t('settings.version')}</Text>
        <Text style={styles.value}>{Constants.expoConfig?.version ?? ''}</Text>
      </View>
      <Pressable onPress={confirmLogout} disabled={busy} style={[styles.button, busy && { opacity: 0.5 }]} accessibilityRole="button">
        <Text style={styles.buttonText}>{t('settings.logout')}</Text>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, gap: 14 },
  card: { backgroundColor: colors.card, borderRadius: radius, borderWidth: 1, borderColor: colors.border, padding: 16 },
  label: { color: colors.muted, fontSize: 13 },
  value: { color: colors.text, fontSize: 16, fontWeight: '500' },
  button: { borderWidth: 1, borderColor: colors.danger, borderRadius: radius, paddingVertical: 14, alignItems: 'center' },
  buttonText: { color: colors.danger, fontWeight: '700' },
});
