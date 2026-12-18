import { Link } from 'expo-router';
import { useEffect, useState } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { useData } from '../../lib/data';
import { t } from '../../lib/i18n';
import { SyncBar } from '../../ui/SyncBar';
import { colors, radius } from '../../ui/theme';

interface Row {
  id: string;
  name: string;
  farmName: string;
  areaM2: number;
  trees: number;
}

export default function ParcelsScreen() {
  const { store, org, noOrg, version } = useData();
  const [rows, setRows] = useState<Row[] | null>(null);

  useEffect(() => {
    if (!store || !org) return;
    let alive = true;
    (async () => {
      const parcels = (await store.listRecords(org.id, 'parcels')).filter((p) => p.status === 'active');
      const out: Row[] = [];
      for (const p of parcels) {
        out.push({ id: p.id, name: p.name, farmName: p.farmName, areaM2: Number(p.areaM2), trees: await store.countByEntity(org.id, 'plants', p.id) });
      }
      out.sort((a, b) => a.name.localeCompare(b.name, 'el'));
      if (alive) setRows(out);
    })();
    return () => {
      alive = false;
    };
  }, [store, org, version]);

  return (
    <FlatList
      contentContainerStyle={styles.list}
      data={rows ?? []}
      keyExtractor={(r) => r.id}
      ListHeaderComponent={
        <View style={{ gap: 10, marginBottom: 6 }}>
          <SyncBar />
          {org ? <Text style={styles.org}>{org.name}</Text> : null}
          {noOrg ? <Text style={styles.empty}>{t('common.noOrg')}</Text> : null}
        </View>
      }
      ListEmptyComponent={rows && rows.length === 0 && !noOrg ? <Text style={styles.empty}>{t('parcels.empty')}</Text> : undefined}
      renderItem={({ item }) => (
        <Link href={{ pathname: '/parcel/[id]', params: { id: item.id } }} style={styles.card}>
          <View>
            <Text style={styles.name}>{item.name}</Text>
            <Text style={styles.meta}>
              {item.farmName} · {(item.areaM2 / 1000).toFixed(1)} {t('parcels.stremma')} · {item.trees} {t('parcels.trees')}
            </Text>
          </View>
        </Link>
      )}
    />
  );
}

const styles = StyleSheet.create({
  list: { padding: 16, gap: 10 },
  org: { color: colors.muted, fontSize: 13 },
  card: { backgroundColor: colors.card, borderRadius: radius, borderWidth: 1, borderColor: colors.border, padding: 16 },
  name: { fontSize: 17, fontWeight: '600', color: colors.text },
  meta: { color: colors.muted, marginTop: 4 },
  empty: { color: colors.muted, textAlign: 'center', marginTop: 24 },
});
