import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fmtDateTime, money, num, qs, useLoad, pack, packaging } from '../api';
import { Empty, ErrorBox, GroupSelect, Loading, NumberInput, Section, useAction, useCan } from '../components';

/**
 * Rate Update: R1/R2/R3 per item + MRP. New MRPs can't be ordered until rated (R20).
 * Super Admins save directly; Admins propose, and a Super Admin approves (R11a).
 */
export function Rates() {
  const can = useCan();
  const editable = can('rates.manage') || can('rates.propose');
  const [pending, setPending] = useState(true);
  const [manufacturerId, setManufacturerId] = useState('');
  const [group, setGroup] = useState('');
  const [q, setQ] = useState('');
  const { data: manufacturers } = useLoad(() => api('/manufacturers'), []);
  const { data, loading, error, reload } = useLoad(
    () => api(`/rates${qs({ pending, manufacturer_id: manufacturerId, item_group: group, q })}`), [pending, manufacturerId, group, q]);

  return (
    <Section title="Rate Update">
      <div className="toolbar">
        <label className="row"><input type="checkbox" checked={pending} onChange={(e) => setPending(e.target.checked)} /> Only MRPs without rates</label>
        <select value={manufacturerId} onChange={(e) => setManufacturerId(e.target.value)}>
          <option value="">All manufacturers</option>
          {manufacturers?.map((m: any) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
        <GroupSelect manufacturerId={manufacturerId} value={group} onChange={setGroup} />
        <input placeholder="Search item" value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="grow" />
        <span className="muted">Rates are per unit, with R1 ≥ R2 ≥ R3. Changing a rate affects only orders placed afterwards.
          {!can('rates.manage') && can('rates.propose') && <> Your changes go to a Super Admin for <Link to="/rate-approvals">approval</Link>.</>}</span>
      </div>
      <Loading loading={loading && !data} error={error} />
      {data && (data.length === 0 ? <Empty>{pending ? 'All MRPs have rates' : 'No items'}</Empty> : (
        <div className="table-wrap">
          <table className="grid">
            <thead><tr>
              <th>Company</th><th>Group</th><th>Item</th><th>Unit</th><th className="n">MRP</th><th className="n">Available</th>
              <th className="n">R1</th><th className="n">R2</th><th className="n">R3</th><th>Last set</th>{editable && <th />}
            </tr></thead>
            <tbody>
              {data.map((s: any) => editable
                ? <RateRow key={s.id} s={s} direct={can('rates.manage')} onSaved={reload} />
                : (
                  <tr key={s.id} className={s.r1 === null ? 'pending' : ''}>
                    <td>{s.manufacturer}</td><td>{s.item_group}</td><td>{s.item}</td><td>{packaging(s)}</td><td>{pack(s)}</td><td className="n">{num(s.mrp)}</td>
                    <td className="n">{num(s.available_qty)}</td><td className="n">{money(s.r1)}</td><td className="n">{money(s.r2)}</td>
                    <td className="n">{money(s.r3)}</td><td>{s.rates_set_at && `${fmtDateTime(s.rates_set_at)} · ${s.rates_set_by}`}<PendingTag s={s} /></td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      ))}
    </Section>
  );
}

function PendingTag({ s }: { s: any }) {
  if (!s.request_id) return null;
  return (
    <Link to="/rate-approvals" className="tag warn" style={{ display: 'inline-block', marginTop: 4 }}
      title={`Proposed by ${s.req_by}, waiting for a Super Admin`}>
      Pending: {money(s.req_r1)} / {money(s.req_r2)} / {money(s.req_r3)}
    </Link>
  );
}

/** direct: Super Admin saves the rates; otherwise the change is proposed for approval. */
function RateRow({ s, direct, onSaved }: { s: any; direct: boolean; onSaved: () => void }) {
  const saved = { r1: String(s.r1 ?? ''), r2: String(s.r2 ?? ''), r3: String(s.r3 ?? '') };
  const [r, setR] = useState(saved);
  const { busy, error, run } = useAction();
  const dirty = r.r1 !== saved.r1 || r.r2 !== saved.r2 || r.r3 !== saved.r3;
  const filled = [r.r1, r.r2, r.r3].every((v) => Number(v) > 0);
  // R1 >= R2 >= R3 (rule 20a)
  const orderError = !filled ? null
    : Number(r.r1) < Number(r.r2) ? 'R1 must be at least R2'
    : Number(r.r2) < Number(r.r3) ? 'R2 must be at least R3' : null;
  const valid = filled && !orderError;
  const save = async () => {
    const body = { r1: Number(r.r1), r2: Number(r.r2), r3: Number(r.r3) };
    const ok = await run(() => direct ? api(`/skus/${s.id}/rates`, { method: 'PUT', body }) : api(`/skus/${s.id}/rate-requests`, { body }));
    if (ok) onSaved();
  };
  const input = (k: 'r1' | 'r2' | 'r3') => (
    <NumberInput decimals={2} value={r[k]} onChange={(v) => setR({ ...r, [k]: v })}
      onKeyDown={(e) => e.key === 'Enter' && dirty && valid && save()} />
  );
  return (
    <tr className={s.r1 === null ? 'pending' : ''}>
      <td>{s.manufacturer}</td><td>{s.item_group}</td><td>{s.item}</td><td>{packaging(s)}</td><td>{pack(s)}</td><td className="n">{num(s.mrp)}</td>
      <td className="n">{num(s.available_qty)}</td>
      <td className="n">{input('r1')}</td><td className="n">{input('r2')}</td><td className="n">{input('r3')}</td>
      <td>{s.rates_set_at && `${fmtDateTime(s.rates_set_at)} · ${s.rates_set_by}`}<PendingTag s={s} /></td>
      <td>
        <button className="small" disabled={busy || !dirty || !valid} onClick={save}>{direct ? 'Save' : 'Propose'}</button>
        {dirty && orderError && <div className="tag bad" style={{ marginTop: 4 }}>{orderError}</div>}
        {error ? <ErrorBox error={error} /> : null}
      </td>
    </tr>
  );
}
