import { useState } from 'react';
import { api, fmtDateTime, money, num, qs, useLoad } from '../api';
import { Empty, ErrorBox, Loading, NumberInput, Section, useAction, useCan } from '../components';

/** Rate Update: R1/R2/R3 per item + MRP. New MRPs can't be ordered until rated (R20). */
export function Rates() {
  const can = useCan();
  const [pending, setPending] = useState(true);
  const [manufacturerId, setManufacturerId] = useState('');
  const [q, setQ] = useState('');
  const { data: manufacturers } = useLoad(() => api('/manufacturers'), []);
  const { data, loading, error, reload } = useLoad(
    () => api(`/rates${qs({ pending, manufacturer_id: manufacturerId, q })}`), [pending, manufacturerId, q]);

  return (
    <Section title="Rate Update">
      <div className="toolbar">
        <label className="row"><input type="checkbox" checked={pending} onChange={(e) => setPending(e.target.checked)} /> Only MRPs without rates</label>
        <select value={manufacturerId} onChange={(e) => setManufacturerId(e.target.value)}>
          <option value="">All manufacturers</option>
          {manufacturers?.map((m: any) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
        <input placeholder="Search item" value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="grow" />
        <span className="muted">Rates are per box, with R1 ≥ R2 ≥ R3. Changing a rate affects only orders placed afterwards.</span>
      </div>
      <Loading loading={loading && !data} error={error} />
      {data && (data.length === 0 ? <Empty>{pending ? 'All MRPs have rates' : 'No items'}</Empty> : (
        <div className="table-wrap">
          <table className="grid">
            <thead><tr>
              <th>Company</th><th>Item</th><th>Unit</th><th className="n">MRP</th><th className="n">Available</th>
              <th className="n">R1</th><th className="n">R2</th><th className="n">R3</th><th>Last set</th>{can('rates.manage') && <th />}
            </tr></thead>
            <tbody>
              {data.map((s: any) => can('rates.manage')
                ? <RateRow key={s.id} s={s} onSaved={reload} />
                : (
                  <tr key={s.id} className={s.r1 === null ? 'pending' : ''}>
                    <td>{s.manufacturer}</td><td>{s.item}</td><td>{s.unit} ({s.content})</td><td className="n">{num(s.mrp)}</td>
                    <td className="n">{num(s.available_qty)}</td><td className="n">{money(s.r1)}</td><td className="n">{money(s.r2)}</td>
                    <td className="n">{money(s.r3)}</td><td>{s.rates_set_at && `${fmtDateTime(s.rates_set_at)} · ${s.rates_set_by}`}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      ))}
    </Section>
  );
}

function RateRow({ s, onSaved }: { s: any; onSaved: () => void }) {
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
    const ok = await run(() => api(`/skus/${s.id}/rates`, { method: 'PUT', body: { r1: Number(r.r1), r2: Number(r.r2), r3: Number(r.r3) } }));
    if (ok) onSaved();
  };
  const input = (k: 'r1' | 'r2' | 'r3') => (
    <NumberInput decimals={2} value={r[k]} onChange={(v) => setR({ ...r, [k]: v })}
      onKeyDown={(e) => e.key === 'Enter' && dirty && valid && save()} />
  );
  return (
    <tr className={s.r1 === null ? 'pending' : ''}>
      <td>{s.manufacturer}</td><td>{s.item}</td><td>{s.unit} ({s.content})</td><td className="n">{num(s.mrp)}</td>
      <td className="n">{num(s.available_qty)}</td>
      <td className="n">{input('r1')}</td><td className="n">{input('r2')}</td><td className="n">{input('r3')}</td>
      <td>{s.rates_set_at && `${fmtDateTime(s.rates_set_at)} · ${s.rates_set_by}`}</td>
      <td>
        <button className="small" disabled={busy || !dirty || !valid} onClick={save}>Save</button>
        {dirty && orderError && <div className="tag bad" style={{ marginTop: 4 }}>{orderError}</div>}
        {error ? <ErrorBox error={error} /> : null}
      </td>
    </tr>
  );
}
