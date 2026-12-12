import { buildApp } from './app.js';
import { pool, tx } from './db.js';
import { overReservedSkus, reconcileReservations } from './orders.js';

const app = await buildApp();
await app.listen({ port: Number(process.env.PORT ?? 3001), host: '127.0.0.1' });

/** Batches expire at midnight IST; cut orders that are now over-reserved (R31). */
async function nightlyReconcile() {
  try {
    const skus = await overReservedSkus(pool);
    if (skus.length) {
      const cuts = await tx((c) => reconcileReservations(c, skus, null));
      app.log.info({ cuts: cuts.length }, 'nightly reconcile');
    }
  } catch (e) {
    app.log.error(e, 'nightly reconcile failed');
  }
}

function scheduleNightly() {
  const nowIst = new Date(Date.now() + 5.5 * 3600_000);
  const next = new Date(nowIst);
  next.setUTCHours(0, 5, 0, 0);                       // 00:05 IST
  if (next <= nowIst) next.setUTCDate(next.getUTCDate() + 1);
  setTimeout(async () => { await nightlyReconcile(); scheduleNightly(); }, next.getTime() - nowIst.getTime());
}

await nightlyReconcile();   // catch up after a restart
scheduleNightly();
