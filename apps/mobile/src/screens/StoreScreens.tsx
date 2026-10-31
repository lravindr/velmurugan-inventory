import { useState } from 'react';
import { FlatList, Linking, Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { api, qs } from '../api';
import { Button, C, Card, ErrorText, Input, Row, s, useDebounced, useLoad } from '../ui';

export function StoresScreen() {
  const nav = useNavigation<any>();
  const [q, setQ] = useState('');
  const [districtId, setDistrictId] = useState<number | null>(null);
  const search = useDebounced(q);
  const districts = useLoad(() => api<any[]>('/districts'), []);
  const { data, error, loading, reload } = useLoad(
    () => api<any[]>(`/stores${qs({ q: search, district_id: districtId })}`), [search, districtId]);

  return (
    <View style={s.screen}>
      <View style={{ padding: 10, paddingBottom: 4 }}>
        <Input placeholder="Search name, place or mobile" value={q} onChangeText={setQ} autoCorrect={false} />
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ paddingHorizontal: 10, paddingVertical: 6, gap: 6 }}>
        <Chip label="All" active={districtId === null} onPress={() => setDistrictId(null)} />
        {districts.data?.filter((d) => d.store_count > 0).map((d) => (
          <Chip key={d.id} label={`${d.name} ${d.store_count}`} active={districtId === d.id} onPress={() => setDistrictId(d.id)} />
        ))}
      </ScrollView>
      <ErrorText error={error} />
      <FlatList
        data={data ?? []}
        keyExtractor={(x) => String(x.id)}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={reload} />}
        ListEmptyComponent={!loading ? <Text style={s.empty}>No stores found</Text> : null}
        renderItem={({ item: x }) => (
          <Pressable style={s.listItem} onPress={() => nav.navigate('Store', { store: x, title: x.name })}>
            <Text style={s.title}>{x.name}</Text>
            <Text style={s.sub}>{x.place || x.area} · {x.district} · R{x.rate_tier} · {x.distance}</Text>
          </Pressable>
        )}
      />
    </View>
  );
}

function Chip({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={{ paddingHorizontal: 12, paddingVertical: 7, borderRadius: 16,
      backgroundColor: active ? C.yellow : '#fff', borderWidth: 1, borderColor: active ? C.yellowDark : '#ccc' }}>
      <Text style={{ fontWeight: active ? '700' : '400' }}>{label}</Text>
    </Pressable>
  );
}

export function StoreScreen() {
  const { store: x } = useRoute<any>().params;
  // Old data sometimes has two numbers in one field; offer a call button for each 10-digit number.
  const phones: string[] = (x.mobile ?? '').match(/\d{10}/g) ?? [];
  return (
    <ScrollView style={s.screen} contentContainerStyle={s.pad}>
      <Card>
        <Text style={[s.title, { fontSize: 19, marginBottom: 8 }]}>{x.name}</Text>
        {!!x.address && <Row label="Address" value={x.address} />}
        <Row label="Place" value={x.place || '—'} />
        <Row label="Area" value={x.area} />
        <Row label="District" value={x.district} />
        {!!x.pin && <Row label="PIN" value={x.pin} />}
        <Row label="Mobile" value={x.mobile || '—'} />
        {!!x.gstin && <Row label="GSTIN" value={x.gstin} />}
        <Row label="Rate tier" value={`R${x.rate_tier}`} />
        <Row label="Distance" value={x.distance} />
      </Card>
      <View style={{ gap: 8 }}>
        {phones.map((p) => <Button key={p} title={`Call ${p}`} onPress={() => Linking.openURL(`tel:${p}`)} />)}
      </View>
    </ScrollView>
  );
}
