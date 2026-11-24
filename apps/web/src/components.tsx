import { createContext, useContext, useEffect, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { ApiError, api, qs, useLoad } from './api';

export type Cap =
  | 'users.manage' | 'settings.manage' | 'import'
  | 'items.view' | 'items.manage' | 'rates.view' | 'rates.manage' | 'rates.propose'
  | 'stores.view' | 'stores.manage'
  | 'stock.view' | 'stock.receive' | 'stock.adjust' | 'inspection.manage' | 'cost.view'
  | 'orders.create' | 'orders.manage' | 'dispatch.plan' | 'dispatch.scan' | 'invoices.view'
  | 'returns.record' | 'returns.receive' | 'reports.stock';

export interface Me {
  user: { id: number; full_name: string; username: string; role: string; is_sales_rep: boolean; is_warehouse: boolean };
  caps: Cap[];
}

export const AuthContext = createContext<{ me: Me; logout: () => void }>(null!);
export const useAuth = () => useContext(AuthContext);
/** True on phone-width screens, where reps use the app (pages switch tables for cards). */
export function useIsPhone() {
  const query = '(max-width: 700px)';
  const [phone, setPhone] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const onChange = () => setPhone(m.matches);
    m.addEventListener('change', onChange);
    return () => m.removeEventListener('change', onChange);
  }, []);
  return phone;
}

export const useCan = () => {
  const { me } = useAuth();
  return (cap: Cap) => me.caps.includes(cap);
};

export function Section({ title, actions, children, flush }: {
  title: ReactNode; actions?: ReactNode; children: ReactNode; flush?: boolean;
}) {
  return (
    <div className="section">
      <h2><span>{title}</span><span className="spacer" />{actions}</h2>
      <div className={flush ? 'body flush' : 'body'}>{children}</div>
    </div>
  );
}

export function Modal({ title, onClose, children, actions, wide }: {
  title: ReactNode; onClose: () => void; children: ReactNode; actions?: ReactNode; wide?: boolean;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={wide ? 'modal wide' : 'modal'}>
        <h3><span>{title}</span><button onClick={onClose} aria-label="Close">✕</button></h3>
        <div className="content">{children}</div>
        {actions && <div className="actions">{actions}</div>}
      </div>
    </div>
  );
}

export function ErrorBox({ error }: { error?: unknown }) {
  if (!error) return null;
  const msg = error instanceof Error ? error.message : String(error);
  const details = error instanceof ApiError && Array.isArray(error.details) ? (error.details as string[]) : null;
  return (
    <div className="error">
      {msg}
      {details && <ul>{details.slice(0, 50).map((d) => <li key={d}>{d}</li>)}</ul>}
    </div>
  );
}

/** Runs an async action, tracking busy state and the last error. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(true);
    setError(undefined);
    try {
      return await fn();
    } catch (e) {
      setError(e);
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, setError, run };
}

/**
 * Number-only text field. Accepts digits (and up to `decimals` decimal places); commas typed
 * or pasted in Indian format ("1,23,456.50") are removed. Anything else is ignored, so the
 * value is always a plain number string or empty.
 */
export function NumberInput({ value, onChange, decimals = 0, className = 'num', ...rest }: {
  value: string | number; onChange: (v: string) => void; decimals?: 0 | 2; className?: string;
} & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'>) {
  const pattern = decimals ? /^\d*(\.\d{0,2})?$/ : /^\d*$/;
  return (
    <input {...rest} type="text" className={className} inputMode={decimals ? 'decimal' : 'numeric'}
      value={value} autoComplete="off"
      onChange={(e) => {
        const v = e.target.value.replace(/[,\s₹]/g, '');
        if (pattern.test(v)) onChange(v);
      }} />
  );
}

/** Item groups (e.g. "Double Egg") of one manufacturer, or of all; hidden when there are none. */
export function GroupSelect({ manufacturerId, value, onChange }: {
  manufacturerId: string | number | null; value: string; onChange: (v: string) => void;
}) {
  const { data } = useLoad(() => api(`/item-groups${qs({ manufacturer_id: manufacturerId })}`), [manufacturerId]);
  const names = [...new Set<string>((data ?? []).map((g: any) => g.name))];
  // A group from another manufacturer would match nothing, so drop it when the manufacturer changes.
  useEffect(() => { if (data && value && !names.includes(value)) onChange(''); }, [data]);
  if (names.length === 0) return null;
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">All groups</option>
      {names.map((n) => <option key={n} value={n}>{n}</option>)}
    </select>
  );
}

export function Empty({ children = 'Nothing to show' }: { children?: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function Loading({ loading, error }: { loading: boolean; error?: string }) {
  if (error) return <div className="error">{error}</div>;
  return loading ? <div className="empty">Loading…</div> : null;
}

export const ROLE_LABEL: Record<string, string> = {
  SUPER_ADMIN: 'Super Admin', SALES_ADMIN: 'Sales Admin', EMPLOYEE: 'Employee',
};

export function roleText(u: { role: string; is_sales_rep: boolean; is_warehouse: boolean }) {
  if (u.role !== 'EMPLOYEE') return ROLE_LABEL[u.role];
  return [u.is_sales_rep && 'Sales Rep', u.is_warehouse && 'Warehouse'].filter(Boolean).join(' + ');
}

/** Two-step destructive button: asks for confirmation inline. */
export function WriteOffButton({ onConfirm, busy, qty }: { onConfirm: () => void; busy: boolean; qty: number }) {
  const [confirming, setConfirming] = useState(false);
  if (!confirming) return <button className="small danger" onClick={() => setConfirming(true)}>Write off</button>;
  return (
    <span className="row">
      Write off {qty}?
      <button className="small danger" disabled={busy} onClick={onConfirm}>Yes</button>
      <button className="small secondary" onClick={() => setConfirming(false)}>No</button>
    </span>
  );
}
