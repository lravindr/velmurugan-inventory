import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fmtDate, num, qs, todayIso, useLoad } from '../api';
import { Empty, ErrorBox, Loading, NumberInput, Section, useAction, useCan } from '../components';

interface Line { item_id: string; mrp: string; expiry: string; qty: string; cost_per_box: string }
const blankLine = (): Line => ({ item_id: '', mrp: '', expiry: '', qty: '', cost_per_box: '' });

export function Receive() {
  const can = useCan();
  const [date, setDate] = useState(todayIso());
  const [manufacturerId, setManufacturerId] = useState('');
  const [vehicle, setVehicle] = useState('');
  const [supInv, setSupInv] = useState('');
  const [supInvDate, setSupInvDate] = useState('');
  const [lines, setLines] = useState<Line[]>([blankLine()]);
  const [saved, setSaved] = useState<any>(null);
  const { busy, error, run, setError } = useAction();

  const { data: manufacturers } = useLoad(() => api('/manufacturers'), []);
  const { data: items } = useLoad(
    () => (manufacturerId ? api(`/items${qs({ manufacturer_id: manufacturerId })}`) : Promise.resolve([])), [manufacturerId]);
  const receipts = useLoad(() => api('/receipts'), []);
  const itemById = useMemo(() => new Map((items ?? []).map((i: any) => [String(i.id), i])), [items]);

  const setLine = (n: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, i) => (i === n ? { ...l, ...patch } : l)));
  const totalBoxes = lines.reduce((s, l) => s + (Number(l.qty) || 0), 0);

  const save = async () => {
    const bad = lines.findIndex((l) => !l.item_id || !l.mrp || !l.expiry || !(Number(l.qty) > 0));
    if (bad >= 0) return setError(new Error(`Line ${bad + 1}: choose item, MRP, expiry and quantity`));
    const result = await run(() => api('/receipts', { body: {
      receipt_date: date, manufacturer_id: Number(manufacturerId), vehicle_no: vehicle,
      supplier_invoice_no: supInv || null, supplier_invoice_date: supInvDate || null,
      lines: lines.map((l) => ({ item_id: Number(l.item_id), mrp: Number(l.mrp), expiry: l.expiry, qty: Number(l.qty),
        cost_per_box: l.cost_per_box === '' ? null : Number(l.cost_per_box) })),
    } }));
    if (result) {
      setSaved(result);
      setLines([blankLine()]); setVehicle(''); setSupInv(''); setSupInvDate('');
      receipts.reload();
    }
  };

  return (
    <>
      {saved && (
        <div className="notice no-print">
          Saved <b>{saved.receipt_no}</b> — {saved.batches.length} batch(es), barcodes {saved.batches.map((b: any) => b.barcode).join(', ')}.{' '}
          <Link className="btn" to={`/receipts/${saved.id}/labels`}>Print labels</Link>
          {saved.batches.some((b: any) => b.needs_rates) && <> · Some MRPs are new and need rates before they can be ordered.</>}
        </div>
      )}
      <Section title="Receive stock">
        <ErrorBox error={error} />
        <div className="form" style={{ gridTemplateColumns: '140px 1fr 140px 1fr', maxWidth: 900 }}>
          <label>Date</label><input type="date" value={date} max={todayIso()} onChange={(e) => setDate(e.target.value)} />
          <label>Manufacturer</label>
          <select value={manufacturerId} onChange={(e) => { setManufacturerId(e.target.value); setLines([blankLine()]); }}>
            <option value="">Choose…</option>
            {manufacturers?.filter((m: any) => m.active).map((m: any) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
          <label>Vehicle no.</label><input value={vehicle} onChange={(e) => setVehicle(e.target.value.toUpperCase())} placeholder="TN29AB1234" />
          <span /><span />
          <label>Supplier invoice</label><input value={supInv} onChange={(e) => setSupInv(e.target.value)} placeholder="optional" />
          <label>Invoice date</label><input type="date" value={supInvDate} onChange={(e) => setSupInvDate(e.target.value)} />
        </div>

        {manufacturerId && (
          <div className="table-wrap" style={{ marginTop: 14 }}>
            <table className="grid">
              <thead><tr>
                <th>#</th><th>Item</th><th>Unit</th><th className="n">MRP</th><th>Expiry (month)</th><th className="n">Boxes</th>
                {can('cost.view') && <th className="n">Cost / box</th>}<th />
              </tr></thead>
              <tbody>
                {lines.map((l, n) => {
                  const item: any = itemById.get(l.item_id);
                  return (
                    <tr key={n}>
                      <td>{n + 1}</td>
                      <td>
                        <select value={l.item_id} onChange={(e) => setLine(n, { item_id: e.target.value, mrp: '' })} style={{ width: 260 }}>
                          <option value="">Choose item…</option>
                          {items?.filter((i: any) => i.active).map((i: any) => <option key={i.id} value={i.id}>{i.name}</option>)}
                        </select>
                      </td>
                      <td>{item ? `${item.unit} (${item.content})` : ''}</td>
                      <td className="n">
                        <NumberInput decimals={2} list={`mrps-${n}`} value={l.mrp} onChange={(v) => setLine(n, { mrp: v })} />
                        <datalist id={`mrps-${n}`}>{item?.skus.map((s: any) => <option key={s.id} value={s.mrp} />)}</datalist>
                        {item && l.mrp && !item.skus.some((s: any) => s.mrp === Number(l.mrp)) && <div><span className="tag warn">new MRP</span></div>}
                      </td>
                      <td><input type="month" value={l.expiry} min={todayIso().slice(0, 7)} onChange={(e) => setLine(n, { expiry: e.target.value })} /></td>
                      <td className="n"><NumberInput value={l.qty} onChange={(v) => setLine(n, { qty: v })} /></td>
                      {can('cost.view') && <td className="n"><NumberInput decimals={2} value={l.cost_per_box}
                        onChange={(v) => setLine(n, { cost_per_box: v })} placeholder="optional" /></td>}
                      <td>{lines.length > 1 && <button className="small danger" onClick={() => setLines((ls) => ls.filter((_, i) => i !== n))}>Remove</button>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <div className="toolbar" style={{ marginTop: 10 }}>
          <button className="secondary" disabled={!manufacturerId} onClick={() => setLines((ls) => [...ls, blankLine()])}>+ Add line</button>
          <span className="grow" />
          <span>Total boxes: <b>{totalBoxes}</b></span>
          {(!manufacturerId || !vehicle) && <span className="muted">Enter the {!manufacturerId ? 'manufacturer' : 'vehicle number'} to save</span>}
          <button disabled={busy || !manufacturerId || !vehicle} onClick={save}>{busy ? 'Saving…' : 'Save receipt'}</button>
        </div>
        {!can('cost.view') && <p className="muted" style={{ margin: 0 }}>Cost per box is entered by admins later.</p>}
      </Section>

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
