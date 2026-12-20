import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fmtDateTime, num, qs, useLoad } from '../api';
import { Empty, Loading, Section, useAuth } from '../components';

const STAGE: Record<string, { text: string; tag: string }> = {
  OPEN: { text: 'to load', tag: 'warn' }, LOADED: { text: 'loaded — waiting for the rep to invoice', tag: 'ok' },
  CLOSED: { text: 'invoiced', tag: 'ok' }, CANCELLED: { text: 'nothing loaded', tag: 'grey' },
};

/**
 * Delivery Notes (R3): the reps generate them, one per order. Any Delivery Agent can pick up a waiting one — the first
 * to scan takes it — then loads it, reduces or removes items if needed, and confirms it.
 */
export function Dispatch() {
  const { me } = useAuth();
  const [status, setStatus] = useState('OPEN');
  const { data, loading, error } = useLoad(() => api<any[]>(`/loads${qs({ status })}`), [status]);
  const waiting = (data ?? []).filter((l) => l.status === 'OPEN' && !l.agent_id);
  const mine = (data ?? []).filter((l) => !(l.status === 'OPEN' && !l.agent_id));
  const row = (l: any) => (
    <tr key={l.id} className={l.status === 'OPEN' && !l.agent_id ? 'pending' : ''}>
      <td><Link to={`/loads/${l.id}`}><b>{l.load_no}</b></Link></td><td>{fmtDateTime(l.created_at)}</td>
      <td>{l.store}</td><td>{l.area}</td><td>{l.order_no}</td><td>{l.created_by}</td>
      <td className="n">{num(l.scanned)} / {num(l.planned)}</td>
      <td><span className={`tag ${STAGE[l.status]?.tag}`}>{STAGE[l.status]?.text}</span>{l.agent && l.agent_id !== me.user.id && <span className="muted"> · {l.agent}</span>}</td>
      <td>{l.status === 'OPEN' && <Link className="btn small" to={`/loads/${l.id}`}>{l.agent_id ? 'Continue' : 'Pick up & load'}</Link>}</td>
    </tr>
  );
  const head = <thead><tr><th>Delivery Note</th><th>Generated</th><th>Store</th><th>Area</th><th>Order</th><th>Rep</th>
    <th className="n">Scanned</th><th>Stage</th><th /></tr></thead>;
  return (
    <>
      <Section title="Delivery Notes waiting to be picked up" flush>
        <Loading loading={loading && !data} error={error} />
        {data && (waiting.length === 0 ? <Empty>Nothing waiting. Reps generate a Delivery Note for each order the customer confirms.</Empty> : (
          <div className="table-wrap"><table className="grid">{head}<tbody>{waiting.map(row)}</tbody></table></div>
        ))}
      </Section>
      <Section title="My Delivery Notes" flush actions={
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="OPEN">Loading</option><option value="LOADED">Loaded</option><option value="CLOSED">Invoiced</option><option value="">All</option>
        </select>}>
        {data && (mine.length === 0 ? <Empty>None</Empty> : (
          <div className="table-wrap"><table className="grid">{head}<tbody>{mine.map(row)}</tbody></table></div>
        ))}
      </Section>
    </>
  );
}
