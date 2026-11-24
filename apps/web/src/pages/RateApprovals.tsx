import { useState } from 'react';
import { api, fmtDateTime, money, num, qs, useLoad } from '../api';
import { Empty, ErrorBox, Loading, Modal, Section, useAction, useAuth, useCan } from '../components';

const STATUS_TAG: Record<string, string> = { PENDING: 'warn', APPROVED: 'ok', REJECTED: 'bad', WITHDRAWN: 'grey' };

/** Price approvals (R11a): Sales Admins' proposed R1/R2/R3 changes, approved or rejected by a Super Admin. */
export function RateApprovals() {
  const can = useCan();
  const { me } = useAuth();
  const [status, setStatus] = useState<'PENDING' | 'DECIDED'>('PENDING');
  const [rejecting, setRejecting] = useState<any>(null);
  const { data, loading, error, reload } = useLoad(() => api(`/rate-requests${qs({ status })}`), [status]);
  const action = useAction();
  const act = async (path: string) => { if (await action.run(() => api(path, { body: {} }))) reload(); };

  return (
    <Section title="Price approvals">
      <div className="toolbar">
        <label className="row"><input type="radio" checked={status === 'PENDING'} onChange={() => setStatus('PENDING')} /> Waiting for approval</label>
        <label className="row"><input type="radio" checked={status === 'DECIDED'} onChange={() => setStatus('DECIDED')} /> Decided</label>
        <span className="grow" />
        <span className="muted">{can('rates.manage')
          ? 'Approving applies the new rates at once; they affect only orders placed afterwards.'
          : 'Rates you propose on Rate Update wait here until a Super Admin approves them.'}</span>
      </div>
      <ErrorBox error={action.error} />
      <Loading loading={loading && !data} error={error} />
      {data && (data.length === 0 ? <Empty>{status === 'PENDING' ? 'Nothing waiting for approval' : 'No decided requests yet'}</Empty> : (
        <div className="table-wrap">
          <table className="grid">
            <thead><tr>
              <th>Proposed</th><th>By</th><th>Company</th><th>Group</th><th>Item</th><th className="n">MRP</th><th className="n">Available</th>
              <th className="n">Current R1 / R2 / R3</th><th className="n">Proposed R1 / R2 / R3</th>
              {status === 'DECIDED' ? <th>Decision</th> : <th />}
            </tr></thead>
            <tbody>
              {data.map((r: any) => {
                // Current rates moved on since the proposal (e.g. a Super Admin edited them): show what it was based on.
                const changed = r.status === 'PENDING' && (r.cur_r1 !== r.old_r1 || r.cur_r2 !== r.old_r2 || r.cur_r3 !== r.old_r3);
                return (
                  <tr key={r.id}>
                    <td>{fmtDateTime(r.requested_at)}</td><td>{r.requested_by}</td>
                    <td>{r.manufacturer}</td><td>{r.item_group}</td><td>{r.item} <span className="muted">{r.unit} ({r.content})</span></td>
                    <td className="n">{num(r.mrp)}</td><td className="n">{num(r.available_qty)}</td>
                    <td className="n">{rates(r.cur_r1, r.cur_r2, r.cur_r3)}
                      {changed && <div className="tag warn" title={`Proposed against ${rates(r.old_r1, r.old_r2, r.old_r3)}`}>changed since proposed</div>}</td>
                    <td className="n"><b>{rates(r.r1, r.r2, r.r3)}</b></td>
                    {status === 'DECIDED' ? (
                      <td><span className={'tag ' + STATUS_TAG[r.status]}>{r.status.toLowerCase()}</span>{' '}
                        {r.decided_by} · {fmtDateTime(r.decided_at)}{r.reject_reason && <div className="muted">{r.reject_reason}</div>}</td>
                    ) : (
                      <td className="row">
                        {can('rates.manage') && <>
                          <button className="small" disabled={action.busy} onClick={() => act(`/rate-requests/${r.id}/approve`)}>Approve</button>
                          <button className="small secondary" disabled={action.busy} onClick={() => setRejecting(r)}>Reject</button>
                        </>}
                        {!can('rates.manage') && r.requested_by_id === me.user.id &&
                          <button className="small secondary" disabled={action.busy} onClick={() => act(`/rate-requests/${r.id}/withdraw`)}>Withdraw</button>}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ))}
      {rejecting && <RejectForm r={rejecting} onClose={() => setRejecting(null)} onDone={() => { setRejecting(null); reload(); }} />}
    </Section>
  );
}

const rates = (r1: number | null, r2: number | null, r3: number | null) =>
  r1 === null ? 'not set' : `${money(r1)} / ${money(r2)} / ${money(r3)}`;

function RejectForm({ r, onClose, onDone }: { r: any; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction();
  const reject = async () => { if (await run(() => api(`/rate-requests/${r.id}/reject`, { body: { reason } }))) onDone(); };
  return (
    <Modal title={`Reject · ${r.item} · MRP ${num(r.mrp)}`} onClose={onClose}
      actions={<><button className="secondary" onClick={onClose}>Cancel</button><button disabled={busy || !reason.trim()} onClick={reject}>Reject</button></>}>
      <ErrorBox error={error} />
      <p style={{ marginTop: 0 }}>{r.requested_by} proposed <b>{rates(r.r1, r.r2, r.r3)}</b>. The reason is shown to them.</p>
      <div className="form">
        <label>Reason</label><input value={reason} onChange={(e) => setReason(e.target.value)} autoFocus placeholder="e.g. R1 too high for this MRP" />
      </div>
    </Modal>
  );
}
