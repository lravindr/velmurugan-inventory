import { useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, fmtDate, fmtDateTime, money, num, qs, useLoad } from '../api';
import { Empty, ErrorBox, Loading, Modal, NumberInput, Section, useAction, useCan } from '../components';

const STATUS_TAG: Record<string, string> = { RECORDED: 'warn', RECEIVED: 'ok', CANCELLED: 'grey' };

/** Returns (R16, R24): recorded by a Sales Admin, received by Warehouse, then a numbered credit note. */
export function Returns() {
  const can = useCan();
  const nav = useNavigate();
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const { data, loading, error, reload } = useLoad(() => api(`/credit-notes${qs({ status, q, from, to })}`), [status, q, from, to]);
  const action = useAction();
  const cancel = async (id: number) => { if (await action.run(() => api(`/credit-notes/${id}/cancel`, { method: 'POST' }))) reload(); };
  const credited = (data ?? []).filter((c: any) => c.status === 'RECEIVED').reduce((s: number, c: any) => s + c.total, 0);

  return (
    <Section title="Returns & credit notes">
      <div className="toolbar">
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All</option><option value="RECORDED">Waiting to be received</option>
          <option value="RECEIVED">Received (credit notes)</option><option value="CANCELLED">Cancelled</option>
        </select>
        <input placeholder="Credit note, invoice or store" value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="row">From <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="row">To <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <span className="grow" />
        {data && <span>{num(data.length)} returns · credited <b>₹{money(credited)}</b></span>}
      </div>
      {can('returns.record') && <p className="muted" style={{ marginTop: 0 }}>To record a return, open the invoice (Invoices → the invoice → Record return).</p>}
      <ErrorBox error={action.error} />
      <Loading loading={loading && !data} error={error} />
      {data && (data.length === 0 ? <Empty>No returns</Empty> : (
        <div className="table-wrap">
          <table className="grid">
            <thead><tr><th>Status</th><th>Credit note</th><th>Date</th><th>Invoice</th><th>Store</th><th>Area</th>
              <th className="n">Boxes</th><th className="n">Credit ₹</th><th>Recorded</th><th /></tr></thead>
            <tbody>
              {data.map((c: any) => (
                <tr key={c.id} className={c.status === 'RECORDED' ? 'pending' : ''}>
                  <td><span className={`tag ${STATUS_TAG[c.status]}`}>{c.status === 'RECORDED' ? 'to receive' : c.status.toLowerCase()}</span></td>
                  <td>{c.cn_no ?? ''}</td><td>{c.cn_date ? fmtDate(c.cn_date) : ''}</td>
                  <td><Link to={`/invoices/${c.invoice_id}`}>{c.invoice_no}</Link></td><td>{c.store_name}</td><td>{c.store_area}</td>
                  <td className="n">{c.status === 'RECEIVED' ? `${num(c.received_boxes)} / ${num(c.boxes)}` : num(c.boxes)}</td>
                  <td className="n">{c.status === 'RECEIVED' ? money(c.total) : ''}</td>
                  <td>{fmtDateTime(c.recorded_at)} · {c.recorded_by}</td>
                  <td className="row">
                    {c.status === 'RECORDED' && <button className="small" onClick={() => nav(`/returns/${c.id}/receive`)}>Receive</button>}
                    {c.status === 'RECORDED' && can('returns.record') && <button className="small danger" disabled={action.busy} onClick={() => cancel(c.id)}>Cancel</button>}
                    {c.status === 'RECEIVED' && <Link className="btn small" to={`/credit-notes/${c.id}`}>Credit note</Link>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </Section>
  );
}

/** Opened from an invoice: how many boxes of each line are coming back (at most invoiced − already returned). */
export function RecordReturn({ invoice, onClose }: { invoice: any; onClose: () => void }) {
  const nav = useNavigate();
  const [qty, setQty] = useState<Record<number, string>>({});
  const [note, setNote] = useState('');
  const { busy, error, run } = useAction();
  const lines = Object.entries(qty).map(([id, q]) => ({ invoice_line_id: Number(id), qty: Number(q) || 0 })).filter((l) => l.qty > 0);
  const credit = lines.reduce((s, l) => s + l.qty * invoice.lines.find((x: any) => x.id === l.invoice_line_id).rate, 0);
  const save = async () => {
    if (await run(() => api('/credit-notes', { body: { invoice_id: invoice.id, note, lines } }))) { onClose(); nav('/returns'); }
  };
  return (
    <Modal wide title={`Record return · ${invoice.invoice_no} · ${invoice.store_name}`} onClose={onClose}
      actions={<>
        <span className="muted" style={{ marginRight: 'auto' }}>{num(lines.reduce((s, l) => s + l.qty, 0))} boxes · up to ₹{money(credit)} credit</span>
        <button className="secondary" onClick={onClose}>Cancel</button>
        <button disabled={busy || lines.length === 0} onClick={save}>Record return</button>
      </>}>
      <ErrorBox error={error} />
      <p className="muted" style={{ marginTop: 0 }}>Credited at the invoice rate. Stock moves and the credit note is numbered when the warehouse receives the boxes.</p>
      <div className="table-wrap">
        <table className="grid">
          <thead><tr><th>Company</th><th>Item</th><th className="n">MRP</th><th className="n">Rate</th><th className="n">Invoiced</th>
            <th className="n">Returned</th><th className="n">Returning now</th></tr></thead>
          <tbody>
            {invoice.lines.map((l: any) => {
              const left = l.qty - l.returned_qty;
              return (
                <tr key={l.id} className={Number(qty[l.id]) > 0 ? 'ok' : ''}>
                  <td>{l.manufacturer}</td><td>{l.item_name}</td><td className="n">{num(l.mrp)}</td><td className="n">{money(l.rate)}</td>
                  <td className="n">{num(l.qty)}</td><td className="n">{l.returned_qty ? num(l.returned_qty) : ''}</td>
                  <td className="n">{left > 0
                    ? <NumberInput value={qty[l.id] ?? ''} placeholder={`max ${left}`}
                        onChange={(v) => setQty({ ...qty, [l.id]: v === '' ? '' : String(Math.min(Number(v), left)) })} />
                    : <span className="muted">all returned</span>}</td>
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

type Entry = { return_line_id: number; barcode?: string; condition: 'GOOD' | 'INSPECTION'; qty: number };

/** Warehouse receives a recorded return: scan each box label, mark Good or Damaged/Expired (R16, R37). */
export function ReceiveReturn() {
  const { id } = useParams();
  const nav = useNavigate();
  const { data: cn, loading, error } = useLoad(() => api(`/credit-notes/${id}`), [id]);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [condition, setCondition] = useState<'GOOD' | 'INSPECTION'>('GOOD');
  const [boxes, setBoxes] = useState('1');
  const [code, setCode] = useState('');
  const [last, setLast] = useState<{ ok: boolean; text: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const confirm = useAction();
  if (!cn) return <Loading loading={loading} error={error} />;
  if (cn.status !== 'RECORDED') return <Section title="Receive return"><p>This return is already {cn.status.toLowerCase()}. <Link to="/returns">Back to returns</Link></p></Section>;

  const got = (lineId: number) => entries.filter((e) => e.return_line_id === lineId).reduce((s, e) => s + e.qty, 0);
  const add = (e: Entry) => {
    const same = entries.find((x) => x.return_line_id === e.return_line_id && x.barcode === e.barcode && x.condition === e.condition);
    setEntries(same ? entries.map((x) => (x === same ? { ...x, qty: x.qty + e.qty } : x)) : [...entries, e]);
  };
  const scan = async (ev: FormEvent) => {
    ev.preventDefault();
    const barcode = code.trim();
    if (!barcode) return;
    setCode('');
    const n = Number(boxes) || 1;
    try {
      const b = await api(`/batches/lookup${qs({ barcode })}`);
      const line = cn.lines.find((l: any) => l.sku_id === b.sku_id && l.qty - got(l.id) >= n);
      if (!line) {
        const any = cn.lines.find((l: any) => l.sku_id === b.sku_id);
        throw new Error(any ? `Already have all ${any.qty} box(es) of ${any.item_name} recorded for this return` : `${b.item} (MRP ${num(b.mrp)}) is not on this return`);
      }
      const goodOk = condition === 'GOOD' && !b.expired;
      add({ return_line_id: line.id, barcode, condition: goodOk ? 'GOOD' : 'INSPECTION', qty: n });
      setLast({ ok: true, text: `✓ ${n} × ${line.item_name} (MRP ${num(line.mrp)}) · ${goodOk ? 'good, back to stock' : b.expired ? 'batch expired → inspection' : 'damaged/expired → inspection'}` });
      setBoxes('1');
    } catch (err: any) {
      setLast({ ok: false, text: `✗ ${barcode}: ${err.message}` });
    } finally {
      input.current?.focus();
    }
  };
  const receive = async () => {
    const r = await confirm.run(() => api(`/credit-notes/${id}/receive`, { body: { entries } }));
    if (r) nav(`/credit-notes/${id}`);
  };
  const total = entries.reduce((s, e) => s + e.qty, 0);

  return (
    <>
      <Section title={`Receive return · ${cn.invoice_no} · ${cn.store_name}`} actions={<Link className="btn small secondary" to="/returns">Back</Link>}>
        {cn.note && <p style={{ marginTop: 0 }}>Note: {cn.note}</p>}
        <form onSubmit={scan} className="toolbar">
          <input ref={input} value={code} onChange={(e) => setCode(e.target.value)} placeholder="Scan a box label…" autoFocus style={{ fontSize: 20, width: 300 }} />
          <label className="row">Boxes <NumberInput value={boxes} onChange={setBoxes} style={{ width: 60 }} /></label>
          <label className="row"><input type="radio" checked={condition === 'GOOD'} onChange={() => setCondition('GOOD')} /> Good</label>
          <label className="row"><input type="radio" checked={condition === 'INSPECTION'} onChange={() => setCondition('INSPECTION')} /> Damaged / expired</label>
          <button type="submit" disabled={!code.trim()}>Add</button>
        </form>
        {last && <div className={last.ok ? 'notice' : 'error'} style={{ fontSize: 16 }}>{last.text}</div>}
        <div className="table-wrap">
          <table className="grid">
            <thead><tr><th>Company</th><th>Item</th><th className="n">MRP</th><th className="n">Expected</th><th className="n">Received</th><th>Scanned</th><th /></tr></thead>
            <tbody>
              {cn.lines.map((l: any) => {
                const mine = entries.filter((e) => e.return_line_id === l.id);
                const left = l.qty - got(l.id);
                return (
                  <tr key={l.id} className={left === 0 ? 'ok' : got(l.id) > 0 ? 'pending' : ''}>
                    <td>{l.manufacturer}</td><td>{l.item_name}</td><td className="n">{num(l.mrp)}</td><td className="n">{num(l.qty)}</td>
                    <td className="n"><b>{num(got(l.id))}</b></td>
                    <td>{mine.map((e, i) => (
                      <span key={i} className={'tag ' + (e.condition === 'GOOD' ? 'ok' : 'warn')} style={{ marginRight: 4 }}>
                        {e.qty} × {e.barcode ?? 'no barcode'} · {e.condition === 'GOOD' ? 'good' : 'inspection'}{' '}
                        <button className="link" style={{ color: 'inherit' }} onClick={() => setEntries(entries.filter((x) => x !== e))} aria-label="Remove">✕</button>
                      </span>
                    ))}</td>
                    <td>{left > 0 && <button className="small secondary" title="Label missing or unreadable: goes to inspection (R37)"
                      onClick={() => add({ return_line_id: l.id, condition: 'INSPECTION', qty: Math.min(Number(boxes) || 1, left) })}>+ No barcode</button>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <ErrorBox error={confirm.error} />
        <div className="toolbar" style={{ marginTop: 10 }}>
          <span className="grow" />
          <span className="muted">{num(total)} of {num(cn.lines.reduce((s: number, l: any) => s + l.qty, 0))} boxes. Boxes that didn't arrive are not credited.</span>
          <button disabled={confirm.busy || total === 0} onClick={receive}>Confirm receipt & create credit note</button>
        </div>
      </Section>
    </>
  );
}
