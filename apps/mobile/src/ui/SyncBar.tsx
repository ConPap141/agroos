import { Link } from 'expo-router';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { useData } from '../lib/data';
import { formatDateTime, t } from '../lib/i18n';
import { colors, radius } from './theme';

/** Always shows whether the phone is up to date, and how many changes still wait to be sent. */
export function SyncBar() {
  const { sync, syncNow } = useData();
  const lines: { text: string; tone: 'warn' | 'danger' | 'info' }[] = [];
  if (sync.offline) lines.push({ text: t('sync.offline'), tone: 'info' });
  if (sync.pending > 0) lines.push({ text: `${sync.pending} ${t('sync.pending')}`, tone: 'warn' });
  if (sync.conflicts > 0) lines.push({ text: `${sync.conflicts} ${t('sync.conflicts')}`, tone: 'danger' });
  if (sync.photos > 0) lines.push({ text: `${sync.photos} ${t('sync.photos')}`, tone: 'warn' });
  if (sync.rejected > 0) lines.push({ text: `${sync.rejected} ${t('sync.rejected')}`, tone: 'danger' });

  return (
    <View style={styles.wrap}>
      <View style={styles.row}>
        <Text style={styles.last}>
          {sync.lastSyncAt ? `${t('sync.last')}: ${formatDateTime(sync.lastSyncAt)}` : t('sync.never')}
        </Text>
        <Pressable onPress={() => void syncNow()} disabled={sync.syncing} style={styles.button} accessibilityRole="button">
          {sync.syncing ? <ActivityIndicator size="small" color={colors.brand} /> : null}
          <Text style={styles.buttonText}>{sync.syncing ? t('sync.syncing') : t('sync.now')}</Text>
        </Pressable>
      </View>
      {sync.conflicts + sync.rejected + sync.photosFailed > 0 ? (
        <Link href="/issues" style={{ color: colors.brand, fontWeight: '700' }}>
          {t('sync.review')}
        </Link>
      ) : null}
      {lines.map((l) => (
        <Text key={l.text} style={[styles.note, { color: l.tone === 'danger' ? colors.danger : l.tone === 'warn' ? colors.warn : colors.info }]}>
          {l.text}
        </Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { backgroundColor: colors.card, borderRadius: radius, borderWidth: 1, borderColor: colors.border, padding: 12, gap: 6 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  last: { color: colors.muted, fontSize: 13, flexShrink: 1 },
  button: { flexDirection: 'row', gap: 6, alignItems: 'center', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, backgroundColor: colors.brandLight },
  buttonText: { color: colors.brand, fontWeight: '600' },
  note: { fontSize: 13, fontWeight: '500' },
});
