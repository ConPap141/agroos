import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { DataProvider } from '../lib/data';
import { SessionProvider, useSession } from '../lib/session';
import { colors } from '../ui/theme';

function Navigator() {
  const { session, loading } = useSession();
  if (loading) return null;
  return (
    <Stack screenOptions={{ headerStyle: { backgroundColor: colors.brand }, headerTintColor: '#fff', contentStyle: { backgroundColor: colors.bg } }}>
      <Stack.Protected guard={Boolean(session)}>
        <Stack.Screen name="(app)" options={{ headerShown: false }} />
      </Stack.Protected>
      <Stack.Protected guard={!session}>
        <Stack.Screen name="sign-in" options={{ headerShown: false }} />
      </Stack.Protected>
    </Stack>
  );
}

export default function RootLayout() {
  return (
    <SessionProvider>
      <DataProvider>
        <StatusBar style="light" />
        <Navigator />
      </DataProvider>
    </SessionProvider>
  );
}
