import { useEffect, useState } from 'react';
import { api, fmtDate, fmtDateTime, money, num, qs, todayIso, useLoad } from '../api';
import { Empty, Loading, NumberInput, Section, useCan } from '../components';

type Col = { key: string; label: string; type?: 'int' | 'money' | 'date' | 'datetime' | 'pct' | 'text' };
// Per-unit figures that make no sense added up.
const NO_TOTAL = new Set(['mrp', 'rate', 'min_stock', 'days_left', 'days_old']);
const summable = (c: Col) => (c.type === 'int' || c.type === 'money') && !NO_TOTAL.has(c.key);
const GROUP_BY = [['store', 'Store'], ['item', 'Item'], ['manufacturer', 'Company'], ['district', 'District'], ['date', 'Day'], ['month', 'Month']];

const show = (v: any, t?: Col['type']) =>
  v === null || v === undefined ? '' : t === 'money' ? money(v) : t === 'int' ? num(v) : t === 'pct' ? `${v}%`
    : t === 'date' ? fmtDate(v) : t === 'datetime' ? fmtDateTime(v) : String(v);

/** Plain values for CSV: numbers unformatted so Excel can add them up; dates as DD/MM/YYYY. */
const raw = (v: any, t?: Col['type']) =>
  v === null || v === undefined ? '' : t === 'date' ? fmtDate(v) : t === 'datetime' ? fmtDateTime(v) : String(v);

function downloadCsv(name: string, columns: Col[], data: any[]) {
  const cell = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const lines = [columns.map((c) => cell(c.label)).join(','), ...data.map((r) => columns.map((c) => cell(raw(r[c.key], c.type))).join(','))];
  // The byte-order mark makes Excel read ₹ and Tamil names correctly.
  const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${name}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

/** Fixed reports with CSV export (R38). Which reports appear depends on the user's role. */
export function Reports() {
  const can = useCan();
  const { data: list } = useLoad(() => api('/reports'), []);
  const [id, setId] = useState('');
  const today = todayIso();
  const [p, setP] = useState({ from: today.slice(0, 8) + '01', to: today, district_id: '', manufacturer_id: '', rep_id: '', days: '', group_by: 'store', q: '' });
  const report = list?.find((r: any) => r.id === id);
  useEffect(() => { if (list?.length && !id) setId(list[0].id); }, [list]);
  const has = (k: string) => report?.params.includes(k);
  const query = report ? qs({
    ...(has('period') ? { from: p.from, to: p.to } : {}), district_id: has('district') ? p.district_id : '',
    manufacturer_id: has('manufacturer') ? p.manufacturer_id : '', rep_id: has('rep') ? p.rep_id : '',
    days: has('days') ? p.days : '', group_by: has('group_by') ? p.group_by : '', q: has('q') ? p.q : '',
  }) : '';
  const { data, loading, error } = useLoad(() => (report ? api(`/reports/${id}${query}`) : Promise.resolve(null)), [id, query]);
  const districts = useLoad(() => api('/districts'), []);
  const manufacturers = useLoad(() => api('/manufacturers'), []);
  const reps = useLoad(() => (can('orders.manage') ? api('/reports/reps') : Promise.resolve([])), []);
  const set = (k: keyof typeof p) => (v: string) => setP({ ...p, [k]: v });

  if (!list) return <Loading loading error={undefined} />;
  const groups = [...new Set<string>(list.map((r: any) => r.group))];
  const totals = data?.columns.filter(summable);

  return (
    <div className="grid2">
      <Section title="Reports" flush>
        {groups.map((g) => (
          <div key={g}>
            <div className="muted" style={{ padding: '8px 12px 2px', fontWeight: 600 }}>{g}</div>
            <table className="grid"><tbody>
              {list.filter((r: any) => r.group === g).map((r: any) => (
                <tr key={r.id} className={'click' + (r.id === id ? ' selected' : '')} onClick={() => setId(r.id)}><td>{r.title}</td></tr>
              ))}
            </tbody></table>
          </div>
        ))}
      </Section>

      <Section title={report?.title ?? 'Report'} actions={data && data.rows.length > 0 &&
        <button className="small" onClick={() => downloadCsv(`${id}-${today}`, data.columns, data.rows)}>Download CSV</button>}>
        {report?.note && <p className="muted" style={{ marginTop: 0 }}>{report.note}</p>}
        <div className="toolbar">
          {has('period') && <>
            <label className="row">From <input type="date" value={p.from} onChange={(e) => set('from')(e.target.value)} /></label>
            <label className="row">To <input type="date" value={p.to} onChange={(e) => set('to')(e.target.value)} /></label>
          </>}
          {has('group_by') && <select value={p.group_by} onChange={(e) => set('group_by')(e.target.value)}>
            {GROUP_BY.map(([v, l]) => <option key={v} value={v}>By {l.toLowerCase()}</option>)}
          </select>}
          {has('district') && <select value={p.district_id} onChange={(e) => set('district_id')(e.target.value)}>
            <option value="">All districts</option>
            {districts.data?.map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>}
          {has('manufacturer') && <select value={p.manufacturer_id} onChange={(e) => set('manufacturer_id')(e.target.value)}>
            <option value="">All companies</option>
            {manufacturers.data?.map((m: any) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>}
          {has('rep') && report.rep_choice && <select value={p.rep_id} onChange={(e) => set('rep_id')(e.target.value)}>
            <option value="">All reps</option>
            {reps.data?.map((r: any) => <option key={r.id} value={r.id}>{r.full_name}</option>)}
          </select>}
          {has('days') && <label className="row">Within <NumberInput value={p.days} onChange={set('days')} placeholder="60" style={{ width: 60 }} /> days</label>}
          {has('q') && <input placeholder="Search" value={p.q} onChange={(e) => set('q')(e.target.value)} />}
          <span className="grow" />
          {data && <span className="muted">{num(data.rows.length)} rows</span>}
        </div>
        <Loading loading={loading && !data} error={error} />
        {data && (data.rows.length === 0 ? <Empty>Nothing for these filters</Empty> : (
          <div className="table-wrap">
            <table className="grid">
              <thead><tr>{data.columns.map((c: Col) => <th key={c.key} className={c.type && c.type !== 'text' && c.type !== 'date' && c.type !== 'datetime' ? 'n' : ''}>{c.label}</th>)}</tr></thead>
              <tbody>
                {data.rows.slice(0, 2000).map((r: any, n: number) => (
                  <tr key={n}>{data.columns.map((c: Col) => <td key={c.key} className={c.type === 'int' || c.type === 'money' || c.type === 'pct' ? 'n' : ''}>{show(r[c.key], c.type)}</td>)}</tr>
                ))}
              </tbody>
              {totals.length > 0 && (
                <tfoot><tr>{data.columns.map((c: Col, n: number) => (
                  <td key={c.key} className="n"><b>{n === 0 ? 'Total' : summable(c)
                    ? show(data.rows.reduce((s: number, r: any) => s + (Number(r[c.key]) || 0), 0), c.type) : ''}</b></td>
                ))}</tr></tfoot>
              )}
            </table>
          </div>
        ))}
        {data && data.rows.length > 2000 && <p className="muted">Showing 2,000 of {num(data.rows.length)} rows on screen; the CSV has all of them.</p>}
      </Section>
    </div>
  );
}
