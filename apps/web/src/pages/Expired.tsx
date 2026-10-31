import { api, fmtDate, num, useLoad } from '../api';
import { Empty, ErrorBox, Loading, Section, WriteOffButton, useAction, useCan } from '../components';

/** Expired batches still holding stock: unsellable, waiting for Super Admin write-off (R31). */
export function Expired() {
  const can = useCan();
  const { data, loading, error, reload } = useLoad(() => api('/expired'), []);
  const action = useAction();

  const writeOff = async (b: any) => {
    const ok = await action.run(() => api(`/expired/${b.id}/write-off`, { method: 'POST' }));
    if (ok) reload();
  };

  return (
    <Section title="Expired stock">
      <p className="muted" style={{ marginTop: 0 }}>A batch is sellable until the end of its expiry month. Expired boxes can't be ordered or loaded.</p>
      <ErrorBox error={action.error} />
      <Loading loading={loading && !data} error={error} />
      {data && (data.length === 0 ? <Empty>No expired stock</Empty> : (
        <div className="table-wrap">
          <table className="grid">
            <thead><tr><th>Company</th><th>Item</th><th className="n">MRP</th><th>Barcode</th><th>Expiry</th><th>Receipt</th><th>Received</th>
              <th className="n">Boxes</th>{can('stock.adjust') && <th />}</tr></thead>
            <tbody>
              {data.map((b: any) => (
                <tr key={b.id} className="pending">
                  <td>{b.manufacturer}</td><td>{b.item}</td><td className="n">{num(b.mrp)}</td><td>{b.barcode}</td><td>{b.expiry}</td>
                  <td>{b.receipt_no}</td><td>{fmtDate(b.receipt_date)}</td><td className="n">{num(b.sellable_qty)}</td>
                  {can('stock.adjust') && <td><WriteOffButton busy={action.busy} onConfirm={() => writeOff(b)} qty={b.sellable_qty} /></td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </Section>
  );
}

