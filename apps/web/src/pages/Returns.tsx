import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, fmtDate, fmtDateTime, money, num, qs, useLoad } from '../api';
import { Empty, ErrorBox, Loading, Modal, NumberInput, Section, useAction, useCan } from '../components';

/**
 * Returns (R16, R24): returned goods are always bad and never scanned. The Receiving Agent opens the store's invoice, types
 * how many units of each item came back and confirms: a numbered return invoice is created, paid to the store in cash.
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
            <span className="muted">Find the store's invoice and enter how many units came back. Confirming writes them off and gives you the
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
 * The return itself (R16): returned goods are never scanned. Type how many units of each invoiced item came back;
 * confirming creates the return invoice at once.
 */
export function ReturnInvoice({ invoice, onClose }: { invoice: any; onClose: () => void }) {
  const nav = useNavigate();
  const [qty, setQty] = useState<Record<number, string>>({});
  const [note, setNote] = useState('');
  const { busy, error, run } = useAction();

  const count = (lineId: number) => Number(qty[lineId]) || 0;
  const total = invoice.lines.reduce((t: number, l: any) => t + count(l.id) * l.rate, 0);
  const units = invoice.lines.reduce((t: number, l: any) => t + count(l.id), 0);

  const confirm = async () => {
    const body = { invoice_id: invoice.id, note,
      lines: Object.entries(qty).map(([id, q]) => ({ invoice_line_id: Number(id), qty: Number(q) || 0 })).filter((x) => x.qty > 0) };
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
      <p className="muted" style={{ marginTop: 0 }}>Enter how many units of each item came back. Returned goods are written off; the store is paid in cash at the invoice rate.</p>
      <div className="table-wrap">
        <table className="grid">
          <thead><tr><th>Company</th><th>Item</th><th>Unit</th><th className="n">MRP</th><th className="n">Rate</th><th className="n">Invoiced</th>
            <th className="n">Returned before</th><th className="n">Returned now</th><th className="n">Amount ₹</th></tr></thead>
          <tbody>
            {invoice.lines.map((l: any, i: number) => {
              const room = l.qty - l.returned_qty;
              return (
                <tr key={l.id} className={count(l.id) > 0 ? 'ok' : ''}>
                  <td>{l.manufacturer}</td><td>{l.item_name}</td><td>{l.pack}</td><td className="n">{num(l.mrp)}</td><td className="n">{money(l.rate)}</td>
                  <td className="n">{num(l.qty)}</td><td className="n">{l.returned_qty ? num(l.returned_qty) : ''}</td>
                  <td className="n">{room > 0
                    ? <NumberInput value={qty[l.id] ?? ''} style={{ width: 70 }} autoFocus={i === 0}
                        onChange={(v) => setQty({ ...qty, [l.id]: v === '' ? '' : String(Math.min(Number(v), room)) })} />
                    : <span className="muted">all back</span>}</td>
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
