import type { FastifyReply, FastifyRequest } from 'fastify';
import { HttpError, one, pool } from './db.js';

export type Role = 'SUPER_ADMIN' | 'SALES_ADMIN' | 'EMPLOYEE';

export interface SessionUser {
  id: number;
  full_name: string;
  username: string | null;
  role: Role;
  is_sales_rep: boolean;
  is_warehouse: boolean;
}

/** Capabilities from the role table in docs/business-rules.md. */
export type Cap =
  | 'users.manage' | 'settings.manage' | 'import'
  | 'items.view' | 'items.manage' | 'rates.view' | 'rates.manage' // rates.manage: set rates directly and approve proposals
  | 'rates.propose'    // propose rate changes for a Super Admin to approve (R11a)
  | 'stores.view' | 'stores.manage'
  | 'stock.view' | 'stock.receive' | 'stock.adjust' | 'inspection.manage' | 'cost.view'
  // Milestone 2
  | 'orders.create'     // take orders (own orders only, unless orders.manage)
  | 'orders.manage'     // see and change everyone's orders
  | 'dispatch.plan'     // plan truck loads, close them, generate invoices
  | 'dispatch.scan'     // scan boxes onto a truck
  | 'invoices.view'
  | 'returns.record'    // record a return against an invoice, cancel it before it arrives
  | 'returns.receive'   // receive returned boxes (Good / Damaged-Expired), see returns
  | 'reports.stock';    // stock reports (Super Admin, Sales Admin, Warehouse; not reps)

const ALL_CAPS: Cap[] = ['users.manage', 'settings.manage', 'import', 'items.view', 'items.manage',
  'rates.view', 'rates.manage', 'rates.propose', 'stores.view', 'stores.manage', 'stock.view', 'stock.receive',
  'stock.adjust', 'inspection.manage', 'cost.view',
  'orders.create', 'orders.manage', 'dispatch.plan', 'dispatch.scan', 'invoices.view', 'returns.record', 'returns.receive', 'reports.stock'];

export function capsFor(u: SessionUser): Cap[] {
  if (u.role === 'SUPER_ADMIN') return ALL_CAPS;
  const caps = new Set<Cap>(['items.view', 'stock.view', 'stores.view']);
  if (u.role === 'SALES_ADMIN') {
    for (const c of ['stores.manage', 'rates.view', 'rates.propose', 'cost.view', 'orders.create', 'orders.manage',
                     'dispatch.plan', 'dispatch.scan', 'invoices.view', 'returns.record', 'returns.receive', 'reports.stock'] as Cap[]) caps.add(c);
  }
  if (u.role === 'EMPLOYEE' && u.is_warehouse) {
    caps.add('stock.receive');
    caps.add('dispatch.scan');
    caps.add('returns.receive');
    caps.add('reports.stock');
  }
  if (u.role === 'EMPLOYEE' && u.is_sales_rep) caps.add('orders.create');
  return [...caps];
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
    `SELECT u.id, u.full_name, u.username, u.role, u.is_sales_rep, u.is_warehouse
       FROM user_session s JOIN app_user u ON u.id = s.user_id
      WHERE s.id = $1 AND s.expires_at > now() AND u.active`, [sid]);
  if (!user) throw new HttpError(401, 'Session expired, please sign in again');
  req.user = user;
}

export function requireCap(req: FastifyRequest, cap: Cap) {
  if (!capsFor(req.user).includes(cap)) throw new HttpError(403, 'You do not have permission to do this');
}

export const can = (req: FastifyRequest, cap: Cap) => capsFor(req.user).includes(cap);
