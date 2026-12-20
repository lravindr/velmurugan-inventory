import { Fragment, useState } from 'react';
import { api, fmtDate, money, num, qs, useLoad } from '../api';
import { Empty, Loading, Section } from '../components';
import { OrderDetail, OrderEditor, Stage } from './Orders';

/** How long ago an order was taken, in whole days. */
const age = (at: string) => {
  const days = Math.floor((Date.now() - new Date(at).getTime()) / 86_400_000);
  return days < 1 ? 'today' : days === 1 ? '1 day' : `${num(days)} days`;
};

/**
 * Pending by area (Admin, Super Admin): every order not invoiced yet, per area, split by how far it has got. A click on
 * an area lists its orders, oldest first; a click on an order opens it.
 */
export function PendingByArea() {
  const [districtId, setDistrictId] = useState('');
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [orderId, setOrderId] = useState<number | null>(null);
  const [editing, setEditing] = useState<any>(null);
  const districts = useLoad(() => api('/districts'), []);
  const { data, loading, error, reload } = useLoad(() => api<any[]>(`/orders/by-area${qs({ district_id: districtId })}`), [districtId]);
  const toggle = (id: number) => setOpen((p) => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const sum = (k: string) => (data ?? []).reduce((t, a) => t + a[k], 0);
  const count = (n: number) => (n > 0 ? num(n) : '');

  return (
    <>
      <Section title="Pending by area" actions={<button className="small secondary" onClick={reload}>Refresh</button>}>
        <div className="toolbar">
          <select value={districtId} onChange={(e) => setDistrictId(e.target.value)} aria-label="District">
            <option value="">All districts</option>
            {districts.data?.filter((d: any) => d.store_count > 0).map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
          <span className="grow" />
          <span className="muted">Orders not invoiced yet. Click an area to see its orders.</span>
        </div>
        <Loading loading={loading && !data} error={error} />
        {data && (data.length === 0 ? <Empty>Nothing pending</Empty> : (
          <div className="table-wrap">
            <table className="grid">
              <thead><tr><th>Area</th><th>District</th><th className="n">Stores</th><th className="n">Orders</th>
                <th className="n">No Delivery Note</th><th className="n">Waiting for pickup</th><th className="n">Loading</th><th className="n">To invoice</th>
                <th className="n">Qty</th><th className="n">Value ₹</th><th>Oldest</th></tr></thead>
              <tbody>
                {data.map((a) => (
                  <Fragment key={a.area_id}>
                    <tr className="click" onClick={() => toggle(a.area_id)}>
                      <td><button type="button" className="link" aria-expanded={open.has(a.area_id)}
                        onClick={(e) => { e.stopPropagation(); toggle(a.area_id); }}>{open.has(a.area_id) ? '▾' : '▸'} <b>{a.area}</b></button></td>
                      <td>{a.district}</td><td className="n">{num(a.stores)}</td><td className="n"><b>{num(a.orders.length)}</b></td>
                      <td className="n">{count(a.no_note)}</td><td className="n">{count(a.waiting)}</td><td className="n">{count(a.loading)}</td><td className="n">{count(a.to_invoice)}</td>
                      <td className="n">{num(a.units)}</td><td className="n">{money(a.value)}</td><td>{age(a.oldest)}</td>
                    </tr>
                    {open.has(a.area_id) && (
                      <tr><td colSpan={11} style={{ padding: '4px 8px 12px 28px' }}>
                        <table className="grid">
                          <thead><tr><th>Order</th><th>Taken</th><th>Store</th><th>Rep</th><th>Delivery Note</th><th>Stage</th>
                            <th className="n">Qty</th><th className="n">Value ₹</th></tr></thead>
                          <tbody>
                            {a.orders.map((o: any) => (
                              <tr key={o.id} className={'click' + (o.stale ? ' pending' : '')} onClick={() => setOrderId(o.id)}>
                                <td>{o.order_no}</td><td>{fmtDate(o.submitted_at)} · {age(o.submitted_at)}</td><td>{o.store}</td><td>{o.rep}</td>
                                <td>{o.delivery_note_no}</td><td><Stage o={o} /></td>
                                <td className="n">{num(o.boxes)}</td><td className="n">{money(o.value)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </td></tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
              <tfoot><tr><td colSpan={2}><b>Total</b></td><td className="n"><b>{num(sum('stores'))}</b></td>
                <td className="n"><b>{num(data.reduce((t, a) => t + a.orders.length, 0))}</b></td>
                <td className="n">{num(sum('no_note'))}</td><td className="n">{num(sum('waiting'))}</td><td className="n">{num(sum('loading'))}</td><td className="n">{num(sum('to_invoice'))}</td>
                <td className="n"><b>{num(sum('units'))}</b></td><td className="n"><b>{money(sum('value'))}</b></td><td /></tr></tfoot>
            </table>
          </div>
        ))}
      </Section>
      {orderId && <OrderDetail id={orderId} onClose={() => setOrderId(null)} onChanged={reload}
        onEdit={(o) => { setOrderId(null); setEditing(o); }} />}
      {editing && <OrderEditor order={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
    </>
  );
}
