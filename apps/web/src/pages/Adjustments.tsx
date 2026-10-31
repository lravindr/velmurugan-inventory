import { useState, type FormEvent } from 'react';
import { api, fmtDateTime, num, qs, useLoad } from '../api';
import { Empty, ErrorBox, Loading, NumberInput, Section, useAction } from '../components';

const REASONS = [
  ['DAMAGED', 'Damaged'], ['EXPIRED', 'Expired'], ['COUNT_CORRECTION', 'Count correction'], ['OTHER', 'Other'],
] as const;

/** Stock adjustments with a reason, Super Admin only (R9, R11). */
export function Adjustments() {
  const [barcode, setBarcode] = useState('');
  const [batch, setBatch] = useState<any>(null);
  const [qty, setQty] = useState('');
  const [direction, setDirection] = useState<'-' | '+'>('-');
  const [reason, setReason] = useState('DAMAGED');
  const [note, setNote] = useState('');
  const [done, setDone] = useState<string | null>(null);
  const lookup = useAction();
  const save = useAction();
  const history = useLoad(() => api('/adjustments'), []);

  const find = async (e: FormEvent) => {
    e.preventDefault();
    setDone(null);
    const b = await lookup.run(() => api(`/batches/lookup${qs({ barcode })}`));
    setBatch(b ?? null);
  };

  const qtyChange = (direction === '-' ? -1 : 1) * Number(qty);
  const submit = async () => {
    const ok = await save.run(() => api('/adjustments', { body: { batch_id: batch.id, qty_change: qtyChange, reason, note } }));
    if (ok) {
      setDone(`Adjusted ${batch.item} (${batch.barcode}) by ${qtyChange > 0 ? '+' : ''}${qtyChange}.`);
      setBatch(null); setBarcode(''); setQty(''); setNote('');
      history.reload();
    }
  };

  return (
    <>
      <Section title="New stock adjustment">
        {done && <div className="notice">{done}</div>}
        <form onSubmit={find} className="toolbar">
          <input placeholder="Scan / type batch barcode" value={barcode} onChange={(e) => setBarcode(e.target.value)} autoFocus />
          <button type="submit" disabled={!barcode}>Find batch</button>
        </form>
        <ErrorBox error={lookup.error} />
        {batch && (
          <>
            <p><b>{batch.manufacturer} · {batch.item}</b> · MRP {num(batch.mrp)} · exp {batch.expiry} {batch.expired && <span className="tag bad">expired</span>}
              {' '}· receipt {batch.receipt_no} · sellable now <b>{num(batch.sellable_qty)}</b></p>
            <ErrorBox error={save.error} />
            <div className="form" style={{ maxWidth: 560 }}>
              <label>Reason</label>
              <select value={reason} onChange={(e) => { setReason(e.target.value); if (e.target.value !== 'COUNT_CORRECTION' && e.target.value !== 'OTHER') setDirection('-'); }}>
                {REASONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
              <label>Change</label>
              <div className="row">
                <select value={direction} onChange={(e) => setDirection(e.target.value as '-' | '+')} disabled={reason === 'DAMAGED' || reason === 'EXPIRED'}>
                  <option value="-">Reduce by</option><option value="+">Increase by</option>
                </select>
                <NumberInput value={qty} onChange={setQty} /> boxes
                {qty && <span className="muted">→ new sellable {batch.sellable_qty + qtyChange}</span>}
              </div>
              <label>Note</label><input value={note} onChange={(e) => setNote(e.target.value)} placeholder={reason === 'OTHER' ? 'required' : 'optional'} />
              <span />
              <div className="row">
                <button disabled={save.busy || !(Number(qty) > 0) || (reason === 'OTHER' && !note)} onClick={submit}>Save adjustment</button>
                <button className="secondary" onClick={() => setBatch(null)}>Cancel</button>
              </div>
            </div>
          </>
        )}
      </Section>

      <Section title="Recent adjustments" flush>
        <Loading loading={history.loading && !history.data} error={history.error} />
        {history.data && (history.data.length === 0 ? <Empty>No adjustments yet</Empty> : (
          <div className="table-wrap">
            <table className="grid">
              <thead><tr><th>When</th><th>Company</th><th>Item</th><th className="n">MRP</th><th>Barcode</th><th>Expiry</th>
                <th className="n">Change</th><th>Reason</th><th>Note</th><th>By</th></tr></thead>
              <tbody>
                {history.data.map((a: any) => (
                  <tr key={a.id}>
                    <td>{fmtDateTime(a.created_at)}</td><td>{a.manufacturer}</td><td>{a.item}</td><td className="n">{num(a.mrp)}</td>
                    <td>{a.barcode}</td><td>{a.expiry}</td>
                    <td className="n" style={{ color: a.qty_change < 0 ? '#c62828' : '#2e7d32' }}>{a.qty_change > 0 ? '+' : ''}{num(a.qty_change)}</td>
                    <td>{REASONS.find(([v]) => v === a.reason)?.[1]}</td><td>{a.note}</td><td>{a.user_name}</td>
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
