import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fmtDate, num, qs, todayIso, useLoad } from '../api';
import { Empty, ErrorBox, Loading, NumberInput, Section, useAction, useAuth, useCan } from '../components';

interface NewItem { name: string; unit: string; content: string; item_group: string }
interface Line { item_id: string; new_item: NewItem | null; mrp: string; expiry: string; qty: string; cost_per_box: string }
const blankLine = (): Line => ({ item_id: '', new_item: null, mrp: '', expiry: '', qty: '', cost_per_box: '' });
const NEW = 'new';
// Expiry is picked from this month up to 24 months ahead: food products don't keep longer (R30).
const EXPIRY_MONTHS = (() => {
  const [y, m] = todayIso().slice(0, 7).split('-').map(Number);
  return Array.from({ length: 25 }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 + i, 1));
    return { value: d.toISOString().slice(0, 7), label: d.toLocaleString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' }) };
  });
})();
const blankItem = (): NewItem => ({ name: '', unit: 'BOX', content: '', item_group: '' });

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
  const { data: items } = useLoad(
    () => (manufacturerId && !isNewMfr ? api(`/items${qs({ manufacturer_id: manufacturerId })}`) : Promise.resolve([])), [manufacturerId]);
  const receipts = useLoad(() => api('/receipts'), []);
  const waiting = useLoad(() => api('/receipt-requests'), []);
  const itemById = useMemo(() => new Map((items ?? []).map((i: any) => [String(i.id), i])), [items]);

  // A new item goes into the first untouched line, or a line of its own.
  const addNewItem = () => setLines((ls) => {
    const blank = ls.findIndex((l) => !l.item_id && !l.new_item && !l.mrp && !l.qty);
    return blank >= 0 ? ls.map((l, i) => (i === blank ? { ...l, new_item: blankItem() } : l)) : [...ls, { ...blankLine(), new_item: blankItem() }];
  });
  const setLine = (n: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, i) => (i === n ? { ...l, ...patch } : l)));
  const totalBoxes = lines.reduce((s, l) => s + (Number(l.qty) || 0), 0);

  // Sends the lines on screen as one part of the truck; with `done`, it also closes the truck (R11e).
  const send = async (done: boolean) => {
    const filled = lines.filter((l) => l.item_id || l.new_item?.name.trim() || l.qty || l.mrp);
    const bad = filled.findIndex((l) => !(l.new_item ? l.new_item.name.trim() : l.item_id)
      || !l.mrp || !l.expiry || !(Number(l.qty) > 0) || l.cost_per_box === '');
    if (bad >= 0) return setError(new Error(`Line ${lines.indexOf(filled[bad]) + 1}: choose item (or name the new item), MRP, expiry, boxes and cost per box`));
    if (!done && filled.length === 0) return setError(new Error('Add the lines to send'));
    const body = { lines: filled.map((l) => ({ ...(l.new_item ? { new_item: l.new_item } : { item_id: Number(l.item_id) }), mrp: Number(l.mrp),
      expiry: l.expiry, qty: Number(l.qty), cost_per_box: Number(l.cost_per_box) })) };
    const result = await run(async () => {
      // The first send creates the truck (vehicle + date); the same vehicle and date again continues it.
      const id = truckId ?? (await api<any>('/trucks', { body: {
        receipt_date: date, ...(isNewMfr ? { new_manufacturer: { name: newMfr } } : { manufacturer_id: Number(manufacturerId) }), vehicle_no: vehicle,
        supplier_invoice_no: supInv || null, supplier_invoice_date: supInvDate || null } })).id;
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
            : saved.done ? <>Truck done.{saved.last_part?.pending && ' The last lines were sent for approval.'} It is no longer open for more boxes.</>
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
          <label>Supplier invoice</label><input value={supInv} disabled={!!truckId} onChange={(e) => setSupInv(e.target.value)} placeholder="optional" />
          <label>Invoice date</label><input type="date" value={supInvDate} disabled={!!truckId} onChange={(e) => setSupInvDate(e.target.value)} />
        </div>

        {manufacturerId && (
          <div className="table-wrap" style={{ marginTop: 14 }}>
            <table className="grid">
              <thead><tr>
                <th>#</th><th>Item</th><th>Unit (contents)</th><th className="n">MRP</th><th>Expiry (month)</th><th className="n">Boxes</th>
                <th className="n">Cost / box *</th><th />
              </tr></thead>
              <tbody>
                {lines.map((l, n) => {
                  const item: any = itemById.get(l.item_id);
                  return (
                    <tr key={n}>
                      <td>{n + 1}</td>
                      <td>
                        {l.new_item ? (
                          <div style={{ display: "flex", flexDirection: "column", gap: 4, width: 260 }}>
                            <input value={l.new_item.name} placeholder="New item name" autoFocus={!isNewMfr}
                              onChange={(e) => setLine(n, { new_item: { ...l.new_item!, name: e.target.value } })} />
                            <span><span className="tag warn">new item</span>{' '}
                              {!isNewMfr && <button className="small link" onClick={() => setLine(n, { new_item: null, item_id: '' })}>pick existing</button>}</span>
                          </div>
                        ) : (
                          <select value={l.item_id} style={{ width: 260 }} onChange={(e) => setLine(n, { item_id: e.target.value, mrp: '' })}>
                            <option value="">Choose item…</option>
                            {items?.filter((i: any) => i.active).map((i: any) => <option key={i.id} value={i.id}>{i.name}</option>)}
                          </select>
                        )}
                      </td>
                      <td>{l.new_item ? (
                        // One unit and what it holds — e.g. "BOX of 24 JAR" — on one line, so it reads as one box type.
                        <span className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                          <input value={l.new_item.unit} placeholder="BOX" title="Unit (what is counted): BOX, PACKET, CASE…" list="receive-units" style={{ width: 80 }}
                            onChange={(e) => setLine(n, { new_item: { ...l.new_item!, unit: e.target.value.toUpperCase() } })} />
                          <span className="muted">of</span>
                          <input value={l.new_item.content} placeholder="e.g. 24 JAR" title="What one unit contains" style={{ width: 100 }}
                            onChange={(e) => setLine(n, { new_item: { ...l.new_item!, content: e.target.value.toUpperCase() } })} />
                        </span>
                      ) : item ? `${item.unit} (${item.content})` : ''}</td>
                      <td className="n">
                        <NumberInput decimals={2} list={`mrps-${n}`} value={l.mrp} onChange={(v) => setLine(n, { mrp: v })} />
                        <datalist id={`mrps-${n}`}>{item?.skus.map((s: any) => <option key={s.id} value={s.mrp} />)}</datalist>
                        {item && l.mrp && !item.skus.some((s: any) => s.mrp === Number(l.mrp)) && <div><span className="tag warn">new MRP</span></div>}
                      </td>
                      <td><select value={l.expiry} onChange={(e) => setLine(n, { expiry: e.target.value })}>
                        <option value="">Month…</option>
                        {EXPIRY_MONTHS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                      </select></td>
                      <td className="n"><NumberInput value={l.qty} onChange={(v) => setLine(n, { qty: v })} /></td>
                      <td className="n"><NumberInput decimals={2} value={l.cost_per_box}
                        onChange={(v) => setLine(n, { cost_per_box: v })} placeholder="₹ per box" /></td>
                      <td>{lines.length > 1 && <button className="small danger" onClick={() => setLines((ls) => ls.filter((_, i) => i !== n))}>Remove</button>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <datalist id="receive-units">{['BOX', 'PACKET', 'CASE', 'BAG', 'JAR', 'TRAY', 'BUNDLE'].map((u) => <option key={u} value={u} />)}</datalist>
          </div>
        )}
        {truck && truck.parts.length > 0 && (
          <div className="table-wrap" style={{ marginTop: 10 }}>
            <table className="grid">
              <thead><tr><th>Part</th><th>Sent</th><th className="n">Lines</th><th className="n">Boxes</th><th>Status</th></tr></thead>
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
          Each send puts the boxes in stock with their own labels — print them straight away. Keep unloading and send more;
          click <b>Truck done</b> when the truck is empty. All parts go on the truck's one receipt.
          {!can('items.manage') && ' Reps can order the boxes once a Super Admin approves the prices. New items get their group from an Admin later.'}</p>
        <div className="toolbar" style={{ marginTop: 10 }}>
          {!isNewMfr && <button className="secondary" disabled={!manufacturerId} onClick={() => setLines((ls) => [...ls, blankLine()])}>+ Add line</button>}
          <button className="secondary" disabled={!manufacturerId} onClick={addNewItem}>+ New item</button>
          <span className="grow" />
          <span>Total boxes: <b>{totalBoxes}</b></span>
          {(!mfrChosen || !vehicle) && <span className="muted">Enter the {!mfrChosen ? 'manufacturer' : 'vehicle number'} to start</span>}
          <button disabled={busy || !mfrChosen || !vehicle} onClick={() => send(false)}>{busy ? 'Sending…' : can('items.manage') ? 'Put into stock' : 'Send for approval'}</button>
          <button className="secondary" disabled={busy || !mfrChosen || !vehicle} onClick={() => send(true)}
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
                <th className="n">Lines</th><th className="n">Boxes</th><th>By</th><th /></tr></thead>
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
          <thead><tr><th>Entered</th><th>By</th><th>Receipt</th><th>Manufacturer</th><th>Vehicle</th><th>Items</th><th className="n">Boxes</th><th /></tr></thead>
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
