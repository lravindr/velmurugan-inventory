import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fmtDate, num, qs, todayIso, useLoad, pack, packaging } from '../api';
import { Empty, ErrorBox, ItemPackInput, Loading, NumberInput, PackagingSelect, Section, splitPack, useAction, useAuth, useCan, useIsTablet, useItemUnits } from '../components';

interface NewItem { name: string; unit: string; content: string; item_group: string }
interface Line { item_id: string; new_item: NewItem | null; mrp: string; expiry: string; qty: string }
const blankLine = (): Line => ({ item_id: '', new_item: null, mrp: '', expiry: '', qty: '' });
const NEW = 'new';
// Expiry is picked from this month up to 24 months ahead: food products don't keep longer (R30).
const EXPIRY_MONTHS = (() => {
  const [y, m] = todayIso().slice(0, 7).split('-').map(Number);
  return Array.from({ length: 25 }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 + i, 1));
    return { value: d.toISOString().slice(0, 7), label: d.toLocaleString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' }) };
  });
})();
// A new item starts as BOX of … PAK: only the name and the count need typing.
const blankItem = (): NewItem => ({ name: '', unit: 'BOX', content: 'PAK', item_group: '' });

export function Receive() {
  const can = useCan();
  const [date, setDate] = useState(todayIso());
  const [manufacturerId, setManufacturerId] = useState('');
  const [newMfr, setNewMfr] = useState('');
  const isNewMfr = manufacturerId === NEW;
  const mfrChosen = isNewMfr ? !!newMfr.trim() : !!manufacturerId;
  const [vehicle, setVehicle] = useState('');
  const [supInv, setSupInv] = useState('');
  const [supInvDate, setSupInvDate] = useState('');
  const [lines, setLines] = useState<Line[]>([blankLine()]);
  const [saved, setSaved] = useState<any>(null);
  const { busy, error, run, setError } = useAction();
  // The truck being unloaded (R11e): its header is fixed once the first part is sent; parts follow until "Truck done".
  const [truckId, setTruckId] = useState<number | null>(null);
  const trucks = useLoad(() => api<any[]>('/trucks'), []);
  const truck = trucks.data?.find((t: any) => t.id === truckId);
  const continueTruck = (t: any) => {
    setTruckId(t.id); setDate(String(t.receipt_date).slice(0, 10)); setVehicle(t.vehicle_no);
    setManufacturerId(t.manufacturer_id ? String(t.manufacturer_id) : NEW); setNewMfr(t.new_manufacturer ? t.manufacturer : '');
    setSupInv(t.supplier_invoice_no ?? ''); setSupInvDate(t.supplier_invoice_date ? String(t.supplier_invoice_date).slice(0, 10) : '');
    setLines([t.manufacturer_id ? blankLine() : { ...blankLine(), new_item: blankItem() }]); setSaved(null);
  };
  // A new manufacturer exists once the truck's first part is approved: its items can then be picked on later lines.
  useEffect(() => { if (truck?.manufacturer_id && manufacturerId === NEW) setManufacturerId(String(truck.manufacturer_id)); }, [truck?.manufacturer_id]);
  const resetTruck = () => {
    setTruckId(null); setVehicle(''); setManufacturerId(''); setNewMfr(''); setSupInv(''); setSupInvDate(''); setDate(todayIso()); setLines([blankLine()]);
  };

  const { data: manufacturers } = useLoad(() => api('/manufacturers'), []);
  const units = useItemUnits();
  const { data: items } = useLoad(
    () => (manufacturerId && !isNewMfr ? api(`/items${qs({ manufacturer_id: manufacturerId })}`) : Promise.resolve([])), [manufacturerId]);
  const receipts = useLoad(() => api('/receipts'), []);
  const waiting = useLoad(() => api('/receipt-requests'), []);
  const tablet = useIsTablet();
  const wide = tablet;   // on cards the item list has the full width: show the unit in every choice
  // Every active item + MRP is its own choice: "name · unit · ₹MRP" on cards; in the narrower laptop table just
  // "name · ₹MRP" (packaging and unit have their own columns), with the unit only where the same name and MRP repeat. An item never received yet (no MRP)
  // is picked by name and its MRP typed.
  const products: { value: string; label: string }[] = useMemo(() => {
    const list = ((items ?? []) as any[]).filter((i) => i.active).flatMap((i) => (i.skus?.length
      ? [...i.skus].sort((a: any, b: any) => a.mrp - b.mrp).map((k: any) => ({ i, mrp: Number(k.mrp) }))
      : [{ i, mrp: null as number | null }]));
    const key = (x: { i: any; mrp: number | null }) => `${x.i.name.trim().toUpperCase()}|${x.mrp}`;
    const seen = new Map<string, number>();
    list.forEach((x) => seen.set(key(x), (seen.get(key(x)) ?? 0) + 1));
    return list.map((x) => ({
      value: `${x.i.id}|${x.mrp ?? ''}`,
      label: [x.i.name, wide || seen.get(key(x))! > 1 ? pack(x.i) : '', x.mrp !== null ? `₹${num(x.mrp)}` : ''].filter(Boolean).join(' · '),
    }));
  }, [items, wide]);
  const itemById = useMemo(() => new Map((items ?? []).map((i: any) => [String(i.id), i])), [items]);

  // Filling in the last line opens an empty one below it, so there's no "add line" button.
  const started = (l: Line) => !!(l.item_id || l.new_item?.name.trim() || l.mrp || l.qty || l.expiry);
  const setLine = (n: number, patch: Partial<Line>) => setLines((ls) => {
    const next = ls.map((l, i) => (i === n ? { ...l, ...patch } : l));
    return started(next[next.length - 1]) ? [...next, isNewMfr ? { ...blankLine(), new_item: blankItem() } : blankLine()] : next;
  });
  // The truck header must be complete before the first send, the supplier invoice included.
  const missingHeader = !mfrChosen ? 'manufacturer' : !vehicle.trim() ? 'vehicle number' : !supInv.trim() ? 'supplier invoice number'
    : !supInvDate ? 'supplier invoice date' : '';
  const item = (l: Line): any => itemById.get(l.item_id);
  // An item never received yet has no MRP to pick: it's typed, as for a new item.
  const needsMrp = (l: Line) => !!l.new_item || (!!item(l) && !item(l).skus?.length);
  /** The inputs of one receipt line, laid out as a table row on a laptop and as a card on a tablet or phone. */
  const lineFields = (l: Line, n: number) => ({
    item: l.new_item ? (
      <div className="new-item">
        <input value={l.new_item.name} placeholder="New item name" autoFocus={!isNewMfr}
          onChange={(e) => setLine(n, { new_item: { ...l.new_item!, name: e.target.value } })} />
        <span><span className="tag warn">new item</span>{' '}
          {!isNewMfr && <button className="small link" onClick={() => setLine(n, { new_item: null, item_id: '' })}>pick existing</button>}</span>
      </div>
    ) : (
      <span className="row item-pick">
        {/* A product is item + packaging + unit + MRP (rule 18a): picking one fixes the MRP. */}
        <select value={l.item_id ? `${l.item_id}|${l.mrp}` : ''}
          onChange={(e) => { const [id, mrp] = e.target.value.split('|'); setLine(n, { item_id: id ?? '', mrp: mrp ?? '' }); }}>
          <option value="">Choose item…</option>
          {products.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
        </select>
        <button type="button" className="plus" title="New item — not in the list yet" aria-label="New item"
          onClick={() => setLine(n, { item_id: '', new_item: blankItem() })}>+</button>
      </span>
    ),
    packaging: l.new_item && <PackagingSelect value={l.new_item.unit} units={units} onChange={(v) => setLine(n, { new_item: { ...l.new_item!, unit: v } })} />,
    unit: l.new_item && <ItemPackInput value={l.new_item.content} units={units} onChange={(v) => setLine(n, { new_item: { ...l.new_item!, content: v } })} />,
    mrp: needsMrp(l) ? <NumberInput decimals={2} value={l.mrp} onChange={(v) => setLine(n, { mrp: v })} /> : l.mrp ? num(Number(l.mrp)) : '',
    expiry: (
      <select value={l.expiry} onChange={(e) => setLine(n, { expiry: e.target.value })}>
        <option value="">Month…</option>
        {EXPIRY_MONTHS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
      </select>
    ),
    qty: <NumberInput value={l.qty} onChange={(v) => setLine(n, { qty: v })} />,
    remove: lines.length > 1 && (n < lines.length - 1 || started(l))
      ? <button className="small danger remove" title="Remove this line" onClick={() => setLines((ls) => ls.filter((_, i) => i !== n))}>{tablet ? '✕' : 'Remove'}</button>
      : null,
  });
  const totalBoxes = lines.reduce((s, l) => s + (Number(l.qty) || 0), 0);

  // Sends the lines on screen as one part of the truck; with `done`, it also closes the truck (R11e).
  const send = async (done: boolean) => {
    const filled = lines.filter((l) => l.item_id || l.new_item?.name.trim() || l.qty || l.mrp);
    const newPackMissing = (l: Line) => !!l.new_item && !(l.new_item.unit && splitPack(l.new_item.content).count && splitPack(l.new_item.content).unit);
    const bad = filled.findIndex((l) => !(l.new_item ? l.new_item.name.trim() : l.item_id) || newPackMissing(l)
      || !l.mrp || !l.expiry || !(Number(l.qty) > 0));
    if (bad >= 0) return setError(new Error(`Line ${lines.indexOf(filled[bad]) + 1}: choose item (or name the new item with its packaging, unit and MRP), MRP, expiry and quantity`));
    if (!done && filled.length === 0) return setError(new Error('Add the lines to send'));
    const body = { lines: filled.map((l) => ({ ...(l.new_item ? { new_item: l.new_item } : { item_id: Number(l.item_id) }), mrp: Number(l.mrp),
      expiry: l.expiry, qty: Number(l.qty) })) };
    const result = await run(async () => {
      // The first send creates the truck (vehicle + date); the same vehicle and date again continues it.
      const id = truckId ?? (await api<any>('/trucks', { body: {
        receipt_date: date, ...(isNewMfr ? { new_manufacturer: { name: newMfr } } : { manufacturer_id: Number(manufacturerId) }), vehicle_no: vehicle,
        supplier_invoice_no: supInv, supplier_invoice_date: supInvDate } })).id;
      setTruckId(id);
      const r = await api<any>(`/trucks/${id}/${done ? 'done' : 'parts'}`, { body: body.lines.length || !done ? body : {} });
      return { ...r, done, boxes: body.lines.reduce((t, l) => t + l.qty, 0) };
    });
    if (result) {
      setSaved(result);
      if (done) resetTruck(); else setLines([isNewMfr && !truck?.manufacturer_id ? { ...blankLine(), new_item: blankItem() } : blankLine()]);
      trucks.reload(); receipts.reload(); waiting.reload();
    }
  };

  return (
    <>
      {saved && (
        <div className="notice no-print">
          {saved.deleted ? 'Nothing was received on that truck, so it was discarded.'
            : saved.done ? <>Truck done.{saved.last_part?.pending && ' The last lines were sent for approval.'} It is no longer open for more stock.</>
            : saved.receipt_no ? <>{num(saved.boxes)} box(es) are in on <b>{saved.receipt_no}</b> — print their labels now.{' '}
                <Link className="btn" to={`/receipts/${saved.id}/labels?part=${saved.request_id}`}>Print labels</Link>{' '}
                {saved.pending && <>Reps can order them once the Super Admin approves the prices. </>}
                Keep unloading, or click <b>Truck done</b> when the truck is empty.</> : null}
        </div>
      )}
      {!truckId && trucks.data && trucks.data.length > 0 && (
        <div className="notice no-print">
          Still unloading: {trucks.data.map((t: any) => (
            <button key={t.id} className="small" style={{ marginLeft: 6 }} onClick={() => continueTruck(t)}>
              Continue {t.vehicle_no} · {t.manufacturer} · {fmtDate(String(t.receipt_date).slice(0, 10))}</button>
          ))}
        </div>
      )}
      <Section title="Receive stock">
        <ErrorBox error={error} />
        <div className="form" style={{ gridTemplateColumns: '140px 1fr 140px 1fr', maxWidth: 900 }}>
          <label>Date</label><input type="date" value={date} max={todayIso()} disabled={!!truckId} onChange={(e) => setDate(e.target.value)} />
          <label>Manufacturer</label>
          {truckId ? <span className="row"><b>{truck?.manufacturer ?? newMfr}</b>{isNewMfr && <span className="tag warn">new</span>}</span>
          : isNewMfr ? (
            <span className="row">
              <input value={newMfr} onChange={(e) => setNewMfr(e.target.value.toUpperCase())} placeholder="New manufacturer name" autoFocus style={{ flex: 1 }} />
              <span className="tag warn">new</span>
              <button className="small link" onClick={() => { setManufacturerId(''); setNewMfr(''); setLines([blankLine()]); }}>pick existing</button>
            </span>
          ) : (
          <span className="row">
            <select value={manufacturerId} onChange={(e) => { setManufacturerId(e.target.value); setLines([blankLine()]); }} style={{ flex: 1 }}>
              <option value="">Choose…</option>
              {manufacturers?.filter((m: any) => m.active).map((m: any) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
            <button className="small secondary" onClick={() => { setManufacturerId(NEW); setLines([{ ...blankLine(), new_item: blankItem() }]); }}>+ New manufacturer</button>
          </span>
          )}
          <label>Vehicle no.</label><input value={vehicle} disabled={!!truckId} onChange={(e) => setVehicle(e.target.value.toUpperCase())} placeholder="TN29AB1234" />
          <span /><span />
          <label>Supplier invoice</label><input value={supInv} disabled={!!truckId} onChange={(e) => setSupInv(e.target.value)} placeholder="Invoice number" />
          <label>Invoice date</label><input type="date" value={supInvDate} max={date || todayIso()} disabled={!!truckId} onChange={(e) => setSupInvDate(e.target.value)} />
        </div>

        {manufacturerId && (tablet ? (
          // Tablet and phone: one card per line (item on top, then the fixed or new-item details, then expiry and qty).
          <div className="recv-cards">
            {lines.map((l, n) => {
              const f = lineFields(l, n);
              const last = n === lines.length - 1 && !started(l) && !l.new_item && lines.length > 1;
              return (
                <div key={n} className={'recv-card' + (l.new_item ? ' new' : '') + (last ? ' empty' : '')}>
                  <div className="top"><span className="recv-num">{n + 1}</span>{f.item}{f.remove}</div>
                  {l.new_item ? (
                    <div className="recv-grid">
                      <div className="f"><label>Packaging</label>{f.packaging}</div>
                      <div className="f"><label>Unit</label>{f.unit}</div>
                      <div className="f"><label>MRP</label>{f.mrp}</div>
                    </div>
                  ) : item(l) && (
                    <div className="chips">
                      <span className="chip">Packaging <b>{packaging(item(l))}</b></span><span className="chip">Unit <b>{pack(item(l))}</b></span>
                      {l.mrp && !needsMrp(l) ? <span className="chip">MRP <b>₹{num(Number(l.mrp))}</b></span> : null}
                    </div>
                  )}
                  {!l.new_item && item(l) && needsMrp(l) && <div className="recv-grid"><div className="f"><label>MRP</label>{f.mrp}</div></div>}
                  {(l.new_item || item(l)) && (
                    <div className="recv-grid">
                      <div className="f"><label>Expiry</label>{f.expiry}</div>
                      <div className="f"><label>Qty</label>{f.qty}</div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="table-wrap" style={{ marginTop: 14 }}>
            <table className="grid">
              <thead><tr>
                <th>#</th><th>Item</th><th>Packaging</th><th>Unit</th><th className="n">MRP</th><th>Expiry (month)</th><th className="n">Qty</th><th />
              </tr></thead>
              <tbody>
                {lines.map((l, n) => {
                  const f = lineFields(l, n);
                  return (
                    <tr key={n}>
                      <td>{n + 1}</td><td>{f.item}</td>
                      <td>{l.new_item ? f.packaging : packaging(item(l))}</td>
                      <td>{l.new_item ? f.unit : pack(item(l))}</td>
                      <td className="n">{f.mrp}</td><td>{f.expiry}</td><td className="n">{f.qty}</td><td>{f.remove}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ))}
        {truck && truck.parts.length > 0 && (
          <div className="table-wrap" style={{ marginTop: 10 }}>
            <table className="grid">
              <thead><tr><th>Part</th><th>Sent</th><th className="n">Lines</th><th className="n">Qty</th><th>Status</th></tr></thead>
              <tbody>{truck.parts.map((p: any, i: number) => (
                <tr key={p.id}><td>{i + 1}</td><td>{fmtDate(String(p.requested_at).slice(0, 10))}</td><td className="n">{p.lines}</td><td className="n">{num(p.boxes)}</td>
                  <td><span className={'tag ' + (p.status === 'APPROVED' ? 'ok' : p.status === 'PENDING' ? 'warn' : 'bad')}>{p.status.toLowerCase()}</span>
                    {p.reject_reason && <span className="muted"> · {p.reject_reason}</span>}
                    {truck.receipt_id && <> · <Link to={`/receipts/${truck.receipt_id}/labels?part=${p.id}`}>Labels</Link></>}</td></tr>
              ))}</tbody>
            </table>
          </div>
        )}
        <p className="muted" style={{ marginBottom: 0 }}>
          Each send puts the units in stock, labelled with their batch barcode — print the labels straight away.{' '}
          <b>+</b> beside an item starts a new item; a new line appears as you fill in the last one. Keep unloading and send more;
          click <b>Truck done</b> when the truck is empty. All parts go on the truck's one receipt.
          {!can('items.manage') && ' Reps can order them once a Super Admin approves the prices. New items get their group from an Admin later.'}</p>
        <div className="toolbar" style={{ marginTop: 10 }}>
          <span className="grow" />
          <span>Total qty: <b>{totalBoxes}</b></span>
          {missingHeader && <span className="muted">Enter the {missingHeader} to start</span>}
          <button disabled={busy || !!missingHeader} onClick={() => send(false)}>{busy ? 'Sending…' : can('items.manage') ? 'Put into stock' : 'Send for approval'}</button>
          <button className="secondary" disabled={busy || !!missingHeader} onClick={() => send(true)}
            title="Sends any lines on screen and closes the truck">Truck done</button>
        </div>
      </Section>

      {waiting.data && waiting.data.length > 0 && <WaitingReceipts list={waiting.data} onChange={waiting.reload} />}

      <Section title="Recent receipts" flush>
        <Loading loading={receipts.loading && !receipts.data} error={receipts.error} />
        {receipts.data && (receipts.data.length === 0 ? <Empty>No receipts yet</Empty> : (
          <div className="table-wrap">
            <table className="grid">
              <thead><tr><th>Receipt</th><th>Date</th><th>Manufacturer</th><th>Vehicle</th><th>Supplier inv.</th>
                <th className="n">Lines</th><th className="n">Qty</th><th>By</th><th /></tr></thead>
              <tbody>
                {receipts.data.map((r: any) => (
                  <tr key={r.id}>
                    <td>{r.receipt_no}</td><td>{fmtDate(r.receipt_date)}</td><td>{r.manufacturer ?? <i>Opening stock</i>}</td>
                    <td>{r.vehicle_no}</td><td>{r.supplier_invoice_no ?? ''}{r.supplier_invoice_date ? ` · ${fmtDate(r.supplier_invoice_date)}` : ''}</td>
                    <td className="n">{num(r.lines)}</td><td className="n">{num(r.boxes)}</td><td>{r.received_by}</td>
                    <td><Link to={`/receipts/${r.id}/labels`}>Labels</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </Section>
    </>
  );
}

/** Receipts waiting for a Super Admin (R11b). */
function WaitingReceipts({ list }: { list: any[]; onChange: () => void }) {
  const can = useCan();
  return (
    <Section title="Waiting for price approval (labelled, not yet orderable)" flush>
      <div className="table-wrap">
        <table className="grid">
          <thead><tr><th>Entered</th><th>By</th><th>Receipt</th><th>Manufacturer</th><th>Vehicle</th><th>Items</th><th className="n">Qty</th><th /></tr></thead>
          <tbody>
            {list.map((r) => (
              <tr key={r.id}>
                <td>{fmtDate(r.payload.receipt_date)}</td><td>{r.requested_by}</td><td>{r.receipt_no}</td><td>{r.manufacturer}</td><td>{r.payload.vehicle_no}</td>
                <td>{[...new Set(r.payload.lines.map((l: any) => l.item?.name ?? l.new_item?.name))].join(', ')}</td>
                <td className="n">{num(r.payload.lines.reduce((s: number, l: any) => s + l.qty, 0))}</td>
                <td className="row">
                  {r.receipt_id && <Link className="btn small secondary" to={`/receipts/${r.receipt_id}/labels?part=${r.id}`}>Labels</Link>}
                  {can('items.manage') && <Link className="btn small" to="/rate-approvals">Review</Link>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  );
}
