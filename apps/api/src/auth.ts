import type { FastifyReply, FastifyRequest } from 'fastify';
import { HttpError, one, pool } from './db.js';

export type Role = 'SUPER_ADMIN' | 'ADMIN' | 'SALES_REP' | 'RECEIVING_AGENT' | 'DELIVERY_AGENT';

export interface SessionUser {
  id: number;
  full_name: string;
  username: string | null;
  role: Role;
}

/** Capabilities from the persona table in docs/business-rules.md (R10). */
export type Cap =
  | 'users.manage' | 'settings.manage'
  | 'items.view' | 'items.manage' | 'rates.view' | 'rates.manage' // rates.manage: set rates directly and approve proposals
  | 'rates.propose'    // propose rate changes for a Super Admin to approve (R11a)
  | 'items.group'      // set and change item groups (Admin, Super Admin)
  | 'stores.view' | 'stores.manage'
  | 'stores.add'       // add a new store (and its area) — Sales Reps; editing and archiving stay with stores.manage
  | 'stock.view' | 'stock.receive' | 'stock.adjust'
  | 'orders.create'     // take orders (own orders only, unless orders.all)
  | 'orders.all'        // see everyone's orders (Admin, Super Admin)
  | 'orders.manage'     // order and sales reports across all reps (Admin, Super Admin)
  | 'dispatch.scan'     // load Delivery Notes: pick one up, scan, reduce/remove, confirm (Delivery Agent)
  | 'invoices.view'
  | 'returns.record'    // look up a store's invoice to take a return against it
  | 'returns.receive'   // take a return: scan the units, get the Return invoice to be paid (Receiving Agent)
  | 'returns.view'      // the Return invoices list: see, print and pay them (Admin, Super Admin)
  | 'reports.view'      // the Reports screen at all (Admin, Super Admin)
  | 'dashboard.view'    // the Dashboard (Super Admin, Admin)
  | 'reports.stock'     // stock reports
  | 'reports.commission'; // sales-rep volume for commission (Super Admin)

const ALL_CAPS: Cap[] = ['users.manage', 'settings.manage', 'items.view', 'items.manage',
  'rates.view', 'rates.manage', 'rates.propose', 'items.group', 'stores.view', 'stores.manage', 'stores.add', 'stock.view', 'stock.receive',
  'stock.adjust', 'orders.create', 'orders.all', 'orders.manage', 'dispatch.scan', 'invoices.view',
  'returns.record', 'returns.receive', 'returns.view', 'reports.view', 'reports.stock', 'reports.commission', 'dashboard.view'];

const PERSONA_CAPS: Record<Exclude<Role, 'SUPER_ADMIN'>, Cap[]> = {
  // Everyone's orders, stores, price proposals, grouping, invoices, reports.
  ADMIN: ['stores.manage', 'rates.view', 'rates.propose', 'items.group', 'orders.create', 'orders.all', 'orders.manage',
          'invoices.view', 'returns.view', 'reports.view', 'reports.stock'],
  // Talks to customers and takes orders (sees only their own); generates each order's Delivery Note and invoice and sees
  // those invoices. No Dashboard, Rate Update or Reports.
  SALES_REP: ['orders.create', 'stores.add', 'invoices.view'],
  // Receives trucks (prices approved by a Super Admin) and takes returns; the Admin pays the Return invoice.
  // No Invoices screen: to take a return they look the invoice up from Returns (returns.record).
  RECEIVING_AGENT: ['stock.receive', 'returns.record', 'returns.receive'],
  // Picks up Delivery Notes, loads them by barcode, reduces/removes items and confirms them. No invoices.
  DELIVERY_AGENT: ['dispatch.scan'],
};

export function capsFor(u: SessionUser): Cap[] {
  if (u.role === 'SUPER_ADMIN') return ALL_CAPS;
  // The Receiving and Delivery Agents have no Dashboard, Stores or Stock screens: they receive trucks and returns, or
  // load trucks, nothing else. The Sales Rep has no Dashboard either; they start on Orders.
  const base: Cap[] = u.role === 'RECEIVING_AGENT' || u.role === 'DELIVERY_AGENT' ? ['items.view']
    : u.role === 'SALES_REP' ? ['items.view', 'stock.view', 'stores.view'] : ['items.view', 'stock.view', 'stores.view', 'dashboard.view'];
  return [...base, ...(PERSONA_CAPS[u.role] ?? [])];
}

declare module 'fastify' {
  interface FastifyRequest {
    user: SessionUser;
  }
}

export const SESSION_COOKIE = 'sid';
export const SESSION_HOURS = 12;
export const MOBILE_SESSION_HOURS = 24 * 7;

/** Browser sends the session as a cookie; the Android app sends it as a Bearer token. */
export function sessionId(req: FastifyRequest): string | undefined {
  const auth = req.headers.authorization;
  if (auth?.startsWith('Bearer ')) return auth.slice(7).trim() || undefined;
  return req.cookies[SESSION_COOKIE];
}

export async function loadSession(req: FastifyRequest, _reply: FastifyReply) {
  const sid = sessionId(req);
  if (!sid) throw new HttpError(401, 'Not signed in');
  const user = await one<SessionUser>(pool,
    `SELECT u.id, u.full_name, u.username, u.role
       FROM user_session s JOIN app_user u ON u.id = s.user_id
      WHERE s.id = $1 AND s.expires_at > now() AND u.active`, [sid]);
  if (!user) throw new HttpError(401, 'Session expired, please sign in again');
  req.user = user;
}

export function requireCap(req: FastifyRequest, cap: Cap, ...orCaps: Cap[]) {
  const caps = capsFor(req.user);
  if (![cap, ...orCaps].some((c) => caps.includes(c))) throw new HttpError(403, 'You do not have permission to do this');
}

export const can = (req: FastifyRequest, cap: Cap) => capsFor(req.user).includes(cap);
