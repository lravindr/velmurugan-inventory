import { useMemo, useState } from 'react';
import { Alert, FlatList, Modal, Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { ApiError, api, qs } from '../api';
import { money, num } from '../format';
import { Button, C, Card, ErrorText, Input, Loading, Row, Tag, s, useDebounced, useLoad } from '../ui';

const STATUS_TAG: Record<string, 'grey' | 'warn' | 'ok'> = { DRAFT: 'grey', SUBMITTED: 'warn', CLOSED: 'ok', CANCELLED: 'grey' };

/** The rep's own orders (R12). */
export function OrdersScreen() {
  const nav = useNavigation<any>();
  const [status, setStatus] = useState('OPEN');
  const { data, error, loading, reload } = useLoad(() => api<any[]>(`/orders${qs({ status })}`), [status]);

  return (
    <View style={s.screen}>
      <View style={{ flexDirection: 'row', gap: 6, padding: 10 }}>
        {[['OPEN', 'Open'], ['CLOSED', 'Delivered'], ['CANCELLED', 'Cancelled']].map(([v, l]) => (
          <Pressable key={v} onPress={() => setStatus(v)} style={{ paddingHorizontal: 14, paddingVertical: 7, borderRadius: 16,
            backgroundColor: status === v ? C.yellow : '#fff', borderWidth: 1, borderColor: status === v ? C.yellowDark : '#ccc' }}>
            <Text style={{ fontWeight: status === v ? '700' : '400' }}>{l}</Text>
          </Pressable>
        ))}
      </View>
      <ErrorText error={error} />
      <FlatList
        data={data ?? []}
        keyExtractor={(o) => String(o.id)}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={reload} />}
        ListEmptyComponent={!loading ? <Text style={s.empty}>No orders</Text> : null}
        contentContainerStyle={{ paddingBottom: 90 }}
        renderItem={({ item: o }) => (
          <Pressable style={s.listItem} onPress={() => nav.navigate('Order', { id: o.id, title: o.order_no ?? 'Draft' })}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Text style={[s.title, { flex: 1 }]} numberOfLines={1}>{o.store}</Text>
              <Text style={s.title}>₹{money(o.value)}</Text>
            </View>
            <Text style={s.sub}>{o.order_no ?? 'Draft'} · {o.area} · {num(o.boxes)} boxes</Text>
            <View style={{ flexDirection: 'row', gap: 6, marginTop: 4 }}>
              <Tag text={o.status === 'CLOSED' ? 'delivered' : o.status.toLowerCase()} kind={STATUS_TAG[o.status]} />
              {o.on_load && o.status === 'SUBMITTED' && <Tag text="on truck" kind="grey" />}
              {o.auto_reduced > 0 && <Tag text="reduced" kind="bad" />}
            </View>
          </Pressable>
        )}
      />
      <View style={{ position: 'absolute', right: 16, bottom: 16 }}>
        <Button title="+ New order" onPress={() => nav.navigate('PickStore')} />
      </View>
    </View>
  );
}

export function PickStoreScreen() {
  const nav = useNavigation<any>();
  const [q, setQ] = useState('');
  const search = useDebounced(q);
  const { data, error, loading } = useLoad(() => (search.length >= 2 ? api<any[]>(`/stores${qs({ q: search })}`) : Promise.resolve([])), [search]);
  return (
    <View style={s.screen}>
      <View style={{ padding: 10 }}>
        <Input placeholder="Store name, place or mobile" value={q} onChangeText={setQ} autoFocus autoCorrect={false} />
      </View>
      <ErrorText error={error} />
      <FlatList
        data={data ?? []}
        keyExtractor={(x) => String(x.id)}
        keyboardShouldPersistTaps="handled"
        ListEmptyComponent={<Text style={s.empty}>{search.length < 2 ? 'Type at least 2 letters' : loading ? 'Searching…' : 'No stores found'}</Text>}
        renderItem={({ item: x }) => (
          <Pressable style={s.listItem} onPress={() => nav.replace('BuildOrder', { store: x, title: x.name })}>
            <Text style={s.title}>{x.name}</Text>
            <Text style={s.sub}>{x.area} · {x.district} · R{x.rate_tier}</Text>
          </Pressable>
        )}
      />
    </View>
  );
}

/**
 * Builds a new order or changes an existing one. Draft lines are free; submitting reserves
 * everything at once or nothing (R2) and locks the price (R21).
 */
export function BuildOrderScreen() {
  const nav = useNavigation<any>();
  const { store, order } = useRoute<any>().params as { store: any; order?: any };
  const submitted = order?.status === 'SUBMITTED';
  const [qty, setQty] = useState<Record<number, number>>(() =>
    Object.fromEntries((order?.lines ?? []).map((l: any) => [l.sku_id, submitted ? l.open_qty : l.qty_ordered]).filter(([, q]: any) => q > 0)));
  const [mfr, setMfr] = useState<number | null>(null);
  const [group, setGroup] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const search = useDebounced(q);
  const [picking, setPicking] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<any>(null);
  const catalogue = useLoad(() => api<any[]>(`/order-items${qs({ store_id: store.id ?? store.store_id })}`), [store]);

  const all = useMemo(() => {
    const list = [...(catalogue.data ?? [])];
    for (const l of order?.lines ?? []) {
      if (!list.some((x) => x.sku_id === l.sku_id)) list.push({ ...l, rate: l.rate, available_qty: 0, manufacturer_id: -1 });
    }
    return list;
  }, [catalogue.data, order]);
  const manufacturers = useMemo(() => [...new Map(all.filter((x) => x.manufacturer_id > 0).map((x) => [x.manufacturer_id, x.manufacturer])).entries()], [all]);
  // Company → group (e.g. 4KIDS › Double Egg) → its items and MRPs.
  const groups = useMemo(() => (mfr === null ? []
    : [...new Set(all.filter((x) => x.manufacturer_id === mfr && x.item_group).map((x) => x.item_group as string))].sort()), [all, mfr]);
  const matches = (x: any) => [x.item, x.item_group ?? ''].some((t) => t.toLowerCase().includes(search.toLowerCase()));
  const shown = all.filter((x) => (mfr === null || x.manufacturer_id === mfr) && (group === null || x.item_group === group) && (!search || matches(x)));
  const chosen = all.filter((x) => qty[x.sku_id] > 0);
  const total = chosen.reduce((t, x) => t + qty[x.sku_id] * (x.rate ?? 0), 0);
  const boxes = chosen.reduce((t, x) => t + qty[x.sku_id], 0);

  const save = async (andSubmit: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const lines = all.filter((x) => qty[x.sku_id] !== undefined).map((x) => ({ sku_id: x.sku_id, qty: qty[x.sku_id] ?? 0 }));
      let id = order?.id;
      if (!id) id = (await api('/orders', { store_id: store.id, lines: lines.filter((l) => l.qty > 0) })).id;
      else await api(`/orders/${id}/lines`, { lines: submitted ? lines : lines.filter((l) => l.qty > 0) }, 'PUT');
      if (andSubmit) await api(`/orders/${id}/submit`, {});
      nav.navigate('Main', { screen: 'Orders' });
      nav.navigate('Order', { id, title: 'Order' });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={s.screen}>
      <View style={{ padding: 10, paddingBottom: 0 }}>
        <Text style={s.sub}>{store.area} · {store.district} · prices at R{store.rate_tier}</Text>
        <Input placeholder="Search items" value={q} onChangeText={setQ} autoCorrect={false} style={{ marginTop: 6 }} />
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ padding: 10, gap: 6 }}>
        <Chip label="All" active={mfr === null} onPress={() => { setMfr(null); setGroup(null); }} />
        {manufacturers.map(([id, name]) => <Chip key={id} label={name} active={mfr === id} onPress={() => { setMfr(id); setGroup(null); }} />)}
      </ScrollView>
      {groups.length > 0 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ paddingHorizontal: 10, paddingBottom: 10, gap: 6 }}>
          <Chip label="All groups" active={group === null} onPress={() => setGroup(null)} />
          {groups.map((g) => <Chip key={g} label={g} active={group === g} onPress={() => setGroup(g)} />)}
        </ScrollView>
      )}
      <ShortLinesError error={error} />
      {catalogue.loading && !catalogue.data ? <Loading /> : (
        <FlatList
          data={shown.slice(0, 300)}
          keyExtractor={(x) => String(x.sku_id)}
          keyboardShouldPersistTaps="handled"
          ListEmptyComponent={<Text style={s.empty}>{all.length === 0
            ? 'Nothing can be ordered yet: only items with rates and stock available are listed.'
            : 'No items match your search.'}</Text>}
          renderItem={({ item: x }) => (
            <Pressable style={[s.listItem, qty[x.sku_id] > 0 && { backgroundColor: C.okBg }]} onPress={() => setPicking(x)}>
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <View style={{ flex: 1, paddingRight: 8 }}>
                  <Text style={s.title} numberOfLines={2}>{x.item}</Text>
                  <Text style={s.sub}>{x.manufacturer} · MRP ₹{num(x.mrp)} · ₹{money(x.rate)} / {x.unit} · {num(x.available_qty)} available</Text>
                </View>
                {qty[x.sku_id] > 0 && <Text style={s.big}>×{num(qty[x.sku_id])}</Text>}
              </View>
            </Pressable>
          )}
        />
      )}
      <View style={{ backgroundColor: C.bar, padding: 12, gap: 8 }}>
        <Text style={{ color: C.gold, fontWeight: '700', fontSize: 16 }}>{num(chosen.length)} items · {num(boxes)} boxes · ₹{money(total)}</Text>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {submitted
            ? <Button title={busy ? 'Saving…' : 'Save changes'} onPress={() => save(false)} disabled={busy} style={{ flex: 1 }} />
            : <>
                <Button title="Save draft" secondary onPress={() => save(false)} disabled={busy || chosen.length === 0} style={{ flex: 1 }} />
                <Button title={busy ? 'Submitting…' : 'Submit'} onPress={() => save(true)} disabled={busy || chosen.length === 0} style={{ flex: 1 }} />
              </>}
        </View>
      </View>
      {picking && <QtyPicker item={picking} value={qty[picking.sku_id] ?? 0} max={picking.available_qty + (submitted ? (order.lines.find((l: any) => l.sku_id === picking.sku_id)?.open_qty ?? 0) : 0)}
        onClose={() => setPicking(null)} onSet={(v) => { setQty({ ...qty, [picking.sku_id]: v }); setPicking(null); }} />}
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

/** Big +/- buttons for counting boxes; typing works too. */
function QtyPicker({ item, value, max, onClose, onSet }: { item: any; value: number; max: number; onClose: () => void; onSet: (v: number) => void }) {
  const [v, setV] = useState(String(value || ''));
  const n = Number(v) || 0;
  const step = (d: number) => setV(String(Math.max(0, n + d)));
  return (
    <Modal transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,.4)' }} onPress={onClose} />
      <View style={{ backgroundColor: '#fffbe0', padding: 18, gap: 12 }}>
        <Text style={s.title}>{item.item}</Text>
        <Text style={s.sub}>{item.manufacturer} · MRP ₹{num(item.mrp)} · ₹{money(item.rate)} per {item.unit} ({item.content}) · {num(max)} available</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <Button title="−" onPress={() => step(-1)} secondary style={{ width: 64 }} />
          <Input value={v} onChangeText={(t) => setV(t.replace(/\D/g, ''))} keyboardType="number-pad" style={{ flex: 1, textAlign: 'center', fontSize: 22 }} />
          <Button title="+" onPress={() => step(1)} secondary style={{ width: 64 }} />
        </View>
        {n > max && <Text style={{ color: C.bad }}>Only {num(max)} available — the order would be refused.</Text>}
        <Text style={s.sub}>Amount ₹{money(n * (item.rate ?? 0))}</Text>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {value > 0 && <Button title="Remove" secondary onPress={() => onSet(0)} style={{ flex: 1 }} />}
          <Button title="Set" onPress={() => onSet(n)} style={{ flex: 1 }} />
        </View>
      </View>
    </Modal>
  );
}

function ShortLinesError({ error }: { error: any }) {
  if (!error) return null;
  if (error instanceof ApiError && error.status === 409 && Array.isArray(error.details)) {
    return (
      <View style={s.error}>
        <Text style={{ color: '#8a1c1c', fontWeight: '700' }}>{error.message}</Text>
        {(error.details as any[]).map((d) => (
          <Text key={d.sku_id} style={{ color: '#8a1c1c' }}>• {d.item}: wanted {num(d.wanted)}, {d.reason === 'not enough stock' ? `only ${num(d.available)} available` : d.reason}</Text>
        ))}
      </View>
    );
  }
  return <ErrorText error={error.message} />;
}

export function OrderScreen() {
  const nav = useNavigation<any>();
  const { id } = useRoute<any>().params;
  const { data: o, error, loading, reload } = useLoad(() => api(`/orders/${id}`), [id]);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<any>(null);

  const act = async (path: string) => {
    setBusy(true);
    setActionError(null);
    try { await api(path, {}); reload(); } catch (e) { setActionError(e); } finally { setBusy(false); }
  };
  const confirmCancel = () => Alert.alert('Cancel order?', 'Everything not yet delivered will be cancelled and the stock released.',
    [{ text: 'No' }, { text: 'Cancel order', style: 'destructive', onPress: () => act(`/orders/${id}/cancel`) }]);

  if (!o) return error ? <ErrorText error={error} /> : <Loading />;
  return (
    <ScrollView style={s.screen} contentContainerStyle={s.pad} refreshControl={<RefreshControl refreshing={loading} onRefresh={reload} />}>
      <Card>
        <Text style={[s.title, { fontSize: 19 }]}>{o.store}</Text>
        <Text style={[s.sub, { marginBottom: 8 }]}>{o.area} · {o.district} · R{o.rate_tier}</Text>
        <Row label="Order" value={o.order_no ?? 'Draft (not reserved)'} />
        <Row label="Status" value={o.status === 'CLOSED' ? 'Delivered' : o.status.toLowerCase()} />
        <Row label="Boxes" value={`${num(o.boxes)} ordered · ${num(o.invoiced_boxes)} delivered · ${num(o.open_boxes)} open`} />
        <Row label="Value" value={`₹${money(o.value)}`} bold />
      </Card>
      <ShortLinesError error={actionError} />
      {o.status === 'SUBMITTED' && !o.can_change && <Text style={[s.sub, { marginBottom: 8 }]}>This order is on a truck; ask the office to change it.</Text>}
      {o.lines.map((l: any) => (
        <Card key={l.id} style={l.auto_reduced ? { backgroundColor: C.warnBg } : undefined}>
          <Text style={s.title}>{l.item}</Text>
          <Text style={s.sub}>{l.manufacturer} · MRP ₹{num(l.mrp)} · ₹{money(l.rate)}{l.rate_is_locked ? '' : ' (price fixed on submit)'}</Text>
          <Text style={{ marginTop: 4 }}>
            {num(l.qty_ordered)} ordered{l.qty_invoiced ? ` · ${num(l.qty_invoiced)} delivered` : ''}{l.qty_cancelled ? ` · ${num(l.qty_cancelled)} cancelled` : ''}
            {l.auto_reduced ? ` (${num(l.auto_reduced)} cut: stock went down)` : ''}
          </Text>
        </Card>
      ))}
      <View style={{ gap: 8, marginTop: 6 }}>
        {o.status === 'DRAFT' && o.can_change && <Button title="Submit & reserve" onPress={() => act(`/orders/${id}/submit`)} disabled={busy} />}
        {o.can_change && <Button title="Change items" secondary onPress={() => nav.navigate('BuildOrder', { store: { ...o, id: o.store_id, name: o.store }, order: o, title: o.store })} />}
        {o.can_change && <Button title="Cancel order" secondary onPress={confirmCancel} disabled={busy} />}
      </View>
    </ScrollView>
  );
}
