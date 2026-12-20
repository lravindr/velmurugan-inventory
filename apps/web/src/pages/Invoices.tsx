import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, fmtDate, money, num, qs, useLoad } from '../api';
import { Empty, Loading, Section } from '../components';

export function Invoices() {
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const { data, loading, error } = useLoad(() => api(`/invoices${qs({ q, from, to })}`), [q, from, to]);
  const total = (data ?? []).reduce((s: number, v: any) => s + v.total, 0);
  return (
    <Section title="Invoices">
      <div className="toolbar">
        <input placeholder="Invoice no. or store" value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="row">From <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="row">To <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <span className="grow" />
        {data && <span>{num(data.length)} invoices · <b>₹{money(total)}</b></span>}
      </div>
      <Loading loading={loading && !data} error={error} />
      {data && (data.length === 0 ? <Empty>No invoices yet — the rep generates one when the Delivery Agent has confirmed the Delivery Note</Empty> : (
        <div className="table-wrap">
          <table className="grid">
            <thead><tr><th>Invoice</th><th>Date</th><th>Store</th><th>Area</th><th>District</th><th>Delivery Note</th>
              <th className="n">Qty</th><th className="n">Amount ₹</th></tr></thead>
            <tbody>
              {data.map((v: any) => (
                <tr key={v.id} className="click" onClick={() => nav(`/invoices/${v.id}`)}>
                  <td>{v.invoice_no}</td><td>{fmtDate(v.invoice_date)}</td><td>{v.store_name}</td><td>{v.store_area}</td><td>{v.district}</td>
                  <td>{v.load_no}</td><td className="n">{num(v.boxes)}</td><td className="n">{money(v.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </Section>
  );
}
