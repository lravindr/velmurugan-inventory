import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, fmtDate, fmtDateTime, money, num, qs, useLoad } from '../api';
import { Empty, ErrorBox, Loading, Modal, Section, useAction, useCan } from '../components';

/** Decide where trucks go today (R4a), create loads, and open them for planning and scanning. */
export function Dispatch() {
  const can = useCan();
  const nav = useNavigate();
  const [status, setStatus] = useState('OPEN');
  const [creating, setCreating] = useState<any>(null);
  const overview = useLoad(() => (can('dispatch.plan') ? api('/dispatch/overview') : Promise.resolve([])), []);
  const loads = useLoad(() => api(`/loads${qs({ status })}`), [status]);

  return (
    <>
      {can('dispatch.plan') && (
        <Section title="Orders waiting, by district" flush>
          <Loading loading={overview.loading && !overview.data} error={overview.error} />
          {overview.data && (overview.data.length === 0 ? <Empty>No reserved orders waiting for a truck</Empty> : (
            <div className="table-wrap">
              <table className="grid">
                <thead><tr><th>District</th><th className="n">Stores</th><th className="n">Orders</th><th className="n">Qty</th>
                  <th className="n">Value ₹</th><th>Oldest order</th><th className="n">Open trucks</th><th /></tr></thead>
                <tbody>
                  {overview.data.map((d: any) => (
                    <tr key={d.district_id}>
                      <td><b>{d.district}</b></td><td className="n">{num(d.stores)}</td><td className="n">{num(d.orders)}</td>
                      <td className="n">{num(d.boxes)}</td><td className="n">{money(d.value)}</td><td>{fmtDateTime(d.oldest)}</td>
                      <td className="n">{d.open_loads || ''}</td>
                      <td><button className="small" onClick={() => setCreating({ district_id: d.district_id, district: d.district })}>New truck</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </Section>
      )}

      <Section title="Truck loads" actions={
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="OPEN">Open</option><option value="CLOSED">Closed</option><option value="CANCELLED">Cancelled</option><option value="">All</option>
        </select>} flush>
        <Loading loading={loads.loading && !loads.data} error={loads.error} />
        {loads.data && (loads.data.length === 0 ? <Empty>No loads</Empty> : (
          <div className="table-wrap">
            <table className="grid">
              <thead><tr><th>Load</th><th>Date</th><th>District</th><th>Vehicle</th><th>Driver</th><th className="n">Stores</th>
                <th className="n">Scanned / planned</th><th className="n">Invoices</th><th>Status</th></tr></thead>
              <tbody>
                {loads.data.map((l: any) => (
                  <tr key={l.id} className={'click' + (l.status === 'OPEN' && l.planned > 0 && l.scanned === l.planned ? ' ok' : '')} onClick={() => nav(`/loads/${l.id}`)}>
                    <td>{l.load_no}</td><td>{fmtDate(l.load_date)}</td><td>{l.district}</td><td>{l.vehicle_no}</td><td>{l.driver_name}</td>
                    <td className="n">{num(l.stores)}</td><td className="n">{num(l.scanned)} / {num(l.planned)}</td><td className="n">{l.invoices || ''}</td>
                    <td><span className={'tag ' + (l.status === 'OPEN' ? 'warn' : l.status === 'CLOSED' ? 'ok' : 'grey')}>{l.status.toLowerCase()}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </Section>
      {creating && <NewLoad initial={creating} onClose={() => setCreating(null)} onCreated={(id) => nav(`/loads/${id}`)} />}
      {!can('dispatch.plan') && <p className="muted">Open a load to scan the stock onto the truck. <Link to="/">Home</Link></p>}
    </>
  );
}

function NewLoad({ initial, onClose, onCreated }: { initial: any; onClose: () => void; onCreated: (id: number) => void }) {
  const [vehicle, setVehicle] = useState('');
  const [driver, setDriver] = useState('');
  const { busy, error, run } = useAction();
  const save = async () => {
    const r = await run(() => api('/loads', { body: { district_id: initial.district_id, vehicle_no: vehicle, driver_name: driver } }));
    if (r) onCreated(r.id);
  };
  return (
    <Modal title={`New truck for ${initial.district}`} onClose={onClose}
      actions={<><button className="secondary" onClick={onClose}>Cancel</button><button disabled={busy || !vehicle || !driver} onClick={save}>Create load</button></>}>
      <ErrorBox error={error} />
      <div className="form">
        <label>Vehicle no.</label><input value={vehicle} onChange={(e) => setVehicle(e.target.value.toUpperCase())} placeholder="TN29AB1234" autoFocus />
        <label>Driver name</label><input value={driver} onChange={(e) => setDriver(e.target.value)} />
      </div>
    </Modal>
  );
}
