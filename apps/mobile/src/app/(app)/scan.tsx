import { CameraView, useCameraPermissions } from 'expo-camera';
import { Stack, useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { parseQrToken } from '../../core/builders';
import { useData } from '../../lib/data';
import { t } from '../../lib/i18n';
import { Button, Notice } from '../../ui/form';
import { colors } from '../../ui/theme';

/** Finds a tree from its QR code using only what is on the phone, so it works in the field without signal. */
export default function Scan() {
  const { store, org } = useData();
  const router = useRouter();
  const [perm, ask] = useCameraPermissions();
  const [message, setMessage] = useState<string | null>(null);
  const busy = useRef(false);

  async function onCode(data: string) {
    if (busy.current || !store || !org) return;
    busy.current = true;
    const token = parseQrToken(data);
    if (!token) setMessage(t('scan.notQr'));
    else {
      const plant = await store.findPlantByQr(org.id, token);
      if (plant) return void router.replace({ pathname: '/plant/[id]', params: { id: plant.id } });
      setMessage(t('scan.unknown'));
    }
    setTimeout(() => { busy.current = false; }, 2000); // do not read the same code over and over
  }

  if (!perm) return <Text style={styles.muted}>{t('common.loading')}</Text>;
  if (!perm.granted) {
    return (
      <View style={styles.center}>
        <Text style={styles.muted}>{t('scan.permission')}</Text>
        <Button title={t('scan.grant')} onPress={() => void ask()} />
      </View>
    );
  }
  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen options={{ title: t('scan.title') }} />
      <CameraView style={{ flex: 1 }} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={(e) => void onCode(e.data)} />
      <View style={styles.footer}>
        {message ? <Notice text={message} tone="danger" /> : <Text style={{ color: '#fff', textAlign: 'center' }}>{t('scan.hint')}</Text>}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', padding: 24, gap: 12 },
  muted: { color: colors.muted, textAlign: 'center' },
  footer: { position: 'absolute', left: 16, right: 16, bottom: 32 },
});
