import { useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiError, api, fmtDateTime, money, num, qs, useLoad, pack, packaging, packLine } from '../api';
import { Empty, ErrorBox, Loading, Modal, NumberInput, Section, useAction, useCan, useIsPhone } from '../components';

const STATUS_TAG: Record<string, string> = { DRAFT: 'grey', SUBMITTED: 'warn', CLOSED: 'ok', CANCELLED: 'grey' };
/** Where an order is in its life (R3): open with the rep → with the Delivery Agent → loaded → invoiced. */
export function orderStage(o: any): { text: string; tag: string } {
  if (o.status === 'CLOSED') return { text: 'invoiced', tag: 'ok' };
  if (o.status === 'CANCELLED') return { text: 'cancelled', tag: 'grey' };
  if (o.delivery_note_status === 'LOADED') return { text: 'loaded — invoice it', tag: 'ok' };
  if (o.delivery_note_status === 'OPEN') return { text: o.delivery_agent ? `loading · ${o.delivery_agent}` : 'with Delivery Agents', tag: 'grey' };
  return { text: 'open', tag: 'warn' };
}
const Stage = ({ o }: { o: any }) => { const st = orderStage(o); return <span className={`tag ${st.tag}`}>{st.text}</span>; };

export function Orders() {
  const can = useCan();
  const phone = useIsPhone();
  const [status, setStatus] = useState('OPEN');
  const [districtId, setDistrictId] = useState('');
  const [q, setQ] = useState('');
  const [stale, setStale] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const [editing, setEditing] = useState<any>(null);
  const districts = useLoad(() => api('/districts'), []);
  const { data, loading, error, reload } = useLoad(
    () => api(`/orders${qs({ status, district_id: districtId, q, stale })}`), [status, districtId, q, stale]);

  return (
    <>
      <Section title="Orders" actions={<button className="small" onClick={() => setEditing({})}>+ New order</button>}>
        <div className="toolbar">
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="OPEN">Not invoiced yet</option><option value="CLOSED">Invoiced</option><option value="CANCELLED">Cancelled</option>
            <option value="">All</option>
          </select>
          {can('orders.all') && <select value={districtId} onChange={(e) => setDistrictId(e.target.value)}>
            <option value="">All districts</option>
            {districts.data?.filter((d: any) => d.store_count > 0).map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>}
          <input placeholder="Store or order no." value={q} onChange={(e) => setQ(e.target.value)} />
          <label className="row"><input type="checkbox" checked={stale} onChange={(e) => setStale(e.target.checked)} /> Only older than 7 days</label>
          <span className="grow" />
          {data && <span className="muted">{num(data.length)} orders</span>}
        </div>
        <Loading loading={loading && !data} error={error} />
        {data && (data.length === 0 ? <Empty>No orders</Empty> : phone ? (
          <div className="cards">
            {data.map((o: any) => (
              <button key={o.id} className={'card' + (o.stale ? ' pending' : '')} onClick={() => setOpenId(o.id)}>
                <div className="line"><span className="t">{o.store}</span><b>₹{money(o.value)}</b></div>
                <div className="s">{o.order_no} · {o.area} · {num(o.boxes)} units{can('orders.all') ? ` · ${o.rep}` : ''}</div>
                <div className="s">{fmtDateTime(o.submitted_at ?? o.created_at)} <Stage o={o} />
                  {o.stale && <span className="tag warn" style={{ marginLeft: 4 }}>old</span>}
                  {o.auto_reduced > 0 && <span className="tag bad" style={{ marginLeft: 4 }}>reduced</span>}</div>
              </button>
            ))}
          </div>
        ) : (
          <div className="table-wrap">
            <table className="grid">
              <thead><tr><th>Order</th><th>Date</th><th>Store</th><th>Area</th><th>District</th><th>Rep</th>
                <th className="n">Qty</th><th className="n">Open</th><th className="n">Value ₹</th><th>Stage</th></tr></thead>
              <tbody>
                {data.map((o: any) => (
                  <tr key={o.id} className={'click' + (o.stale ? ' pending' : '')} onClick={() => setOpenId(o.id)}>
                    <td>{o.order_no}</td><td>{fmtDateTime(o.submitted_at ?? o.created_at)}</td>
                    <td>{o.store}</td><td>{o.area}</td><td>{o.district}</td><td>{o.rep}</td>
                    <td className="n">{num(o.boxes)}</td><td className="n">{num(o.open_boxes)}</td><td className="n">{money(o.value)}</td>
                    <td><Stage o={o} />
                      {o.stale && <span className="tag warn" style={{ marginLeft: 4 }}>old</span>}
                      {o.auto_reduced > 0 && <span className="tag bad" style={{ marginLeft: 4 }}>reduced</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </Section>
      {openId && <OrderDetail id={openId} onClose={() => setOpenId(null)} onChanged={reload}
        onEdit={(o) => { setOpenId(null); setEditing(o); }} />}
      {editing && <OrderEditor order={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
    </>
  );
}

function OrderDetail({ id, onClose, onChanged, onEdit }: { id: number; onClose: () => void; onChanged: () => void; onEdit: (o: any) => void }) {
  const can = useCan();
  const phone = useIsPhone();
  const nav = useNavigate();
  const { data: o, loading, error, reload } = useLoad(() => api(`/orders/${id}`), [id]);
  const action = useAction();
  const [confirmCancel, setConfirmCancel] = useState(false);
  const act = async (path: string) => {
    const r = await action.run(() => api<any>(path, { method: 'POST' }));
    if (r) { reload(); onChanged(); }
    return r;
  };
  const invoice = async () => {
    const r = await act(`/loads/${o.delivery_note_id}/invoice`);
    if (r?.invoices?.[0]) nav(`/invoices/${r.invoices[0].id}`);
  };
  return (
    <Modal wide title={o ? `${o.order_no} · ${o.store}` : 'Order'} onClose={onClose}
      actions={o && <>
        {o.can_change && (confirmCancel
          ? <><span>Cancel this order and release its stock?</span><button className="danger" disabled={action.busy} onClick={() => act(`/orders/${id}/cancel`)}>Yes, cancel</button>
              <button className="secondary" onClick={() => setConfirmCancel(false)}>No</button></>
          : <button className="danger" onClick={() => setConfirmCancel(true)}>Cancel order</button>)}
        {o.can_change && <button className="secondary" onClick={() => onEdit(o)}>Change quantities</button>}
        {o.delivery_note_id && <Link className="btn secondary" to={`/loads/${o.delivery_note_id}/sheet`}>Delivery Note {o.delivery_note_no}</Link>}
        {o.can_hand_off && <button disabled={action.busy} onClick={() => act(`/orders/${id}/delivery-note`)}>Generate Delivery Note</button>}
        {o.can_invoice && <button disabled={action.busy} onClick={invoice}>Generate invoice</button>}
      </>}>
      <Loading loading={loading} error={error} />
      <ShortLines error={action.error} />
      {o && (
        <>
          <p style={{ marginTop: 0 }}>{o.area} · {o.district} · rate R{o.rate_tier} · rep {o.rep} · <Stage o={o} />
            {o.submitted_at && <> · taken {fmtDateTime(o.submitted_at)}</>}</p>
          <p className="muted">{o.can_change ? 'Everything on this order is reserved. Generate the Delivery Note when the customer confirms; after that it can\'t be changed.'
            : o.delivery_note_status === 'OPEN' ? 'With the Delivery Agents: they load it and may reduce or remove items, then confirm it.'
            : o.delivery_note_status === 'LOADED' ? 'Loaded and confirmed. Generate the invoice for what was loaded.' : ''}</p>
          {phone ? (
            <div className="cards">
              {o.lines.map((l: any) => (
                <div key={l.id} className={'card' + (l.auto_reduced ? ' pending' : '')}>
                  <div className="line"><span className="t">{l.item}</span><b>₹{money((l.qty_ordered - l.qty_cancelled) * (l.rate ?? 0))}</b></div>
                  <div className="s">{l.manufacturer} · MRP {num(l.mrp)} · {num(l.qty_ordered)} × ₹{money(l.rate)}{!l.rate_is_locked && ' *'}</div>
                  <div className="s">open <b>{num(l.open_qty)}</b>{l.qty_invoiced ? ` · invoiced ${num(l.qty_invoiced)}` : ''}
                    {l.qty_cancelled ? ` · cancelled ${num(l.qty_cancelled)}` : ''}{l.on_open_load ? ` · on Delivery Note ${num(l.on_open_load)}` : ''}
                    {l.auto_reduced > 0 && <span className="tag bad" style={{ marginLeft: 4 }}>auto-cut {num(l.auto_reduced)}</span>}</div>
                </div>
              ))}
              <div className="line" style={{ padding: '4px 2px', fontSize: 16 }}><b>Total</b><b>₹{money(o.value)}</b></div>
            </div>
          ) : (
          <div className="table-wrap">
            <table className="grid">
              <thead><tr><th>Company</th><th>Item</th><th className="n">MRP</th><th className="n">Ordered</th><th className="n">Invoiced</th>
                <th className="n">Cancelled</th><th className="n">Open</th><th className="n">On Delivery Note</th><th className="n">Rate</th><th className="n">Amount</th></tr></thead>
              <tbody>
                {o.lines.map((l: any) => (
                  <tr key={l.id} className={l.auto_reduced ? 'pending' : ''}>
                    <td>{l.manufacturer}</td><td>{l.item}</td><td className="n">{num(l.mrp)}</td><td className="n">{num(l.qty_ordered)}</td>
                    <td className="n">{num(l.qty_invoiced) || ''}</td>
                    <td className="n">{l.qty_cancelled ? num(l.qty_cancelled) : ''}{l.auto_reduced > 0 && <span className="tag bad" title="Cut because stock went down" style={{ marginLeft: 4 }}>auto {num(l.auto_reduced)}</span>}</td>
                    <td className="n"><b>{num(l.open_qty)}</b></td><td className="n">{l.on_open_load ? num(l.on_open_load) : ''}</td>
                    <td className="n">{money(l.rate)}{!l.rate_is_locked && <span className="muted"> *</span>}</td>
                    <td className="n">{money((l.qty_ordered - l.qty_cancelled) * (l.rate ?? 0))}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><td colSpan={9} className="n"><b>Total</b></td><td className="n"><b>₹{money(o.value)}</b></td></tr></tfoot>
            </table>
          </div>
          )}
          {o.invoices.length > 0 && <p>Invoices: {o.invoices.map((v: any) => can('invoices.view')
            ? <Link key={v.id} to={`/invoices/${v.id}`} style={{ marginRight: 10 }}>{v.invoice_no}</Link>
            : <span key={v.id} style={{ marginRight: 10 }}>{v.invoice_no}</span>)}</p>}
        </>
      )}
    </Modal>
  );
}

/** Shows the "these lines are short" list from a 409 on submit or edit. */
export function ShortLines({ error }: { error: unknown }) {
  if (!(error instanceof ApiError) || error.status !== 409 || !Array.isArray(error.details)) return <ErrorBox error={error} />;
  return (
    <div className="error">
      {error.message}
      <ul>{(error.details as any[]).map((d) => (
        <li key={d.sku_id}>{d.item} (MRP {num(d.mrp)}): wanted {num(d.wanted)}, {d.reason === 'not enough stock' ? `only ${num(d.available)} available` : d.reason}</li>
      ))}</ul>
    </div>
  );
}

/**
 * New order, or change an open one (R2, R13). Nothing waits for a Save: picking the store creates the order, and every
 * quantity change is sent at once and reserved (or released) straight away, so everyone sees the new availability.
 * A change that isn't available is refused and the quantity goes back to what is reserved.
 */
function OrderEditor({ order, onClose, onSaved }: { order: any; onClose: () => void; onSaved: () => void }) {
  const phone = useIsPhone();
  const isNew = !order.id;
  const [orderId, setOrderIdState] = useState<number | null>(order.id ?? null);
  const orderIdRef = useRef<number | null>(order.id ?? null);
  const setOrderId = (id: number) => { orderIdRef.current = id; setOrderIdState(id); };
  const [mfr, setMfr] = useState('');
  const [group, setGroup] = useState('');
  const [storeId, setStoreId] = useState<number | null>(order.store_id ?? null);
  const [storeQ, setStoreQ] = useState('');
  const [itemQ, setItemQ] = useState('');
  const startQty = () => Object.fromEntries((order.lines ?? []).filter((l: any) => l.open_qty > 0).map((l: any) => [l.sku_id, String(l.open_qty)]));
  const [qty, setQty] = useState<Record<number, string>>(startQty);
  const reserved = useRef<Record<number, string>>(startQty());   // what the server holds for this order
  const qtyRef = useRef(qty);
  qtyRef.current = qty;
  const [savedAt, setSavedAt] = useState<string>('');
  const save = useAction();
  const stores = useLoad(() => (isNew && storeQ.length >= 2 ? api(`/stores${qs({ q: storeQ })}`) : Promise.resolve([])), [storeQ]);
  const catalogue = useLoad(() => (storeId ? api(`/order-items${qs({ store_id: storeId })}`) : Promise.resolve([])), [storeId]);
  // Items once listed stay known, so an item this order took the last units of doesn't vanish from the screen.
  const known = useRef(new Map<number, any>());
  for (const x of catalogue.data ?? []) known.current.set(x.sku_id, x);
  const store = isNew ? stores.data?.find((s: any) => s.id === storeId) : order;

  // Items already on the order stay visible even if they have no free stock now.
  const items = useMemo(() => {
    const fresh = new Map((catalogue.data ?? []).map((x: any) => [x.sku_id, x]));
    const list: any[] = [...(catalogue.data ?? []), ...[...known.current.values()].filter((x) => !fresh.has(x.sku_id) && Number(qty[x.sku_id]) > 0)
      .map((x) => ({ ...x, available_qty: 0 }))];
    for (const l of order.lines ?? []) {
      if (!list.some((x) => x.sku_id === l.sku_id)) list.push({ sku_id: l.sku_id, manufacturer: l.manufacturer, item: l.item, mrp: l.mrp, unit: l.unit, content: l.content, rate: l.rate, available_qty: 0 });
    }
    const term = itemQ.trim().toLowerCase();
    // Items already chosen always stay listed; others appear only once a company is picked, then group → search narrow it.
    return list.filter((x) => Number(qty[x.sku_id]) > 0 || (!!mfr && x.manufacturer === mfr && (!group || x.item_group === group)
      && (!term || `${x.manufacturer} ${x.item} ${x.item_group ?? ''}`.toLowerCase().includes(term))));
  }, [catalogue.data, itemQ, qty, order.lines, mfr, group]);
  const companies = useMemo(() => [...new Set<string>((catalogue.data ?? []).map((x: any) => x.manufacturer))].sort(), [catalogue.data]);
  const groups = useMemo(() => (!mfr ? [] : [...new Set<string>((catalogue.data ?? [])
    .filter((x: any) => x.manufacturer === mfr && x.item_group).map((x: any) => x.item_group))].sort()), [catalogue.data, mfr]);
  const setBoxes = (skuId: number, v: number) => commit(skuId, v > 0 ? String(v) : '');

  const lines = Object.entries(qty).map(([sku, q]) => ({ sku_id: Number(sku), qty: Number(q) || 0 }));
  const chosen = lines.filter((l) => l.qty > 0);
  const total = chosen.reduce((s, l) => s + l.qty * (items.find((x) => x.sku_id === l.sku_id)?.rate ?? 0), 0);

  // Sends one item's new quantity at once; the server reserves or releases it (all of the order's lines are sent, the
  // server applies only what changed). Refused → back to what is reserved, with the reason shown.
  const pending = useRef<Promise<unknown>>(Promise.resolve());
  const refused = useRef(false);
  const commit = (skuId: number, value: string) => {
    pending.current = pending.current.then(() => save1(skuId, value));   // one change at a time, in order
    return pending.current;
  };
  const save1 = async (skuId: number, value: string) => {
    if ((reserved.current[skuId] ?? '') === value) { setQty((q) => ({ ...q, [skuId]: value })); return; }
    const next = { ...reserved.current, [skuId]: value };
    setQty((q) => ({ ...q, [skuId]: value }));
    const ok = await save.run(async () => {
      const body = { lines: Object.entries(next).map(([sku, q]) => ({ sku_id: Number(sku), qty: Number(q) || 0 })) };
      let id = orderIdRef.current;
      if (!id) { id = (await api<any>('/orders', { body: { store_id: storeId, ...body } })).id as number; setOrderId(id); }
      else await api(`/orders/${id}/lines`, { method: 'PUT', body });
      return true;
    });
    refused.current = !ok;
    if (ok) { reserved.current = next; setSavedAt(new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })); }
    else setQty((q) => ({ ...q, [skuId]: reserved.current[skuId] ?? '' }));
    catalogue.reload();
  };
  // Typing a quantity: reserved when the box is left (or Enter).
  const typed = (skuId: number) => ({
    value: qty[skuId] ?? '',
    onChange: (v: string) => setQty({ ...qty, [skuId]: v }),
    onBlur: () => commit(skuId, qty[skuId] ?? ''),
    onKeyDown: (e: any) => { if (e.key === 'Enter') commit(skuId, qty[skuId] ?? ''); },
  });
  // Closing refreshes the list when this screen created or changed an order (changes are already saved).
  // Done right after typing: the change is sent as the box is left, so wait for it before closing.
  const finish = async () => {
    // Anything typed but not yet sent (e.g. Done clicked straight from the box) is saved first.
    for (const [sku, q] of Object.entries(qtyRef.current)) if ((reserved.current[Number(sku)] ?? '') !== (q ?? '')) commit(Number(sku), q ?? '');
    await pending.current;
    if (refused.current) return;   // a refused change stays on screen with its reason
    return orderIdRef.current ? onSaved() : onClose();
  };

  return (
    <Modal wide title={isNew && !orderId ? 'New order' : `${isNew ? 'New order' : order.order_no} · ${store?.store ?? store?.name ?? order.store}`} onClose={finish}
      actions={<>
        <span style={{ marginRight: 'auto' }}>{num(chosen.length)} items · {num(chosen.reduce((s, l) => s + l.qty, 0))} units · <b>₹{money(total)}</b>
          {save.busy ? <span className="muted"> · reserving…</span> : savedAt && <span className="muted"> · all reserved ({savedAt})</span>}</span>
        <button onClick={finish}>Done</button>
      </>}>
      <ShortLines error={save.error} />
      {isNew && !storeId && (
        <>
          <input placeholder="Search store (at least 2 letters)" value={storeQ} onChange={(e) => setStoreQ(e.target.value)} autoFocus style={{ width: phone ? '100%' : 320 }} />
          {phone ? (
            <div className="cards" style={{ marginTop: 8 }}>
              {stores.data?.map((s: any) => (
                <button key={s.id} className="card" onClick={() => setStoreId(s.id)}>
                  <div className="t">{s.name}</div><div className="s">{s.area} · {s.district} · R{s.rate_tier}</div>
                </button>
              ))}
            </div>
          ) : (
          <div className="table-wrap" style={{ maxHeight: 300, marginTop: 8 }}>
            <table className="grid"><tbody>
              {stores.data?.map((s: any) => (
                <tr key={s.id} className="click" onClick={() => setStoreId(s.id)}>
                  <td>{s.name}</td><td>{s.area}</td><td>{s.district}</td><td>R{s.rate_tier}</td>
                </tr>
              ))}
            </tbody></table>
          </div>
          )}
        </>
      )}
      {storeId && (
        <>
          <p style={{ marginTop: 0 }}><b>{store?.store ?? store?.name}</b> · {store?.area} · {store?.district} · prices at R{store?.rate_tier}
            {isNew && !orderId && <button className="small link" style={{ marginLeft: 8 }} onClick={() => { setStoreId(null); setQty({}); }}>change store</button>}</p>
          <p className="muted" style={{ marginTop: 0 }}>Each quantity is reserved as soon as you enter it (leave the box or press Enter); 0 removes the item.</p>
          <div className="toolbar">
            <select value={mfr} onChange={(e) => { setMfr(e.target.value); setGroup(''); setItemQ(''); }}>
              <option value="">Choose company…</option>
              {companies.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
            {groups.length > 0 && <select value={group} onChange={(e) => setGroup(e.target.value)}>
              <option value="">All groups</option>
              {groups.map((g) => <option key={g} value={g}>{g}</option>)}
            </select>}
            {mfr && <input placeholder={`Search ${mfr} items`} value={itemQ} onChange={(e) => setItemQ(e.target.value)} style={{ width: phone ? undefined : 320 }} />}
          </div>
          {!mfr && catalogue.data && catalogue.data.length > 0 && (
            <p className="muted">{chosen.length > 0 ? 'Your chosen items are below. ' : ''}Choose a company to see its items.</p>
          )}
          <Loading loading={catalogue.loading && !catalogue.data} error={catalogue.error} />
          {catalogue.data && items.length === 0 && (mfr || catalogue.data.length === 0) && (
            <div className="error">
              {catalogue.data.length === 0
                ? 'No items can be ordered yet: only items with rates set and stock available are listed. Stock appears here once a receipt is approved.'
                : itemQ ? `No ${mfr} items match "${itemQ}".` : `${mfr} has nothing in stock to order.`}
            </div>
          )}
          {items.length === 0 ? null : phone ? (
            <div className="cards">
              {items.slice(0, 200).map((x) => {
                const n = Number(qty[x.sku_id]) || 0;
                return (
                  <div key={x.sku_id} className={'card' + (n > 0 ? ' ok' : '')}>
                    <div className="t">{x.item}</div>
                    <div className="s">{x.manufacturer}{x.item_group ? ` › ${x.item_group}` : ''} · {packLine(x)}</div>
                    <div className="line" style={{ marginTop: 6 }}>
                      <span>MRP {num(x.mrp)} · <b>₹{money(x.rate)}</b><div className="s">{num(x.available_qty)} available</div></span>
                      <span className="stepper">
                        <button type="button" className="secondary" disabled={n === 0} onClick={() => setBoxes(x.sku_id, n - 1)} aria-label="One less">−</button>
                        <NumberInput className="" {...typed(x.sku_id)} placeholder="0" />
                        <button type="button" onClick={() => setBoxes(x.sku_id, n + 1)} aria-label="One more">+</button>
                      </span>
                    </div>
                  </div>
                );
              })}
              {items.length > 200 && <p className="muted">Showing 200 of {num(items.length)} — pick a group or search.</p>}
            </div>
          ) : (
          <div className="table-wrap" style={{ maxHeight: '55vh' }}>
            <table className="grid">
              <thead><tr><th>Company</th><th>Item</th><th>Packaging</th><th>Unit</th><th className="n">MRP</th><th className="n">Rate</th><th className="n">Available</th><th className="n">Qty</th></tr></thead>
              <tbody>
                {items.slice(0, 400).map((x) => (
                  <tr key={x.sku_id} className={Number(qty[x.sku_id]) > 0 ? 'ok' : ''}>
                    <td>{x.manufacturer}</td><td>{x.item}</td><td>{packaging(x)}</td><td>{pack(x)}</td><td className="n">{num(x.mrp)}</td>
                    <td className="n">{money(x.rate)}</td><td className="n">{num(x.available_qty)}</td>
                    <td className="n"><NumberInput {...typed(x.sku_id)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          )}
          {!phone && items.length > 400 && <p className="muted">Showing 400 of {num(items.length)} — search to narrow down.</p>}
        </>
      )}
    </Modal>
  );
}
