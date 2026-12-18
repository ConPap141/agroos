import { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, TextInput, TextInputProps, View } from 'react-native';
import { colors, radius } from './theme';

export function Button({ title, onPress, disabled, tone = 'primary' }: { title: string; onPress: () => void; disabled?: boolean; tone?: 'primary' | 'light' | 'danger' }) {
  const bg = tone === 'primary' ? colors.brand : tone === 'danger' ? colors.dangerBg : colors.brandLight;
  const fg = tone === 'primary' ? '#fff' : tone === 'danger' ? colors.danger : colors.brand;
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" style={[styles.button, { backgroundColor: bg, opacity: disabled ? 0.5 : 1 }]}>
      <Text style={[styles.buttonText, { color: fg }]}>{title}</Text>
    </Pressable>
  );
}

export function Chip({ title, selected, onPress }: { title: string; selected?: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: Boolean(selected) }}
      style={[styles.chip, selected && { backgroundColor: colors.brand, borderColor: colors.brand }]}>
      <Text style={{ color: selected ? '#fff' : colors.text, fontWeight: '600' }}>{title}</Text>
    </Pressable>
  );
}

export function Label({ children }: { children: ReactNode }) {
  return <Text style={styles.label}>{children}</Text>;
}

export function Input(props: TextInputProps) {
  return <TextInput placeholderTextColor={colors.muted} {...props} style={[styles.input, props.multiline && { minHeight: 90, textAlignVertical: 'top' }, props.style]} />;
}

export function Notice({ text, tone = 'warn' }: { text: string; tone?: 'warn' | 'danger' | 'ok' }) {
  const bg = tone === 'danger' ? colors.dangerBg : tone === 'ok' ? colors.brandLight : colors.warnBg;
  const fg = tone === 'danger' ? colors.danger : tone === 'ok' ? colors.brandDark : colors.warn;
  return (
    <View style={[styles.notice, { backgroundColor: bg }]}>
      <Text style={{ color: fg }}>{text}</Text>
    </View>
  );
}

export const ACTIVITY_EL: Record<string, string> = {
  spraying: 'Ψεκασμός', fertilization: 'Λίπανση', irrigation: 'Άρδευση', pruning: 'Κλάδεμα', harvesting: 'Συγκομιδή',
  planting: 'Φύτευση', weed_control: 'Ζιζανιοκτονία', pest_management: 'Εχθροί', disease_management: 'Ασθένειες',
  soil_preparation: 'Προετοιμασία εδάφους', machinery: 'Μηχάνημα', other: 'Άλλη εργασία',
};

const styles = StyleSheet.create({
  button: { borderRadius: 10, paddingVertical: 13, paddingHorizontal: 16, alignItems: 'center' },
  buttonText: { fontWeight: '700', fontSize: 16 },
  chip: { borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 9 },
  label: { fontWeight: '700', color: colors.text, marginTop: 8, marginBottom: 2 },
  input: { borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, borderRadius: 10, padding: 12, fontSize: 16, color: colors.text },
  notice: { borderRadius: radius, padding: 12 },
});
