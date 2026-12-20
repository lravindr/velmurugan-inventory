import { useCallback, useEffect, useRef, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { api } from './api';
import { AuthContext, ErrorBox, Modal, roleText, useAction, type Cap, type Me } from './components';
import { Login } from './pages/Login';
import { Dashboard } from './pages/Dashboard';
import { Stock } from './pages/Stock';
import { Receive } from './pages/Receive';
import { Labels } from './pages/Labels';
import { RateApprovals } from './pages/RateApprovals';
import { Stores } from './pages/Stores';
import { Users } from './pages/Users';
import { Settings } from './pages/Settings';
import { Orders } from './pages/Orders';
import { PendingByArea } from './pages/PendingByArea';
import { Dispatch } from './pages/Dispatch';
import { Load } from './pages/Load';
import { Invoices } from './pages/Invoices';
import { CreditNotePrint, InvoicePrint, DeliveryNote } from './pages/Printables';
import { Returns } from './pages/Returns';
import { Reports } from './pages/Reports';

type NavItem = { to: string; label: string; cap?: Cap; or?: Cap; group?: string };
const NAV: NavItem[] = [
  { to: '/', label: 'Dashboard', cap: 'dashboard.view' },
  { to: '/orders', label: 'Orders', cap: 'orders.create', group: 'Sales' },
  { to: '/pending', label: 'Pending by area', cap: 'orders.all', group: 'Sales' },
  { to: '/invoices', label: 'Invoices', cap: 'invoices.view', group: 'Sales' },
  { to: '/stores', label: 'Stores', cap: 'stores.view', group: 'Sales' },
  { to: '/inventory', label: 'Inventory', cap: 'stock.view', group: 'Warehouse' },
  { to: '/receive', label: 'Receive', cap: 'stock.receive', group: 'Warehouse' },
  { to: '/dispatch', label: 'Dispatch', cap: 'dispatch.scan', group: 'Warehouse' },
  { to: '/returns', label: 'Returns', cap: 'returns.receive', or: 'returns.view', group: 'Warehouse' },
  { to: '/rate-approvals', label: 'Approvals', cap: 'items.manage', group: 'Prices' },
  { to: '/reports', label: 'Reports', cap: 'reports.view' },
];
/** Up to this many tabs stay a plain row (Sales Rep, the agents); more are grouped into drop-down menus. */
const FLAT_UP_TO = 6;

/** The top bar's tabs: plain links, or for the Admin / Super Admin drop-down groups (Sales, Warehouse, Prices). */
function TopNav({ items }: { items: NavItem[] }) {
  const location = useLocation();
  const [open, setOpen] = useState<string | null>(null);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => setOpen(null), [location.pathname]);
  useEffect(() => {
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(null); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);
  const link = (n: NavItem) => <NavLink key={n.to} to={n.to} end={n.to === '/'}>{n.label}</NavLink>;
  if (items.length <= FLAT_UP_TO) return <nav ref={ref}>{items.map(link)}</nav>;
  // Keep the NAV order; a group appears where its first tab is, and a group with one tab is just that tab.
  const parts: (NavItem | { group: string; items: NavItem[] })[] = [];
  for (const n of items) {
    if (!n.group) { parts.push(n); continue; }
    const g = parts.find((p): p is { group: string; items: NavItem[] } => 'items' in p && p.group === n.group);
    if (g) g.items.push(n); else parts.push({ group: n.group, items: [n] });
  }
  const here = (n: NavItem) => location.pathname === n.to || location.pathname.startsWith(n.to + '/');
  return (
    <nav ref={ref}>
      {parts.map((p) => {
        if (!('items' in p)) return link(p);
        if (p.items.length === 1) return link(p.items[0]);
        return (
          <div key={p.group} className={'nav-group' + (open === p.group ? ' open' : '')}>
            <button type="button" className={p.items.some(here) ? 'active' : ''} aria-expanded={open === p.group}
              onClick={() => setOpen(open === p.group ? null : p.group)}>{p.group} <span className="caret">▾</span></button>
            <div className="nav-menu">{p.items.map(link)}</div>
          </div>
        );
      })}
    </nav>
  );
}

export function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [company, setCompany] = useState('VELMURUGAN AGENCIES');
  const [changingPassword, setChangingPassword] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const location = useLocation();
  useEffect(() => setMenuOpen(false), [location.pathname]);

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
      <header className={'topbar' + (menuOpen ? ' open' : '')}>
        <div className="brand">{company}<small>Inventory</small></div>
        <button className="menu-toggle secondary" onClick={() => setMenuOpen(!menuOpen)} aria-expanded={menuOpen}>☰ Menu</button>
        <TopNav items={NAV.filter((n) => can(n.cap) || (!!n.or && can(n.or)))} />
        <ProfileMenu name={me.user.full_name} role={roleText(me.user)} canSettings={can('settings.manage')} canUsers={can('users.manage')}
          onPassword={() => setChangingPassword(true)} onSignOut={logout} />
      </header>
      <main>
        <Routes>
          {/* Without a Dashboard (Sales Rep, Receiving Agent) the first tab is the start page. */}
          <Route path="/" element={can('dashboard.view') ? <Dashboard /> : <Navigate to={NAV.find((n) => n.to !== '/' && can(n.cap))?.to ?? '/reports'} replace />} />
          {can('orders.create') && <Route path="/orders" element={<Orders />} />}
          {can('orders.all') && <Route path="/pending" element={<PendingByArea />} />}
          {can('dispatch.scan') && <Route path="/dispatch" element={<Dispatch />} />}
          {can('dispatch.scan') && <Route path="/loads/:id" element={<Load />} />}
          {/* Printed by the rep who generates it; the Delivery Agent works from the Dispatch screen. */}
          {can('orders.create') && <Route path="/loads/:id/sheet" element={<DeliveryNote />} />}
          {can('invoices.view') && <Route path="/invoices" element={<Invoices />} />}
          {can('invoices.view') && <Route path="/invoices/:id" element={<InvoicePrint />} />}
          {(can('returns.receive') || can('returns.view')) && <Route path="/returns" element={<Returns />} />}
          {(can('returns.receive') || can('returns.view')) && <Route path="/credit-notes/:id" element={<CreditNotePrint />} />}
          {can('reports.view') && <Route path="/reports" element={<Reports />} />}
          {can('stock.view') && <Route path="/inventory" element={<Stock />} />}
          {can('stock.view') && <Route path="/stock" element={<Navigate to="/inventory" replace />} />}
          {can('stock.receive') && <Route path="/receive" element={<Receive />} />}
          {(can('stock.view') || can('stock.receive')) && <Route path="/receipts/:id/labels" element={<Labels />} />}
          {can('stock.view') && <Route path="/rates" element={<Navigate to="/inventory" replace />} />}
          {can('items.manage') && <Route path="/rate-approvals" element={<RateApprovals />} />}
          {can('stock.view') && <Route path="/products" element={<Navigate to="/inventory" replace />} />}
          {can('stock.view') && <Route path="/items" element={<Navigate to="/inventory" replace />} />}
          {can('stores.view') && <Route path="/stores" element={<Stores />} />}
          {can('users.manage') && <Route path="/users" element={<Users />} />}
          {can('settings.manage') && <Route path="/settings" element={<Settings />} />}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
      {changingPassword && <ChangePassword onClose={() => setChangingPassword(false)} />}
    </AuthContext.Provider>
  );
}

// Line icons for the profile menu: same size and weight, drawn in the text colour.
const ICON = {
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 0 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 0 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 0 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 0 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z',
  key: 'M2.6 17.4A2 2 0 0 0 2 18.8V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.2a2 2 0 0 0 1.4-.6l.8-.8a6.5 6.5 0 1 0-4-4Z M16.5 7.5h.01',
  users: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z M22 21v-2a4 4 0 0 0-3-3.9 M16 3.1a4 4 0 0 1 0 7.8',
  signOut: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4 M16 17l5-5-5-5 M21 12H9',
};
const Icon = ({ d }: { d: string }) => (
  <svg className="menu-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
);

/** Profile icon (initials) at the top right: who's signed in, Users and Settings (Super Admin), Change password, Sign out. */
function ProfileMenu({ name, role, canSettings, canUsers, onPassword, onSignOut }: {
  name: string; role: string; canSettings: boolean; canUsers: boolean; onPassword: () => void; onSignOut: () => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const location = useLocation();
  useEffect(() => setOpen(false), [location.pathname]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
  return (
    <div className="profile" ref={box}>
      <button className="avatar" onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open} title={`${name} · ${role}`}>{initials}</button>
      {open && (
        <div className="profile-menu" role="menu">
          <div className="profile-head"><span className="avatar big">{initials}</span><div><b>{name}</b><div className="muted">{role}</div></div></div>
          {canUsers && <NavLink to="/users" role="menuitem"><Icon d={ICON.users} />Users</NavLink>}
          {canSettings && <NavLink to="/settings" role="menuitem"><Icon d={ICON.settings} />Settings</NavLink>}
          <button role="menuitem" onClick={() => { setOpen(false); onPassword(); }}><Icon d={ICON.key} />Change password</button>
          <button role="menuitem" onClick={() => { setOpen(false); onSignOut(); }}><Icon d={ICON.signOut} />Sign out</button>
        </div>
      )}
    </div>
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
