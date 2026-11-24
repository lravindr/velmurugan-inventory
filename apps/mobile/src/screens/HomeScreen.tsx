import { Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { api } from '../api';
import { roleText, useAuth } from '../auth';
import { num } from '../format';
import { C, Card, ErrorText, s, useLoad } from '../ui';

export function HomeScreen() {
  const { me } = useAuth();
  const nav = useNavigation<any>();
  const { data: a, error, loading, reload } = useLoad(() => api('/alerts'), []);
  const notes = useLoad(() => api<any[]>('/notifications'), []);
  const unread = (notes.data ?? []).filter((n) => !n.read_at);

  return (
    <ScrollView style={s.screen} contentContainerStyle={s.pad} refreshControl={<RefreshControl refreshing={loading} onRefresh={reload} />}>
      <Text style={[s.title, { fontSize: 20 }]}>Hello, {me!.user.full_name}</Text>
      <Text style={[s.sub, { marginBottom: 14 }]}>{roleText(me!.user)}</Text>
      <ErrorText error={error} />
      {unread.length > 0 && (
        <Card style={{ borderLeftWidth: 5, borderLeftColor: C.bad }}>
          <Text style={[s.title, { marginBottom: 6 }]}>Notifications ({unread.length})</Text>
          {unread.slice(0, 5).map((n) => <Text key={n.id} style={{ marginBottom: 4 }}>• {n.message}</Text>)}
          <Pressable onPress={async () => { await api('/notifications/read', {}); notes.reload(); }}>
            <Text style={{ color: '#0b57d0', marginTop: 4 }}>Mark all read</Text>
          </Pressable>
        </Card>
      )}
      {a && (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
          <Tile value={num(a.total_boxes)} label="Boxes in stock" onPress={() => nav.navigate('Stock')} />
          <Tile value={num(a.skus_in_stock)} label="Item + MRP lines" onPress={() => nav.navigate('Stock')} />
          <Tile value={num(a.near_expiry.length)} label={`Expiring in ${a.near_expiry_days} days`} warn={a.near_expiry.length > 0} />
          <Tile value={num(a.low_stock.length)} label="Below minimum" warn={a.low_stock.length > 0} />
          <Tile value={num(a.expired_batches)} label="Expired batches" bad={a.expired_batches > 0} />
          <Tile value={num(a.inspection_pending)} label="Pending inspection" warn={a.inspection_pending > 0} />
        </View>
      )}
      {a?.near_expiry.length > 0 && (
        <Card style={{ marginTop: 14 }}>
          <Text style={[s.title, { marginBottom: 6 }]}>Expiring soon</Text>
          {a.near_expiry.slice(0, 10).map((b: any) => (
            <View key={b.id} style={s.row}>
              <Text style={{ flex: 1 }} numberOfLines={1}>{b.item} · ₹{num(b.mrp)}</Text>
              <Text style={{ color: C.muted }}>{b.expiry} · {num(b.sellable_qty)} boxes</Text>
            </View>
          ))}
        </Card>
      )}
    </ScrollView>
  );
}

function Tile({ value, label, onPress, warn, bad }: { value: string; label: string; onPress?: () => void; warn?: boolean; bad?: boolean }) {
  return (
    <Pressable onPress={onPress} style={[s.card, { width: '48%', marginBottom: 0, borderLeftWidth: warn || bad ? 5 : 1,
      borderLeftColor: bad ? C.bad : warn ? C.warn : C.line }]}>
      <Text style={s.big}>{value}</Text>
      <Text style={s.sub}>{label}</Text>
    </Pressable>
  );
}
