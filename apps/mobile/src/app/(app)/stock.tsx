import { Stack } from 'expo-router';
import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useData } from '../../lib/data';
import { t } from '../../lib/i18n';
import { SyncBar } from '../../ui/SyncBar';
import { colors, radius } from '../../ui/theme';

/** What is left of each product, as of the last sync. Receipts and counts are entered on the website. */
export default function Stock() {
  const { store, org, version } = useData();
  const [items, setItems] = useState<any[]>([]);
  useEffect(() => {
    if (!store || !org) return;
    void store.listRecords(org.id, 'stock').then((all) =>
      setItems(all.filter((s) => s.status === 'active').sort((a, b) => Number(b.low) - Number(a.low) || String(a.name).localeCompare(String(b.name), 'el'))),
    );
  }, [store, org, version]);
  return (
    <ScrollView contentContainerStyle={styles.body}>
      <Stack.Screen options={{ title: t('stock.title') }} />
      <SyncBar />
      <Text style={styles.muted}>{t('stock.asOf')}</Text>
      {items.length === 0 ? <Text style={styles.muted}>{t('stock.empty')}</Text> : null}
      {items.map((s) => (
        <View key={s.id} style={[styles.card, s.low && { borderColor: colors.warn }]}>
          <Text style={styles.title}>{s.name}</Text>
          <Text style={[styles.qty, s.negative && { color: colors.danger }]}>{s.balance} {s.unit}</Text>
          {s.negative ? <Text style={{ color: colors.danger }}>{t('stock.negative')}</Text> : s.low ? <Text style={{ color: colors.warn }}>{t('stock.low')}{s.lowStockThreshold != null ? ` (≤ ${s.lowStockThreshold} ${s.unit})` : ''}</Text> : null}
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, gap: 12 },
  card: { backgroundColor: colors.card, borderRadius: radius, borderWidth: 1, borderColor: colors.border, padding: 14, gap: 4 },
  title: { fontSize: 16, fontWeight: '600', color: colors.text },
  qty: { fontSize: 20, fontWeight: '700', color: colors.brand },
  muted: { color: colors.muted, textAlign: 'center' },
});
