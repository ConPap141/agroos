import { Link, Stack } from 'expo-router';
import { View } from 'react-native';
import { t } from '../../lib/i18n';
import { colors } from '../../ui/theme';

export default function AppLayout() {
  return (
    <Stack screenOptions={{ headerStyle: { backgroundColor: colors.brand }, headerTintColor: '#fff', contentStyle: { backgroundColor: colors.bg } }}>
      <Stack.Screen
        name="index"
        options={{
          title: t('parcels.title'),
          headerRight: () => (
            <View style={{ flexDirection: 'row', gap: 16 }}>
              <Link href="/tasks" style={{ color: '#fff', fontWeight: '600' }}>
                {t('field.tasks')}
              </Link>
              <Link href="/stock" style={{ color: '#fff', fontWeight: '600' }}>
                {t('stock.title')}
              </Link>
              <Link href="/scan" style={{ color: '#fff', fontWeight: '600' }}>
                {t('field.scan')}
              </Link>
              <Link href="/settings" style={{ color: '#fff', fontWeight: '600' }}>
                {t('settings.title')}
              </Link>
            </View>
          ),
        }}
      />
      <Stack.Screen name="parcel/[id]" options={{ title: '' }} />
      <Stack.Screen name="activity-new" options={{ title: t('field.newActivity') }} />
      <Stack.Screen name="plant-new" options={{ title: t('field.newTree') }} />
      <Stack.Screen name="plant/[id]" options={{ title: '' }} />
      <Stack.Screen name="tasks" options={{ title: t('tasks.title') }} />
      <Stack.Screen name="task-new" options={{ title: t('tasks.new') }} />
      <Stack.Screen name="stock" options={{ title: t('stock.title') }} />
      <Stack.Screen name="scan" options={{ title: t('scan.title') }} />
      <Stack.Screen name="issues" options={{ title: t('issues.title') }} />
      <Stack.Screen name="settings" options={{ title: t('settings.title') }} />
    </Stack>
  );
}
