import { createContext, useContext, useEffect, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { ApiError, api, qs, useLoad } from './api';

export type Cap =
  | 'users.manage' | 'settings.manage'
  | 'items.view' | 'items.manage' | 'rates.view' | 'rates.manage' | 'rates.propose' | 'items.group'
  | 'stores.view' | 'stores.manage' | 'stores.add'
  | 'stock.view' | 'stock.receive' | 'stock.adjust' | 'cost.view'
  | 'orders.create' | 'orders.all' | 'orders.manage' | 'dispatch.plan' | 'dispatch.scan' | 'invoices.view'
  | 'returns.record' | 'returns.receive' | 'reports.view' | 'reports.stock' | 'reports.commission' | 'dashboard.view';

export interface Me {
  user: { id: number; full_name: string; username: string; role: string };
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

export function Section({ title, actions, children, flush, id }: {
  title: ReactNode; actions?: ReactNode; children: ReactNode; flush?: boolean; id?: string;
}) {
  return (
    <div className="section" id={id}>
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

/** The five personas (R10); each user has exactly one. */
export const ROLE_LABEL: Record<string, string> = {
  SUPER_ADMIN: 'Super Admin', ADMIN: 'Admin', SALES_REP: 'Sales Rep', RECEIVING_AGENT: 'Receiving Agent', DELIVERY_AGENT: 'Delivery Agent',
};
export const ROLE_HELP: Record<string, string> = {
  SUPER_ADMIN: 'Everything: users, settings, rates, all approvals, write-offs, commission report.',
  ADMIN: 'Orders, stores, price proposals, item grouping, reports.',
  SALES_REP: 'Talks to customers and takes orders; sees only their own.',
  RECEIVING_AGENT: 'Receives trucks with cost (approved by a Super Admin) and handles returns.',
  DELIVERY_AGENT: 'Plans the truck, loads it by barcode, closes it into invoices.',
};

export function roleText(u: { role: string }) {
  return ROLE_LABEL[u.role] ?? u.role;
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

/** An item pack is a count and a unit, e.g. "60 PAK". */
export const splitPack = (content: string) => {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(.*)$/.exec(content ?? '');
  return m ? { count: m[1], unit: m[2].trim().toUpperCase() } : { count: '', unit: (content ?? '').trim().toUpperCase() };
};
export const joinPack = (count: string, unit: string) => [count, unit].filter(Boolean).join(' ');

/** Choices for an item's two units (rule 18), from what is in use. */
export function useItemUnits() {
  return useLoad(() => api<{ packaging: string[]; pack: string[] }>('/item-units'), []).data ?? { packaging: ['BOX'], pack: [] };
}

const OTHER = '__other';
/** A dropdown of units with "Other…" for one that isn't listed yet. */
function UnitSelect({ value, options, onChange, label, width }: { value: string; options: string[]; onChange: (v: string) => void; label: string; width: number }) {
  const list = value && !options.includes(value) ? [value, ...options] : options;
  return (
    <select value={value} aria-label={label} title={label} style={{ width }}
      onChange={(e) => {
        if (e.target.value !== OTHER) return onChange(e.target.value);
        const v = window.prompt(`New ${label.toLowerCase()} (for example ${options[0] ?? 'BOX'})`)?.trim().toUpperCase();
        if (v) onChange(v);
      }}>
      {!value && <option value="">{label}…</option>}
      {list.map((u) => <option key={u} value={u}>{u}</option>)}
      <option value={OTHER}>Other…</option>
    </select>
  );
}

/** Packaging dropdown (BOX, CASE…). */
export function PackagingSelect({ value, onChange, units }: { value: string; onChange: (v: string) => void; units: { packaging: string[] } }) {
  return <UnitSelect value={value} options={units.packaging} onChange={onChange} label="Packaging" width={90} />;
}

/** Item pack: how many, and a unit dropdown — e.g. [60] [PAK ▾]. */
export function ItemPackInput({ value, onChange, units }: { value: string; onChange: (v: string) => void; units: { pack: string[] } }) {
  const { count, unit } = splitPack(value);
  return (
    <span className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
      <NumberInput value={count} onChange={(c) => onChange(joinPack(c, unit))} placeholder="60" aria-label="How many in one packaging" style={{ width: 52 }} />
      <UnitSelect value={unit} options={units.pack} onChange={(u) => onChange(joinPack(count, u))} label="Unit" width={82} />
    </span>
  );
}
