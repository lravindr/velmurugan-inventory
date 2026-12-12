import { z } from 'zod';
import pg from 'pg';

// numeric -> number, bigint -> number, date -> 'YYYY-MM-DD' string
pg.types.setTypeParser(1700, (v) => parseFloat(v));
pg.types.setTypeParser(20, (v) => parseInt(v, 10));
pg.types.setTypeParser(1082, (v) => v);

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL ?? 'postgres:///vinv',
  options: '-c timezone=Asia/Kolkata',
});

export type Db = pg.Pool | pg.PoolClient;

export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const result = await fn(c);
    await c.query('COMMIT');
    return result;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

export async function rows<T = any>(db: Db, sql: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query(sql, params)).rows as T[];
}

export async function one<T = any>(db: Db, sql: string, params: unknown[] = []): Promise<T | undefined> {
  return (await db.query(sql, params)).rows[0] as T | undefined;
}

export class HttpError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message);
  }
}

export const notFound = (what: string) => new HttpError(404, `${what} not found`);

export async function audit(db: Db, userId: number, action: string, entity: string,
                            entityId: string | number | null, details?: unknown) {
  await db.query(
    'INSERT INTO audit_log (user_id, action, entity, entity_id, details) VALUES ($1, $2, $3, $4, $5)',
    [userId, action, entity, entityId === null ? null : String(entityId), details ?? null]);
}

/** Financial year label for a date, April–March: 2026-10-31 -> "2026-27". */
export function financialYear(isoDate: string): string {
  const [y, m] = isoDate.split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

/**
 * Next gap-free number in a series for the date's financial year. Must run inside the
 * caller's transaction so a rollback also gives the number back.
 * INV -> VA/2026-27/00001 (R23); other series -> VA/CN/2026-27/00001 (R24).
 */
export async function nextNumber(c: pg.PoolClient, series: string, isoDate: string): Promise<string> {
  const fy = financialYear(isoDate);
  const { last_no } = (await c.query(
    `INSERT INTO number_series (series, fy, last_no) VALUES ($1, $2, 1)
     ON CONFLICT (series, fy) DO UPDATE SET last_no = number_series.last_no + 1
     RETURNING last_no`, [series, fy])).rows[0];
  const prefix = (await one<{ value: string }>(c, "SELECT value FROM setting WHERE key = 'number_prefix'"))?.value ?? 'VA';
  const seq = String(last_no).padStart(5, '0');
  return series === 'INV' ? `${prefix}/${fy}/${seq}` : `${prefix}/${series}/${fy}/${seq}`;
}

export async function todayIst(db: Db): Promise<string> {
  return (await one<{ d: string }>(db, "SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date AS d"))!.d;
}

/** A true/false query-string filter. ("false" must mean false: z.coerce.boolean() would read any text as true.) */
export const queryFlag = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1');
