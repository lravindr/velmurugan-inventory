import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api, inWords, money, num, useLoad } from '../api';
import { Empty, Loading, Section, useAction, useCan } from '../components';
import { NearExpiry } from './NearExpiry';

export function Dashboard() {
  const can = useCan();
  const { data: a, loading, error, reload } = useLoad(() => api('/alerts'), []);
  // The Super Admin manages near-expiry and expired stock right here (R31); others see the list only.
  const manageExpiry = can('stock.adjust');
  if (!a) return <Loading loading={loading} error={error} />;

  return (
    <>
      <Notifications />
      <div className="tiles">
        <Tile value={num(a.total_boxes)} label="Boxes in stock (sellable)" to="/stock" />
        <Tile value={num(a.skus_in_stock)} label="Item + MRP lines in stock" to="/stock" />
        {a.stock_value !== undefined && <Tile value={'₹' + money(a.stock_value)} label={
          [inWords(a.stock_value) && `₹${inWords(a.stock_value)}`, 'stock value at cost',
           a.batches_without_cost ? `(${num(a.batches_without_cost)} batches without cost)` : ''].filter(Boolean).join(' · ')} />}
        <Tile value={a.near_expiry.length} label={`Batches expiring within ${a.near_expiry_days} days`} warn={a.near_expiry.length > 0}
          anchor={manageExpiry ? 'near-expiry' : undefined} />
        <Tile value={a.low_stock.length} label="Items below minimum stock" warn={a.low_stock.length > 0} />
        <Tile value={num(a.expired_batches)} label="Expired batches holding stock" bad={a.expired_batches > 0}
          anchor={manageExpiry ? 'near-expiry' : undefined} />
        {can('returns.receive') && <Tile value={num(a.returns_to_receive)} label="Returns waiting to be received" warn={a.returns_to_receive > 0} to="/returns" />}
        {can('items.manage') && <Tile value={num(a.receipt_requests_pending)} label="Receipts waiting for your approval"
          warn={a.receipt_requests_pending > 0} to="/rate-approvals" />}
        {can('rates.view') && <Tile value={num(a.rate_requests_pending)} label={can('rates.manage') ? 'Price changes waiting for your approval' : 'Price changes waiting for approval'}
          warn={a.rate_requests_pending > 0} to="/rate-approvals" />}
        {can('rates.view') && <Tile value={num(a.unrated_in_stock)} label="New MRPs in stock without rates" warn={a.unrated_in_stock > 0} to="/rates" />}
      </div>

      {manageExpiry && <NearExpiry onChange={reload} />}

      <div className="grid-half">
        {!manageExpiry && <Section title={`Near expiry (${a.near_expiry_days} days)`} flush>
          {a.near_expiry.length === 0 ? <Empty>No batches expiring soon</Empty> : (
            <div className="table-wrap">
              <table className="grid">
                <thead><tr><th>Company</th><th>Item</th><th className="n">MRP</th><th>Barcode</th><th>Expiry</th><th className="n">Days left</th><th className="n">Boxes</th></tr></thead>
                <tbody>
                  {a.near_expiry.map((b: any) => (
                    <tr key={b.id} className={b.days_left <= 30 ? 'pending' : ''}>
                      <td>{b.manufacturer}</td><td>{b.item}</td><td className="n">{num(b.mrp)}</td><td>{b.barcode}</td>
                      <td>{b.expiry}</td><td className="n">{num(b.days_left)}</td><td className="n">{num(b.sellable_qty)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>}
        <Section title="Low stock" flush>
          {a.low_stock.length === 0 ? <Empty>No items below their minimum</Empty> : (
            <div className="table-wrap">
              <table className="grid">
                <thead><tr><th>Company</th><th>Item</th><th className="n">MRP</th><th className="n">Available</th><th className="n">Minimum</th></tr></thead>
                <tbody>
                  {a.low_stock.map((s: any) => (
                    <tr key={s.sku_id}><td>{s.manufacturer}</td><td>{s.item}</td><td className="n">{num(s.mrp)}</td>
                      <td className="n">{num(s.available_qty)}</td><td className="n">{num(s.min_stock)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>
      </div>
    </>
  );
}

function Tile({ value, label, to, anchor, warn, bad }: { value: ReactNode; label: string; to?: string; anchor?: string; warn?: boolean; bad?: boolean }) {
  const cls = 'tile' + (bad ? ' bad' : warn ? ' warn' : '');
  const inner = <><div className="v">{value}</div><div className="l">{label}</div></>;
  if (anchor) return <a href={`#${anchor}`} className={cls}
    onClick={(e) => { e.preventDefault(); document.getElementById(anchor)?.scrollIntoView({ behavior: 'smooth' }); }}>{inner}</a>;
  return to ? <Link to={to} className={cls}>{inner}</Link> : <div className={cls}>{inner}</div>;
}

/** Messages for this user, e.g. orders cut automatically when stock went down (R14). */
function Notifications() {
  const { data, reload } = useLoad(() => api('/notifications'), []);
  const { busy, run } = useAction();
  const unread = (data ?? []).filter((n: any) => !n.read_at);
  if (unread.length === 0) return null;
  return (
    <Section title={`Notifications (${unread.length})`} actions={
      <button className="small" disabled={busy} onClick={async () => { await run(() => api('/notifications/read', { method: 'POST' })); reload(); }}>Mark all read</button>}>
      <ul style={{ margin: 0, paddingLeft: 18 }}>
        {unread.map((n: any) => <li key={n.id}>{n.message} <span className="muted">· {new Date(n.created_at).toLocaleString('en-IN')}</span></li>)}
      </ul>
    </Section>
  );
}
