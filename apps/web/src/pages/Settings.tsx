import { useEffect, useState } from 'react';
import { api, fmtDateTime, useLoad } from '../api';
import { ErrorBox, Loading, Section, useAction } from '../components';

const FIELDS: [string, string, string?][] = [
  ['company_name', 'Company name'],
  ['company_tagline', 'Tagline'],
  ['address1', 'Address line 1'],
  ['address2', 'Address line 2'],
  ['place', 'Place'],
  ['pin', 'PIN'],
  ['contact', 'Contact number'],
  ['number_prefix', 'Document prefix', 'e.g. VA → VA/2026-27/00001'],
  ['near_expiry_days', 'Near-expiry warning (days)'],
  ['stale_order_days', 'Flag orders older than (days)', 'used from Milestone 2'],
];

export function Settings() {
  const { data, loading, error } = useLoad(() => api('/settings'), []);
  const [f, setF] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);
  const action = useAction();
  const audit = useLoad(() => api('/audit'), []);
  useEffect(() => { if (data) setF(data); }, [data]);

  const save = async () => {
    setSaved(false);
    const ok = await action.run(() => api('/settings', { method: 'PUT', body: f }));
    if (ok) { setSaved(true); audit.reload(); }
  };

  return (
    <>
      <Section title="Company & settings">
        <Loading loading={loading} error={error} />
        <ErrorBox error={action.error} />
        {saved && <div className="notice">Settings saved.</div>}
        {data && (
          <div className="form" style={{ maxWidth: 700 }}>
            {FIELDS.map(([k, label, hint]) => (
              <SettingField key={k} label={label} hint={hint} value={f[k] ?? ''} onChange={(v) => setF({ ...f, [k]: v })} />
            ))}
            <span /><div><button disabled={action.busy} onClick={save}>Save settings</button></div>
          </div>
        )}
      </Section>
      <Section title="Activity log (latest 300)" flush>
        {audit.data && (
          <div className="table-wrap" style={{ maxHeight: 400 }}>
            <table className="grid">
              <thead><tr><th>When</th><th>User</th><th>Action</th><th>Record</th></tr></thead>
              <tbody>
                {audit.data.map((a: any) => (
                  <tr key={a.id}><td>{fmtDateTime(a.at)}</td><td>{a.user_name}</td><td>{a.action}</td><td>{a.entity}{a.entity_id ? ` #${a.entity_id}` : ''}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </>
  );
}

function SettingField({ label, hint, value, onChange }: { label: string; hint?: string; value: string; onChange: (v: string) => void }) {
  return (
    <>
      <label>{label}</label>
      <div className="row"><input value={value} onChange={(e) => onChange(e.target.value)} style={{ flex: 1 }} />{hint && <span className="muted">{hint}</span>}</div>
    </>
  );
}
