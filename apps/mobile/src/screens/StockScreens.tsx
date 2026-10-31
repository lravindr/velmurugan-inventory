import { useState } from 'react';
import { FlatList, Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { api, qs } from '../api';
import { fmtDate, money, num } from '../format';
import { C, Card, ErrorText, Input, Loading, Row, Tag, s, useDebounced, useLoad } from '../ui';

export function StockScreen() {
  const nav = useNavigation<any>();
  const [q, setQ] = useState('');
  const search = useDebounced(q);
  const { data, error, loading, reload } = useLoad(() => api<any[]>(`/stock${qs({ q: search, in_stock: true })}`), [search]);

  return (
    <View style={s.screen}>
      <View style={{ padding: 10 }}>
        <Input placeholder="Search item name" value={q} onChangeText={setQ} autoCorrect={false} clearButtonMode="always" />
      </View>
      <ErrorText error={error} />
      <FlatList
        data={data ?? []}
        keyExtractor={(x) => String(x.sku_id)}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={reload} />}
        ListEmptyComponent={!loading ? <Text style={s.empty}>No stock found</Text> : null}
        renderItem={({ item: x }) => (
          <Pressable style={[s.listItem, x.low_stock && { backgroundColor: C.warnBg }]} onPress={() => nav.navigate('Sku', { id: x.sku_id, title: x.item })}>
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <View style={{ flex: 1, paddingRight: 10 }}>
                <Text style={s.title} numberOfLines={2}>{x.item}</Text>
                <Text style={s.sub}>{x.manufacturer} · MRP ₹{num(x.mrp)} · {x.unit} ({x.content})</Text>
                {!x.rated && <Tag text="rates not set" kind="warn" />}
              </View>
              <View style={{ alignItems: 'flex-end' }}>
                <Text style={s.big}>{num(x.available_qty)}</Text>
                <Text style={s.sub}>available</Text>
              </View>
            </View>
          </Pressable>
        )}
      />
    </View>
  );
}

export function SkuScreen() {
  const nav = useNavigation<any>();
  const { id } = useRoute<any>().params;
  const { data: d, error, loading, reload } = useLoad(() => api(`/stock/skus/${id}`), [id]);
  if (!d) return error ? <ErrorText error={error} /> : <Loading />;
  return (
    <ScrollView style={s.screen} contentContainerStyle={s.pad} refreshControl={<RefreshControl refreshing={loading} onRefresh={reload} />}>
      <Card>
        <Text style={s.title}>{d.item}</Text>
        <Text style={[s.sub, { marginBottom: 8 }]}>{d.manufacturer} · MRP ₹{num(d.mrp)} · {d.unit} ({d.content})</Text>
        <Row label="Physical" value={num(d.physical_qty)} />
        <Row label="Reserved" value={num(d.reserved_qty)} />
        <Row label="Available" value={num(d.available_qty)} bold />
        {d.expired_qty > 0 && <Row label="Expired (not sellable)" value={num(d.expired_qty)} />}
        {d.inspection_qty > 0 && <Row label="Pending inspection" value={num(d.inspection_qty)} />}
      </Card>
      <Text style={[s.title, { marginVertical: 8 }]}>Batches</Text>
      {d.batches.map((b: any) => (
        <Pressable key={b.id} onPress={() => nav.navigate('Batch', { id: b.id, title: b.barcode })}>
          <Card style={b.expired ? { backgroundColor: C.warnBg } : b.sellable_qty > 0 ? undefined : { opacity: 0.6 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Text style={s.title}>{b.barcode}</Text>
              <Text style={s.title}>{num(b.sellable_qty)} boxes</Text>
            </View>
            <Text style={s.sub}>Expiry {b.expiry} · received {fmtDate(b.receipt_date)} · {b.vehicle_no}</Text>
            {b.cost_per_box !== undefined && b.cost_per_box !== null && <Text style={s.sub}>Cost ₹{money(b.cost_per_box)} / box</Text>}
            {b.expired && <Tag text="expired" kind="bad" />}
          </Card>
        </Pressable>
      ))}
    </ScrollView>
  );
}

const REASON: Record<string, string> = {
  RECEIPT: 'Received', OPENING: 'Opening stock', LOAD_OUT: 'Loaded on truck', RETURN_GOOD: 'Returned (good)',
  RETURN_INSPECTION: 'Returned (inspection)', ADJUSTMENT: 'Adjustment', WRITE_OFF: 'Written off', RESTORE: 'Restored',
};

export function BatchScreen() {
  const { id } = useRoute<any>().params;
  const { data, error, loading, reload } = useLoad(() => api(`/batches/${id}/ledger`), [id]);
  if (!data) return error ? <ErrorText error={error} /> : <Loading />;
  const b = data.batch;
  return (
    <ScrollView style={s.screen} contentContainerStyle={s.pad} refreshControl={<RefreshControl refreshing={loading} onRefresh={reload} />}>
      <Card style={b.expired ? { backgroundColor: C.warnBg } : undefined}>
        <Text style={s.title}>{b.item}</Text>
        <Text style={[s.sub, { marginBottom: 8 }]}>{b.manufacturer} · {b.unit} ({b.content})</Text>
        <Row label="Barcode" value={b.barcode} />
        <Row label="MRP" value={`₹${num(b.mrp)}`} />
        <Row label="Expiry" value={b.expired ? `${b.expiry} (expired)` : b.expiry} />
        <Row label="Sellable now" value={num(b.sellable_qty)} bold />
        {b.inspection_qty > 0 && <Row label="Pending inspection" value={num(b.inspection_qty)} />}
        <Row label="Received" value={`${num(b.received_qty)} on ${fmtDate(b.receipt_date)}`} />
        <Row label="Receipt" value={b.receipt_no} />
        <Row label="Vehicle" value={b.vehicle_no} />
      </Card>
      <Text style={[s.title, { marginVertical: 8 }]}>Movements</Text>
      {data.entries.map((e: any) => (
        <View key={e.id} style={[s.listItem, { borderRadius: 6, marginBottom: 6 }]}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Text style={{ fontWeight: '600' }}>{REASON[e.reason] ?? e.reason}</Text>
            <Text style={{ fontWeight: '700', color: e.qty_change < 0 ? C.bad : C.ok }}>{e.qty_change > 0 ? '+' : ''}{num(e.qty_change)}</Text>
          </View>
          <Text style={s.sub}>{new Date(e.created_at).toLocaleString('en-IN')} · {e.user_name}{e.note ? ` · ${e.note}` : ''}</Text>
        </View>
      ))}
    </ScrollView>
  );
}
