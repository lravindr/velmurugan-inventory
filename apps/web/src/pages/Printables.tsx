import { useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, fmtDate, money, num, useLoad, pack, packaging } from '../api';
import { Loading, useCan } from '../components';
import { ReturnInvoice } from './Returns';

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve',
  'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function below1000(n: number): string {
  const h = Math.floor(n / 100), r = n % 100;
  const rest = r < 20 ? ONES[r] : `${TENS[Math.floor(r / 10)]}${r % 10 ? ' ' + ONES[r % 10] : ''}`;
  return [h ? `${ONES[h]} Hundred` : '', rest].filter(Boolean).join(' ');
}

/** 1,23,456.50 -> "Rupees One Lakh Twenty Three Thousand Four Hundred Fifty Six and Fifty Paise Only". */
export function rupeesInWords(amount: number): string {
  const rupees = Math.floor(amount), paise = Math.round((amount - rupees) * 100);
  const parts: string[] = [];
  let n = rupees;
  for (const [size, name] of [[1e7, 'Crore'], [1e5, 'Lakh'], [1e3, 'Thousand']] as const) {
    const q = Math.floor(n / size);
    if (q) parts.push(`${q >= 1000 ? rupeesInWords(q).replace(/^Rupees | Only$/g, '') : below1000(q)} ${name}`);
    n %= size;
  }
  if (n) parts.push(below1000(n));
  const words = parts.join(' ') || 'Zero';
  return `Rupees ${words}${paise ? ` and ${below1000(paise)} Paise` : ''} Only`;
}

function Letterhead({ s, title, right }: { s: any; title: string; right: ReactNode }) {
  return (
    <div className="print-head">
      <div>
        <div className="company">{s.company_name}</div>
        <div className="muted">{s.company_tagline}</div>
        <div>{[s.address1, s.address2, s.place, s.pin].filter(Boolean).join(', ')}</div>
        {s.contact && <div>Phone {s.contact}</div>}
      </div>
      <div style={{ textAlign: 'right' }}><div className="doc-title">{title}</div>{right}</div>
    </div>
  );
}

/**
 * Delivery Note (R36a): one order, handed by the rep to the Delivery Agent. Per item + MRP, the barcodes to scan (oldest first) — or, once loaded,
 * the barcodes actually loaded with any swaps — then the boxes for each store.
 */
export function DeliveryNote() {
  const can = useCan();
  const { id } = useParams();
  const { data, loading, error } = useLoad(() => api(`/loads/${id}/delivery-note`), [id]);
  const { data: s } = useLoad(() => api('/settings'), []);
  if (!data || !s) return <Loading loading={loading} error={error} />;
  const { load, items, lines } = data;
  const stores = new Map<number, any[]>();
  for (const l of lines) stores.set(l.store_id, [...(stores.get(l.store_id) ?? []), l]);
  const swaps = items.reduce((t: number, x: any) => t + x.loaded.filter((b: any) => b.swapped_from).length, 0);
  return (
    <>
      <div className="no-print toolbar"><Link className="btn" to={can('dispatch.scan') ? `/loads/${id}` : '/orders'}>Back</Link><button onClick={() => window.print()}>Print</button></div>
      <div className="print-page">
        <Letterhead s={s} title="DELIVERY NOTE" right={<>
          <div><b>{load.load_no}</b></div><div>{fmtDate(load.load_date)} · {load.district}</div>
          {lines[0] && <div><b>{lines[0].store}</b> · {lines[0].area} · order {lines[0].order_no}</div>}</>} />
        <h3 style={{ margin: '8px 0 4px' }}>Barcodes to load</h3>
        <table className="print-table">
          <thead><tr><th>Item</th><th>Packaging</th><th>Unit</th><th className="n">MRP</th><th className="n">Qty</th><th>Barcode</th></tr></thead>
          <tbody>
            {items.map((x: any) => (
              <tr key={x.sku_id}>
                <td>{x.manufacturer} · {x.item}</td><td>{packaging(x)}</td><td>{pack(x)}</td><td className="n">{num(x.mrp)}</td>
                <td className="n"><b>{num(x.planned)}</b>{x.scanned > 0 && x.scanned < x.planned && <div className="muted">{num(x.scanned)} loaded</div>}</td>
                <td>
                  {/* One barcode: just the code. Split across barcodes: each code with how many of the qty it covers. */}
                  {(() => { const split = x.loaded.length + x.to_load.length > 1; return <>
                  {x.loaded.map((b: any) => <div key={`l${b.barcode}${b.swapped_from}`}>✓ <b>{b.barcode}</b>{split && <> × {num(b.qty)}</>}
                    {b.swapped_from && <> · <i>swap for {b.swapped_from}</i></>}</div>)}
                  {x.to_load.map((b: any) => <div key={`t${b.barcode}`}>☐ <b>{b.barcode}</b>{split && <> × {num(b.qty)}</>}</div>)}
                  </>; })()}
                  {load.status === 'OPEN' && x.planned > x.scanned && x.to_load.reduce((t: number, b: any) => t + b.qty, 0) < x.planned - x.scanned &&
                    <div className="muted">Not enough free stock for the rest</div>}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr><td colSpan={3} className="n"><b>Total qty</b></td><td className="n"><b>{num(items.reduce((t: number, x: any) => t + x.planned, 0))}</b></td>
            <td>{swaps > 0 && `${num(swaps)} swap(s) for a unit of the same item + MRP`}</td></tr></tfoot>
        </table>
        <h3 style={{ margin: '14px 0 4px' }}>Items</h3>
        <table className="print-table">
          <thead><tr><th>#</th><th>Item</th><th>Packaging</th><th>Unit</th><th className="n">MRP</th><th className="n">Qty</th><th className="n">Loaded</th></tr></thead>
          <tbody>
            {[...stores.values()].map((ls, i) => [
              ...ls.map((l, n) => (
                <tr key={l.id}><td>{n + 1}</td><td>{l.manufacturer} · {l.item}</td><td>{packaging(l)}</td><td>{pack(l)}</td><td className="n">{num(l.mrp)}</td>
                  <td className="n"><b>{num(l.planned_qty)}</b></td><td className="n">{load.status === 'OPEN' && l.scanned_qty === 0 ? '☐' : num(l.scanned_qty)}</td></tr>
              )),
            ])}
          </tbody>
        </table>
        <div className="sign"><span>Loaded by</span><span>Checked by</span></div>
      </div>
    </>
  );
}

export function InvoicePrint() {
  const { id } = useParams();
  const can = useCan();
  const [returning, setReturning] = useState(false);
  const { data: v, loading, error } = useLoad(() => api(`/invoices/${id}`), [id]);
  const { data: s } = useLoad(() => api('/settings'), []);
  if (!v || !s) return <Loading loading={loading} error={error} />;
  const boxes = v.lines.reduce((t: number, l: any) => t + l.qty, 0);
  return (
    <>
      <div className="no-print toolbar"><Link className="btn" to="/invoices">All invoices</Link><button onClick={() => window.print()}>Print</button>
        {can('returns.receive') && v.lines.some((l: any) => l.qty > l.returned_qty) &&
          <button className="secondary" onClick={() => setReturning(true)}>Return goods</button>}</div>
      {/* Returns against this invoice, whichever FY they fall in (R25); the invoice itself never changes. */}
      {v.credit_notes.length > 0 && (
        <div className="no-print notice">
          Returns: {v.credit_notes.map((c: any) => (
            <span key={c.id} style={{ marginRight: 12 }}>
              {c.status === 'RECEIVED'
                ? <Link to={`/credit-notes/${c.id}`}>{c.cn_no}</Link>
                : <span className="muted">not received</span>}
              {c.status === 'RECEIVED' && <> · {fmtDate(c.cn_date)} · ₹{money(c.total)}</>}
            </span>
          ))}
        </div>
      )}
      {returning && <ReturnInvoice invoice={v} onClose={() => setReturning(false)} />}
      <div className="print-page">
        <Letterhead s={s} title="INVOICE" right={<>
          <div><b>{v.invoice_no}</b></div><div>Date {fmtDate(v.invoice_date)}</div>
          <div>Delivery Note {v.load_no}</div></>} />
        <div className="bill-to">
          <div className="muted">Bill to</div>
          <b>{v.store_name}</b>
          <div>{[v.store_address, v.store_area, v.district].filter(Boolean).join(', ')}</div>
          {v.store_mobile && <div>Phone {v.store_mobile}</div>}
          {v.store_gstin && <div>GSTIN {v.store_gstin}</div>}
          <div className="muted">Orders: {v.orders.map((o: any) => `${o.order_no} (${o.rep})`).join(', ')}</div>
        </div>
        <table className="print-table">
          <thead><tr><th>#</th><th>Company</th><th>Item</th><th>Packaging</th><th>Unit</th><th className="n">MRP</th><th className="n">Qty</th><th className="n">Rate ₹</th><th className="n">Amount ₹</th></tr></thead>
          <tbody>
            {v.lines.map((l: any, i: number) => (
              <tr key={l.id}><td>{i + 1}</td><td>{l.manufacturer}</td><td>{l.item_name}</td><td>{l.packaging}</td><td>{l.pack}</td><td className="n">{num(l.mrp)}</td>
                <td className="n">{num(l.qty)}</td><td className="n">{money(l.rate)}</td><td className="n">{money(l.amount)}</td></tr>
            ))}
          </tbody>
          <tfoot>
            <tr><td colSpan={5} className="n"><b>Total</b></td><td className="n"><b>{num(boxes)}</b></td><td /><td className="n"><b>₹{money(v.total)}</b></td></tr>
          </tfoot>
        </table>
        <p><b>{rupeesInWords(v.total)}</b></p>
        <p className="muted">{s.invoice_footer}</p>
        <div className="sign"><span>Receiver's signature</span><span>For {s.company_name}</span></div>
      </div>
    </>
  );
}

/** Return invoice (R24): numbered in the FY of the return, at the invoice's rates; the store is paid this in cash. */
export function CreditNotePrint() {
  const can = useCan();
  const { id } = useParams();
  const { data: cn, loading, error } = useLoad(() => api(`/credit-notes/${id}`), [id]);
  const { data: s } = useLoad(() => api('/settings'), []);
  if (!cn || !s) return <Loading loading={loading} error={error} />;
  const lines = cn.lines.filter((l: any) => l.received_qty > 0);
  return (
    <>
      <div className="no-print toolbar"><Link className="btn" to="/returns">{can('returns.view') ? 'All return invoices' : 'Back to returns'}</Link>
        <button onClick={() => window.print()}>Print</button>
        {!can('returns.view') && <span className="muted">Print this and hand it to the Admin, who pays the store.</span>}</div>
      <div className="print-page">
        <Letterhead s={s} title="RETURN INVOICE" right={<>
          <div><b>{cn.cn_no ?? '—'}</b></div>{cn.cn_date && <div>Date {fmtDate(cn.cn_date)}</div>}
          <div>Against invoice {cn.invoice_no} of {fmtDate(cn.invoice_date)}</div></>} />
        <div className="bill-to">
          <div className="muted">Paid to</div>
          <b>{cn.store_name}</b>
          <div>{[cn.store_address, cn.store_area, cn.district].filter(Boolean).join(', ')}</div>
          {cn.store_mobile && <div>Phone {cn.store_mobile}</div>}
          {cn.store_gstin && <div>GSTIN {cn.store_gstin}</div>}
          {cn.note && <div className="muted">Note: {cn.note}</div>}
        </div>
        <table className="print-table">
          <thead><tr><th>#</th><th>Company</th><th>Item</th><th>Packaging</th><th>Unit</th><th className="n">MRP</th><th className="n">Qty</th><th className="n">Rate ₹</th><th className="n">Amount ₹</th></tr></thead>
          <tbody>
            {lines.map((l: any, i: number) => (
              <tr key={l.id}><td>{i + 1}</td><td>{l.manufacturer}</td><td>{l.item_name}</td><td>{l.packaging}</td><td>{l.pack}</td><td className="n">{num(l.mrp)}</td>
                <td className="n">{num(l.received_qty)}</td><td className="n">{money(l.rate)}</td><td className="n">{money(l.received_qty * l.rate)}</td></tr>
            ))}
          </tbody>
          <tfoot>
            <tr><td colSpan={5} className="n"><b>Total</b></td><td className="n"><b>{num(lines.reduce((t: number, l: any) => t + l.received_qty, 0))}</b></td>
              <td /><td className="n"><b>₹{money(cn.total)}</b></td></tr>
          </tfoot>
        </table>
        <p><b>{rupeesInWords(cn.total)}</b></p>
        <p className="muted">Returned goods, written off. Paid in cash. Received by {cn.received_by_name ?? '—'}{cn.received_at ? ` on ${fmtDate(cn.received_at.slice(0, 10))}` : ''}.</p>
        <div className="sign"><span>Store's signature</span><span>For {s.company_name}</span></div>
      </div>
    </>
  );
}
