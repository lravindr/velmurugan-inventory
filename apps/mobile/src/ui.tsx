import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View, type TextInputProps, type ViewStyle } from 'react-native';

// Same look as the desktop app: black bars, gold text, yellow buttons.
export const C = {
  bar: '#111111', gold: '#f0d878', yellow: '#f2d31b', yellowDark: '#d9bb00', ink: '#1a1a1a', muted: '#666666',
  line: '#e2e2e2', bg: '#f4f4f2', ok: '#2e7d32', okBg: '#c9f0c0', warn: '#f9a825', warnBg: '#f3e2a2', bad: '#c62828',
};

export function Button({ title, onPress, disabled, secondary, style }: {
  title: string; onPress: () => void; disabled?: boolean; secondary?: boolean; style?: ViewStyle;
}) {
  return (
    <Pressable onPress={onPress} disabled={disabled}
      style={({ pressed }) => [s.btn, secondary && s.btnSecondary, (disabled || pressed) && { opacity: disabled ? 0.5 : 0.8 }, style]}>
      <Text style={s.btnText}>{title}</Text>
    </Pressable>
  );
}

export function Input(props: TextInputProps) {
  return <TextInput placeholderTextColor="#999" {...props} style={[s.input, props.style]} />;
}

export function Card({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  return <View style={[s.card, style]}>{children}</View>;
}

export function Tag({ text, kind }: { text: string; kind: 'ok' | 'warn' | 'bad' | 'grey' }) {
  const bg = { ok: C.ok, warn: C.warn, bad: C.bad, grey: '#ddd' }[kind];
  const fg = kind === 'warn' || kind === 'grey' ? '#000' : '#fff';
  return <Text style={[s.tag, { backgroundColor: bg, color: fg }]}>{text}</Text>;
}

export function ErrorText({ error }: { error?: string | null }) {
  return error ? <Text style={s.error}>{error}</Text> : null;
}

export function Loading() {
  return <View style={{ padding: 24 }}><ActivityIndicator color={C.ink} /></View>;
}

export function Row({ label, value, bold }: { label: string; value: ReactNode; bold?: boolean }) {
  return (
    <View style={s.row}>
      <Text style={s.rowLabel}>{label}</Text>
      <Text style={[s.rowValue, bold && { fontWeight: '700' }]}>{value}</Text>
    </View>
  );
}

/** Loads data when deps change; reload() refetches (used for pull-to-refresh). */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const load = useCallback(fn, deps);
  const reload = useCallback(() => {
    setLoading(true);
    load().then((d) => { setData(d); setError(null); })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [load]);
  useEffect(reload, [reload]);
  return { data, error, loading, reload };
}

/** Delays a fast-changing value (search box) so we don't query on every keystroke. */
export function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: C.bg },
  pad: { padding: 14 },
  btn: { backgroundColor: C.yellow, borderColor: C.yellowDark, borderWidth: 1, borderRadius: 6, paddingVertical: 12, paddingHorizontal: 16, alignItems: 'center' },
  btnSecondary: { backgroundColor: '#fff', borderColor: '#bbb' },
  btnText: { fontWeight: '700', fontSize: 16, color: '#000' },
  input: { backgroundColor: '#fff', borderWidth: 1, borderColor: '#bbb', borderRadius: 6, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, color: C.ink },
  card: { backgroundColor: '#fff', borderRadius: 8, borderWidth: 1, borderColor: C.line, padding: 14, marginBottom: 10 },
  tag: { fontSize: 11, fontWeight: '700', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 3, overflow: 'hidden', alignSelf: 'flex-start' },
  error: { backgroundColor: '#fdecea', color: '#8a1c1c', padding: 10, borderRadius: 6, marginBottom: 10 },
  row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.line },
  rowLabel: { color: C.muted, fontSize: 15 },
  rowValue: { color: C.ink, fontSize: 15, flexShrink: 1, textAlign: 'right', marginLeft: 12 },
  title: { fontSize: 17, fontWeight: '700', color: C.ink },
  sub: { color: C.muted, fontSize: 13, marginTop: 2 },
  big: { fontSize: 22, fontWeight: '700', color: C.ink },
  listItem: { backgroundColor: '#fff', paddingHorizontal: 14, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.line },
  empty: { padding: 24, textAlign: 'center', color: C.muted },
});
