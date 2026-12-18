import { useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { isConfigured } from '../lib/config';
import { t } from '../lib/i18n';
import { useSession } from '../lib/session';
import { colors, radius } from '../ui/theme';

export default function SignIn() {
  const { signIn } = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(isConfigured ? null : t('login.notConfigured'));

  async function submit() {
    if (!isConfigured || busy) return;
    setBusy(true);
    setError(null);
    const r = await signIn(email, password);
    setBusy(false);
    if (r === 'invalid') setError(t('login.failed'));
    else if (r === 'offline') setError(t('login.offline'));
    else if (r === 'mfa') setError(t('login.mfa'));
    // On success the navigator moves on by itself once the session exists.
  }

  return (
    <SafeAreaView style={styles.screen}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.body}>
        <Text style={styles.logo}>AgroOS</Text>
        <Text style={styles.title}>{t('login.title')}</Text>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <Text style={styles.label}>{t('login.email')}</Text>
        <TextInput
          style={styles.input}
          value={email}
          onChangeText={setEmail}
          autoCapitalize="none"
          autoComplete="email"
          keyboardType="email-address"
          textContentType="username"
        />
        <Text style={styles.label}>{t('login.password')}</Text>
        <TextInput
          style={styles.input}
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoComplete="current-password"
          textContentType="password"
          onSubmitEditing={submit}
        />
        <Pressable
          onPress={submit}
          disabled={busy || !email || !password || !isConfigured}
          style={[styles.button, (busy || !email || !password || !isConfigured) && { opacity: 0.5 }]}
          accessibilityRole="button"
        >
          {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.buttonText}>{t('login.submit')}</Text>}
        </Pressable>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  body: { flex: 1, justifyContent: 'center', paddingHorizontal: 28, gap: 8 },
  logo: { fontSize: 32, fontWeight: '800', color: colors.brand },
  title: { fontSize: 22, fontWeight: '600', color: colors.text, marginBottom: 12 },
  label: { color: colors.muted, fontSize: 13, marginTop: 8 },
  input: { borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, borderRadius: radius, paddingHorizontal: 14, paddingVertical: 12, fontSize: 16 },
  button: { marginTop: 18, backgroundColor: colors.brand, borderRadius: radius, paddingVertical: 14, alignItems: 'center' },
  buttonText: { color: '#fff', fontWeight: '700', fontSize: 16 },
  error: { backgroundColor: colors.dangerBg, color: colors.danger, padding: 10, borderRadius: 8, overflow: 'hidden' },
});
