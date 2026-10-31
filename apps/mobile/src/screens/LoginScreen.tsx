import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { useAuth } from '../auth';
import { Button, C, ErrorText, Input, s } from '../ui';

export function LoginScreen() {
  const { signIn } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await signIn(username.trim(), password);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView style={s.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', padding: 20 }} keyboardShouldPersistTaps="handled">
        <View style={{ backgroundColor: C.bar, padding: 24, borderTopLeftRadius: 8, borderTopRightRadius: 8, alignItems: 'center' }}>
          <Text style={{ color: C.gold, fontSize: 22, fontWeight: '800', letterSpacing: 1 }}>VELMURUGAN AGENCIES</Text>
          <Text style={{ color: C.gold, marginTop: 4 }}>A Distribution So Desirable</Text>
        </View>
        <View style={{ backgroundColor: '#fff', padding: 18, borderBottomLeftRadius: 8, borderBottomRightRadius: 8, gap: 12 }}>
          <ErrorText error={error} />
          <Input placeholder="Username" value={username} onChangeText={setUsername} autoCapitalize="none" autoCorrect={false} />
          <Input placeholder="Password" value={password} onChangeText={setPassword} secureTextEntry onSubmitEditing={submit} />
          <Button title={busy ? 'Signing in…' : 'Sign in'} onPress={submit} disabled={busy || !username || !password} />
          <Text style={{ color: C.muted, fontSize: 12 }}>Sales reps will sign in with a phone OTP (coming in Milestone 2).</Text>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
