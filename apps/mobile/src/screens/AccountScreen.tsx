import { ScrollView, Text } from 'react-native';
import Constants from 'expo-constants';
import { API_URL } from '../api';
import { roleText, useAuth } from '../auth';
import { Button, Card, Row, s } from '../ui';

export function AccountScreen() {
  const { me, signOut } = useAuth();
  return (
    <ScrollView style={s.screen} contentContainerStyle={s.pad}>
      <Card>
        <Text style={[s.title, { marginBottom: 8 }]}>{me!.user.full_name}</Text>
        <Row label="Username" value={me!.user.username} />
        <Row label="Role" value={roleText(me!.user)} />
      </Card>
      <Button title="Sign out" onPress={signOut} />
      <Text style={[s.sub, { marginTop: 20, textAlign: 'center' }]}>
        Version {Constants.expoConfig?.version} · {API_URL}
      </Text>
    </ScrollView>
  );
}
