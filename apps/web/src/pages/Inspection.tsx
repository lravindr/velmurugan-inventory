import { useState } from 'react';
import { api, fmtDateTime, num, qs, useLoad } from '../api';
import { Empty, ErrorBox, Loading, Modal, Section, WriteOffButton, useAction, useCan } from '../components';

const STATUSES = [['PENDING', 'Pending'], ['RESTORED', 'Restored'], ['WRITTEN_OFF', 'Written off']] as const;

/** Returned goods marked damaged/expired or with unknown barcodes (R16, R37). Returns arrive in Milestone 3. */
export function Inspection() {
  const can = useCan();
  const [status, setStatus] = useState('PENDING');
  const [restoring, setRestoring] = useState<any>(null);
  const { data, loading, error, reload } = useLoad(() => api(`/inspection${qs({ status })}`), [status]);
  const action = useAction();

  const writeOff = async (x: any) => {
    const ok = await action.run(() => api(`/inspection/${x.id}/write-off`, { method: 'POST' }));
    if (ok) reload();
  };

  return (
    <Section title="Pending inspection" actions={
      <select value={status} onChange={(e) => setStatus(e.target.value)}>
        {STATUSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>}>
      <p className="muted" style={{ marginTop: 0 }}>Damaged, expired or unidentified returned boxes. They are not sellable until a Super Admin restores them.</p>
      <ErrorBox error={action.error} />
      <Loading loading={loading && !data} error={error} />
      {data && (data.length === 0 ? <Empty>Nothing here</Empty> : (
        <div className="table-wrap">
          <table className="grid">
            <thead><tr><th>Since</th><th>Company</th><th>Item</th><th className="n">MRP</th><th>Barcode</th><th>Expiry</th>
              <th className="n">Boxes</th><th>Source</th>{status !== 'PENDING' && <th>Resolved</th>}
              {status === 'PENDING' && can('inspection.manage') && <th />}</tr></thead>
            <tbody>
              {data.map((x: any) => (
                <tr key={x.id}>
                  <td>{fmtDateTime(x.created_at)}</td><td>{x.manufacturer}</td><td>{x.item}</td><td className="n">{num(x.mrp)}</td>
                  <td>{x.barcode ?? <span className="tag warn">unknown</span>}</td><td>{x.expiry}</td><td className="n">{num(x.qty)}</td>
                  <td>{x.source === 'RETURN' ? 'Return' : 'Return (no barcode)'}</td>
                  {status !== 'PENDING' && <td>{x.resolved_at && `${fmtDateTime(x.resolved_at)} · ${x.resolved_by}`}</td>}
                  {status === 'PENDING' && can('inspection.manage') && <td className="row">
                    <button className="small" onClick={() => setRestoring(x)}>Restore</button>
                    <WriteOffButton busy={action.busy} qty={x.qty} onConfirm={() => writeOff(x)} />
                  </td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      {restoring && <RestoreForm x={restoring} onClose={() => setRestoring(null)} onSaved={() => { setRestoring(null); reload(); }} />}
    </Section>
  );
}

function RestoreForm({ x, onClose, onSaved }: { x: any; onClose: () => void; onSaved: () => void }) {
  const [barcode, setBarcode] = useState('');
  const { busy, error, run } = useAction();
  const save = async () => {
    const ok = await run(async () => {
      let batch_id: number | undefined;
      if (!x.batch_id) batch_id = (await api(`/batches/lookup${qs({ barcode })}`)).id;
      return api(`/inspection/${x.id}/restore`, { body: { batch_id } });
    });
    if (ok) onSaved();
  };
  return (
    <Modal title={`Restore ${num(x.qty)} × ${x.item} (MRP ${num(x.mrp)}) to sellable stock`} onClose={onClose}
      actions={<><button className="secondary" onClick={onClose}>Cancel</button>
        <button disabled={busy || (!x.batch_id && !barcode)} onClick={save}>Restore</button></>}>
      <ErrorBox error={error} />
      {x.batch_id
        ? <p>The boxes go back into batch <b>{x.barcode}</b> (exp {x.expiry}).</p>
        : <div className="form"><label>Into batch barcode</label>
            <input value={barcode} onChange={(e) => setBarcode(e.target.value)} placeholder="same item and MRP, not expired" autoFocus /></div>}
    </Modal>
  );
}
