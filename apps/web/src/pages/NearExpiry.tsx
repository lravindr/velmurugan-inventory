import { useState } from 'react';
import { api, fmtDate, num, qs, useLoad } from '../api';
import { Empty, ErrorBox, Loading, NumberInput, Section, WriteOffButton, useAction } from '../components';

/**
 * Near expiry (Super Admin's dashboard): batches holding stock that expire within the chosen number of days,
 * soonest first. Batches already expired are listed first, in red, with a write-off (R31).
 */
export function NearExpiry({ onChange }: { onChange?: () => void }) {
  const [days, setDays] = useState('');
  const { data, loading, error, reload } = useLoad(() => api(`/near-expiry${qs({ days })}`), [days]);
  const action = useAction();

  const writeOff = async (b: any) => {
    const ok = await action.run(() => api(`/expired/${b.id}/write-off`, { method: 'POST' }));
    if (ok) { reload(); onChange?.(); }
  };
  const batches: any[] = data?.batches ?? [];
  const expired = batches.filter((b) => b.expired);
  const boxes = (list: any[]) => list.reduce((s, b) => s + b.sellable_qty, 0);

  return (
    <Section title="Near expiry & expired stock" id="near-expiry">
      <div className="toolbar">
        <label className="row">Expiring within <NumberInput value={days} onChange={setDays} placeholder={String(data?.days ?? 60)} style={{ width: 70 }} /> days</label>
        <span className="grow" />
        {data && <span className="muted">
          {num(batches.length - expired.length)} batch(es), {num(boxes(batches) - boxes(expired))} boxes expiring
          {expired.length > 0 && <> · <b style={{ color: '#c62828' }}>{num(expired.length)} expired ({num(boxes(expired))} boxes)</b></>}
        </span>}
      </div>
      <p className="muted" style={{ marginTop: 0 }}>A batch is sellable until the end of its expiry month. Expired boxes can't be ordered or loaded; write them off here.</p>
      <ErrorBox error={action.error} />
      <Loading loading={loading && !data} error={error} />
      {data && (batches.length === 0 ? <Empty>Nothing expiring within {data.days} days</Empty> : (
        <div className="table-wrap">
          <table className="grid">
            <thead><tr><th>Company</th><th>Group</th><th>Item</th><th className="n">MRP</th><th>Barcode</th><th>Expiry</th><th className="n">Days left</th>
              <th>Receipt</th><th>Received</th><th className="n">Boxes</th><th /></tr></thead>
            <tbody>
              {batches.map((b) => (
                <tr key={b.id} className={b.expired ? 'pending' : ''}>
                  <td>{b.manufacturer}</td><td>{b.item_group}</td><td>{b.item}</td><td className="n">{num(b.mrp)}</td><td>{b.barcode}</td><td>{b.expiry}</td>
                  <td className="n">{b.expired ? <span className="tag bad">expired</span>
                    : <span className={b.days_left <= 30 ? 'tag warn' : ''}>{num(b.days_left)}</span>}</td>
                  <td>{b.receipt_no}</td><td>{fmtDate(b.receipt_date)}</td><td className="n">{num(b.sellable_qty)}</td>
                  <td>{b.expired && <WriteOffButton busy={action.busy} onConfirm={() => writeOff(b)} qty={b.sellable_qty} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </Section>
  );
}
