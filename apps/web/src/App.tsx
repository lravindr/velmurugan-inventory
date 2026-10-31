import { useCallback, useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { api } from './api';
import { AuthContext, ErrorBox, Modal, roleText, useAction, type Cap, type Me } from './components';
import { Login } from './pages/Login';
import { Dashboard } from './pages/Dashboard';
import { Stock } from './pages/Stock';
import { Receive } from './pages/Receive';
import { Labels } from './pages/Labels';
import { Rates } from './pages/Rates';
import { Items } from './pages/Items';
import { Stores } from './pages/Stores';
import { Adjustments } from './pages/Adjustments';
import { Expired } from './pages/Expired';
import { Inspection } from './pages/Inspection';
import { Import } from './pages/Import';
import { Users } from './pages/Users';
import { Settings } from './pages/Settings';

const NAV: { to: string; label: string; cap?: Cap }[] = [
  { to: '/', label: 'Dashboard' },
  { to: '/stock', label: 'Stock', cap: 'stock.view' },
  { to: '/receive', label: 'Receive', cap: 'stock.receive' },
  { to: '/rates', label: 'Rate Update', cap: 'rates.view' },
  { to: '/items', label: 'Items', cap: 'items.view' },
  { to: '/stores', label: 'Stores', cap: 'stores.view' },
  { to: '/adjustments', label: 'Adjustments', cap: 'stock.adjust' },
  { to: '/expired', label: 'Expired', cap: 'stock.view' },
  { to: '/inspection', label: 'Inspection', cap: 'stock.view' },
  { to: '/import', label: 'Import', cap: 'import' },
  { to: '/users', label: 'Users', cap: 'users.manage' },
  { to: '/settings', label: 'Settings', cap: 'settings.manage' },
];

export function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [company, setCompany] = useState('VELMURUGAN AGENCIES');
  const [changingPassword, setChangingPassword] = useState(false);

  const refresh = useCallback(() => {
    api<Me>('/auth/me').then(setMe).catch(() => setMe(null));
  }, []);

  useEffect(() => {
    refresh();
    const onExpired = () => setMe(null);
    window.addEventListener('session-expired', onExpired);
    return () => window.removeEventListener('session-expired', onExpired);
  }, [refresh]);

  useEffect(() => {
    if (me) api('/settings').then((s) => s.company_name && setCompany(s.company_name)).catch(() => {});
  }, [me]);

  const logout = useCallback(() => {
    api('/auth/logout', { method: 'POST' }).finally(() => setMe(null));
  }, []);

  if (me === undefined) return <div className="empty">Loading…</div>;
  if (me === null) return <Login onLogin={refresh} />;

  const can = (c?: Cap) => !c || me.caps.includes(c);

  return (
    <AuthContext.Provider value={{ me, logout }}>
      <header className="topbar">
        <div className="brand">{company}<small>Inventory</small></div>
        <nav>
          {NAV.filter((n) => can(n.cap)).map((n) => (
            <NavLink key={n.to} to={n.to} end={n.to === '/'}>{n.label}</NavLink>
          ))}
        </nav>
        <div className="who">
          {me.user.full_name} · {roleText(me.user)}
          <button className="small secondary" onClick={() => setChangingPassword(true)}>Password</button>
          <button className="small" onClick={logout}>Sign out</button>
        </div>
      </header>
      <main>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          {can('stock.view') && <Route path="/stock" element={<Stock />} />}
          {can('stock.receive') && <Route path="/receive" element={<Receive />} />}
          {can('stock.view') && <Route path="/receipts/:id/labels" element={<Labels />} />}
          {can('rates.view') && <Route path="/rates" element={<Rates />} />}
          {can('items.view') && <Route path="/items" element={<Items />} />}
          {can('stores.view') && <Route path="/stores" element={<Stores />} />}
          {can('stock.adjust') && <Route path="/adjustments" element={<Adjustments />} />}
          {can('stock.view') && <Route path="/expired" element={<Expired />} />}
          {can('stock.view') && <Route path="/inspection" element={<Inspection />} />}
          {can('import') && <Route path="/import" element={<Import />} />}
          {can('users.manage') && <Route path="/users" element={<Users />} />}
          {can('settings.manage') && <Route path="/settings" element={<Settings />} />}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
      {changingPassword && <ChangePassword onClose={() => setChangingPassword(false)} />}
    </AuthContext.Provider>
  );
}

function ChangePassword({ onClose }: { onClose: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [done, setDone] = useState(false);
  const { busy, error, run } = useAction();
  const save = () => run(() => api('/auth/password', { body: { current, next } })).then((r) => r && setDone(true));
  return (
    <Modal title="Change password" onClose={onClose}
      actions={done ? <button onClick={onClose}>Close</button>
        : <><button className="secondary" onClick={onClose}>Cancel</button>
            <button disabled={busy || next.length < 6} onClick={save}>Save</button></>}>
      <ErrorBox error={error} />
      {done ? <div className="notice">Password changed.</div> : (
        <div className="form">
          <label>Current</label><input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoFocus />
          <label>New</label><input type="password" value={next} onChange={(e) => setNext(e.target.value)} placeholder="at least 6 characters" />
        </div>
      )}
    </Modal>
  );
}
