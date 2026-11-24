import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { ZodError } from 'zod';
import { HttpError } from './db.js';
import { loadSession } from './auth.js';
import { authRoutes, publicAuthRoutes } from './routes/auth.js';
import { userRoutes } from './routes/users.js';
import { settingRoutes } from './routes/settings.js';
import { storeRoutes } from './routes/stores.js';
import { itemRoutes } from './routes/items.js';
import { receiptRoutes } from './routes/receipts.js';
import { stockRoutes } from './routes/stock.js';
import { importRoutes } from './routes/imports.js';
import { dashboardRoutes } from './routes/dashboard.js';
import { orderRoutes } from './routes/orders.js';
import { dispatchRoutes } from './routes/dispatch.js';
import { invoiceRoutes } from './routes/invoices.js';
import { returnRoutes } from './routes/returns.js';
import { reportRoutes } from './routes/reports.js';

/** Builds the API without listening, so tests can drive it with app.inject(). */
export async function buildApp(opts: { logger?: boolean } = {}) {
  const app = Fastify({ logger: opts.logger === false ? false : { level: process.env.LOG_LEVEL ?? 'info' }, bodyLimit: 10 * 1024 * 1024 });

  await app.register(cookie);
  app.addContentTypeParser('text/csv', { parseAs: 'string' }, (_req, body, done) => done(null, body));

  // Postgres constraint errors become readable 4xx responses.
  const PG_ERRORS: Record<string, [number, string]> = {
    '23505': [409, 'A record with the same value already exists'],
    '23503': [409, 'This record is linked to other data'],
    '23514': [400, 'A value is outside the allowed range'],
  };

  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof HttpError) {
      return reply.status(err.status).send({ error: err.message, details: err.details });
    }
    if (err instanceof ZodError) {
      const msg = err.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ');
      return reply.status(400).send({ error: msg });
    }
    if (err.code && PG_ERRORS[err.code]) {
      const [status, error] = PG_ERRORS[err.code];
      return reply.status(status).send({ error, details: err.detail ?? err.constraint });
    }
    req.log.error(err);
    return reply.status(err.statusCode ?? 500).send({ error: err.statusCode ? err.message : 'Unexpected server error' });
  });

  await app.register(async (api) => {
    await api.register(publicAuthRoutes);
    await api.register(async (priv) => {
      priv.addHook('preHandler', loadSession);
      for (const routes of [authRoutes, userRoutes, settingRoutes, storeRoutes, itemRoutes,
                            receiptRoutes, stockRoutes, importRoutes, dashboardRoutes, orderRoutes, dispatchRoutes,
                            invoiceRoutes, returnRoutes, reportRoutes]) {
        await priv.register(routes);
      }
    });
  }, { prefix: '/api' });

  return app;
}
