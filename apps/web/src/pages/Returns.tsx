import { useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, fmtDate, fmtDateTime, money, num, qs, useLoad } from '../api';
import { Empty, ErrorBox, Loading, Modal, NumberInput, Section, useAction, useCan } from '../components';

/**
 * Returns (R16, R24): returned goods are always bad. The Receiving Agent opens the store's invoice, scans each returned
 * unit and confirms: the units are written off and a numbered return invoice is created, paid to the store in cash.
 */
export function Returns() {
  const can = useCan();
  const [finding, setFinding] = useState(false);
  return (
    <>
      {can('returns.receive') && (
        <Section title="Take a return">
          <div className="toolbar">
            <button onClick={() => setFinding(true)}>+ New return</button>
            <span className="muted">Find the store's invoice and scan each returned unit. Confirming writes them off and gives you the
              Return invoice: print it and hand it to the Admin, who pays the store.</span>
          </div>
        </Section>
      )}
      {can('returns.view') && <ReturnInvoices />}
      {finding && <FindInvoice onClose={() => setFinding(false)} />}
    </>
  );
}

/** The Return invoices (Admin, Super Admin): every return, to see, print and pay. A Receiving Agent has no list. */
function ReturnInvoices() {
  const can = useCan();
  const [q, setQ] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const { data, loading, error } = useLoad(() => api<any[]>(`/credit-notes${qs({ status: 'RECEIVED', q, from, to })}`), [q, from, to]);
  const paid = (data ?? []).reduce((s: number, c: any) => s + Number(c.total), 0);
  return (
    <Section title="Return invoices">
      <div className="toolbar">
        <input placeholder="Return invoice, invoice or store" value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="row">From <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="row">To <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <span className="grow" />
        {data && <span>{num(data.length)} returns · <b>₹{money(paid)}</b></span>}
      </div>
      <Loading loading={loading && !data} error={error} />
      {data && (data.length === 0 ? <Empty>No returns</Empty> : (
        <div className="table-wrap">
          <table className="grid">
            <thead><tr><th>Return invoice</th><th>Date</th><th>Invoice</th><th>Store</th><th>Area</th>
              <th className="n">Qty</th><th className="n">Amount ₹</th><th>Taken by</th><th /></tr></thead>
            <tbody>
              {data.map((c: any) => (
                <tr key={c.id}>
                  <td><b>{c.cn_no}</b></td><td>{fmtDate(c.cn_date)}</td>
                  <td>{can('invoices.view') ? <Link to={`/invoices/${c.invoice_id}`}>{c.invoice_no}</Link> : c.invoice_no}</td><td>{c.store_name}</td><td>{c.store_area}</td>
                  <td className="n">{num(c.received_boxes)}</td><td className="n">{money(c.total)}</td>
                  <td>{fmtDateTime(c.received_at ?? c.recorded_at)} · {c.received_by ?? c.recorded_by}</td>
                  <td><Link className="btn small" to={`/credit-notes/${c.id}`}>Open</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </Section>
  );
}

/** A return starts from the store's invoice: search it by number or store name, then pick it. */
function FindInvoice({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<number | null>(null);
  const list = useLoad(() => (q.trim().length >= 2 ? api(`/invoices${qs({ q: q.trim() })}`) : Promise.resolve([])), [q]);
  const inv = useLoad(() => (picked ? api(`/invoices/${picked}`) : Promise.resolve(null)), [picked]);
  if (inv.data) return <ReturnInvoice invoice={inv.data} onClose={onClose} />;
  return (
    <Modal wide title="New return · find the invoice" onClose={onClose} actions={<button className="secondary" onClick={onClose}>Cancel</button>}>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Invoice number or store name (at least 2 letters)" autoFocus style={{ width: '100%' }} />
      <Loading loading={list.loading || inv.loading} error={list.error ?? inv.error} />
      {list.data && list.data.length > 0 && (
        <div className="table-wrap" style={{ marginTop: 10, maxHeight: 360 }}>
          <table className="grid">
            <thead><tr><th>Invoice</th><th>Date</th><th>Store</th><th>Area</th><th className="n">Qty</th></tr></thead>
            <tbody>
              {list.data.slice(0, 100).map((v: any) => (
                <tr key={v.id} className="click" onClick={() => setPicked(v.id)}>
                  <td><b>{v.invoice_no}</b></td><td>{fmtDate(v.invoice_date)}</td><td>{v.store_name}</td><td>{v.store_area}</td><td className="n">{num(v.boxes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {list.data && q.trim().length >= 2 && list.data.length === 0 && <Empty>No invoice matches "{q}"</Empty>}
    </Modal>
  );
}

/**
 * The return itself (R16): scan each returned unit's label — the batch barcode, one scan = one unit (R29a) — and count
 * units whose label is missing by item. Every unit is written off; confirming creates the return invoice at once.
 */
export function ReturnInvoice({ invoice, onClose }: { invoice: any; onClose: () => void }) {
  const nav = useNavigate();
  const [scans, setScans] = useState<{ code: string; lineId: number }[]>([]);
  const [noLabel, setNoLabel] = useState<Record<number, string>>({});
  const [note, setNote] = useState('');
  const [code, setCode] = useState('');
  const [last, setLast] = useState<{ ok: boolean; text: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const { busy, error, run } = useAction();

  const count = (lineId: number) => scans.filter((x) => x.lineId === lineId).length + (Number(noLabel[lineId]) || 0);
  const left = (l: any) => l.qty - l.returned_qty - count(l.id);
  const total = invoice.lines.reduce((t: number, l: any) => t + count(l.id) * l.rate, 0);
  const units = invoice.lines.reduce((t: number, l: any) => t + count(l.id), 0);

  const scan = async (ev: FormEvent) => {
    ev.preventDefault();
    const c = code.trim();
    if (!c) return;
    setCode('');
    try {
      const b = await api<any>(`/batches/lookup${qs({ barcode: c })}`);
      if (b.box) throw new Error('old label: give the unit to the Super Admin to write off, or count it under "no label"');
      const same = invoice.lines.filter((l: any) => l.sku_id === b.sku_id);
      if (same.length === 0) throw new Error(`${b.item} (MRP ${num(b.mrp)}) is not on this invoice`);
      const line = same.find((l: any) => left(l) > 0);
      if (!line) throw new Error(`all ${same[0].qty} unit(s) of ${same[0].item_name} invoiced are already counted`);
      setScans((s) => [...s, { code: c, lineId: line.id }]);
      setLast({ ok: true, text: `✓ ${c} · ${line.item_name} (MRP ${num(line.mrp)}) · ${count(line.id) + 1} returned` });
    } catch (err: any) {
      setLast({ ok: false, text: `✗ ${c}: ${err.message}` });
    } finally {
      input.current?.focus();
    }
  };
  const confirm = async () => {
    const body = { invoice_id: invoice.id, note, scans: scans.map((x) => x.code),
      no_label: Object.entries(noLabel).map(([id, q]) => ({ invoice_line_id: Number(id), qty: Number(q) || 0 })).filter((x) => x.qty > 0) };
    const r = await run(() => api<any>('/returns', { body }));
    if (r) { onClose(); nav(`/credit-notes/${r.id}`); }
  };

  return (
    <Modal wide title={`Return · ${invoice.invoice_no} · ${invoice.store_name}`} onClose={onClose}
      actions={<>
        <span style={{ marginRight: 'auto' }}>{num(units)} units · pay the store <b>₹{money(total)}</b></span>
        <button className="secondary" onClick={onClose}>Cancel</button>
        <button disabled={busy || units === 0} onClick={confirm}>{busy ? 'Saving…' : 'Confirm return'}</button>
      </>}>
      <ErrorBox error={error} />
      <p className="muted" style={{ marginTop: 0 }}>Scan every returned unit. Returned goods are written off; the store is paid in cash at the invoice rate.</p>
      <form onSubmit={scan} className="toolbar">
        <input ref={input} value={code} onChange={(e) => setCode(e.target.value)} placeholder="Scan a label…" autoFocus style={{ fontSize: 20, width: 300 }} />
        <button type="submit" disabled={!code.trim()}>Add</button>
        {scans.length > 0 && <button type="button" className="secondary" onClick={() => setScans((s) => s.slice(0, -1))}>Undo last scan</button>}
      </form>
      {last && <div className={last.ok ? 'notice' : 'error'} style={{ fontWeight: 600 }}>{last.text}</div>}
      <div className="table-wrap" style={{ marginTop: 8 }}>
        <table className="grid">
          <thead><tr><th>Company</th><th>Item</th><th>Unit</th><th className="n">MRP</th><th className="n">Rate</th><th className="n">Invoiced</th>
            <th className="n">Returned before</th><th className="n">Scanned</th><th className="n">No label</th><th className="n">Amount ₹</th></tr></thead>
          <tbody>
            {invoice.lines.map((l: any) => {
              const scanned = scans.filter((x) => x.lineId === l.id).length;
              const room = l.qty - l.returned_qty - scanned;
              return (
                <tr key={l.id} className={count(l.id) > 0 ? 'ok' : ''}>
                  <td>{l.manufacturer}</td><td>{l.item_name}</td><td>{l.pack}</td><td className="n">{num(l.mrp)}</td><td className="n">{money(l.rate)}</td>
                  <td className="n">{num(l.qty)}</td><td className="n">{l.returned_qty ? num(l.returned_qty) : ''}</td>
                  <td className="n"><b>{scanned || ''}</b></td>
                  <td className="n">{room > 0
                    ? <NumberInput value={noLabel[l.id] ?? ''} style={{ width: 60 }}
                        onChange={(v) => setNoLabel({ ...noLabel, [l.id]: v === '' ? '' : String(Math.min(Number(v), room)) })} />
                    : ''}</td>
                  <td className="n">{count(l.id) ? money(count(l.id) * l.rate) : ''}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="form" style={{ marginTop: 10 }}>
        <label>Note</label><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="optional, e.g. reason given by the store" />
      </div>
    </Modal>
  );
}
