import { Router, type NextFunction, type Request, type Response } from 'express';
import { ObjectId } from '../lib/docstore.js';
import { z } from 'zod';
import { col, getDb } from '../db.js';
import { audit } from '../lib/audit.js';
import { badRequest, HttpError, notFound } from '../lib/errors.js';
import { sendEmail } from '../lib/mailer.js';
import { recordEvent } from '../lib/metrics.js';
import { oidParam } from '../lib/projectAccess.js';
import { parse, zDate } from '../lib/validate.js';
import { requireAdmin } from '../middleware/auth.js';
import { appVersion, deploymentsCol, readChangelog } from '../services/release.js';

/**
 * Servisní odstávky a historie verzí (sekce 3.12).
 * Odstávka se firmám předem ohlásí (banner + volitelně e-mail). V režimu „jen čtení“
 * server během odstávky odmítá změny firemních dat kódem 503 – zaměstnanecká aplikace
 * je uloží do offline fronty a odešle po skončení odstávky.
 */
export interface MaintenanceWindow {
  _id?: ObjectId;
  from: Date;
  to: Date;
  message: string;
  readOnly: boolean;
  notified: boolean;
  createdBy: string;
  createdAt: Date;
  cancelledAt: Date | null;
  startedEventAt?: Date | null;
}
export const maintenanceCol = () => getDb().collection<MaintenanceWindow>('maintenanceWindows');

function publicWindow(w: MaintenanceWindow, now = new Date()) {
  return {
    id: w._id!.toHexString(), from: w.from, to: w.to, message: w.message, readOnly: w.readOnly, notified: w.notified,
    createdBy: w.createdBy, createdAt: w.createdAt, cancelledAt: w.cancelledAt,
    state: w.cancelledAt ? 'cancelled' : w.to < now ? 'finished' : w.from <= now ? 'active' : 'planned',
  };
}

/** Aktivní nebo do 7 dnů plánované odstávky (pro bannery). */
export async function upcomingMaintenance(now = new Date()) {
  return maintenanceCol().find({ cancelledAt: null, to: { $gte: now }, from: { $lte: new Date(now.getTime() + 7 * 86_400_000) } }).sort({ from: 1 }).toArray();
}

let cache: { at: number; active: MaintenanceWindow | null } = { at: 0, active: null };
export function resetMaintenanceCache() { cache = { at: 0, active: null }; }

/** Middleware pro firemní API: během odstávky „jen čtení“ odmítá změny. */
export async function maintenanceGuard(req: Request, _res: Response, next: NextFunction) {
  // Kontaktovat podporu jde i během odstávky.
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.path.startsWith('/support')) return next();
  const now = Date.now();
  if (now - cache.at > 15_000) {
    const d = new Date(now);
    cache = { at: now, active: await maintenanceCol().findOne({ cancelledAt: null, readOnly: true, from: { $lte: d }, to: { $gt: d } }) };
  }
  const w = cache.active;
  if (w && w.to.getTime() > now && w.from.getTime() <= now) {
    throw new HttpError(503, 'MAINTENANCE', `Probíhá servisní odstávka do ${w.to.toLocaleString('cs-CZ', { timeZone: 'Europe/Prague' })}. Změny teď nelze uložit, zkuste to prosím po jejím skončení.`);
  }
  next();
}

export const publicMaintenanceRouter = Router();
publicMaintenanceRouter.get('/', async (_req, res) => {
  const list = await upcomingMaintenance();
  res.json({ items: list.map((w) => ({ id: w._id!.toHexString(), from: w.from, to: w.to, message: w.message, readOnly: w.readOnly, active: w.from <= new Date() })) });
});

// ---------------------------------------------------------------- SUPERADMIN

export const servicingRouter = Router();
servicingRouter.use(requireAdmin());

servicingRouter.get('/maintenance', async (_req, res) => {
  const list = await maintenanceCol().find({}).sort({ from: -1 }).limit(100).toArray();
  res.json({ items: list.map((w) => publicWindow(w)) });
});

servicingRouter.post('/maintenance', requireAdmin({ role: 'superadmin' }), async (req, res) => {
  const b = parse(z.object({ from: zDate, to: zDate, message: z.string().trim().min(5).max(500), readOnly: z.boolean().default(true), notify: z.boolean().default(true) }), req.body);
  if (b.to <= b.from) throw badRequest('RANGE', 'Konec odstávky musí být po začátku');
  if (b.to.getTime() - b.from.getTime() > 48 * 3_600_000) throw badRequest('RANGE', 'Odstávka může trvat nejvýše 48 hodin');
  if (b.to < new Date()) throw badRequest('RANGE', 'Odstávka už skončila');
  const w: MaintenanceWindow = { from: b.from, to: b.to, message: b.message, readOnly: b.readOnly, notified: false, createdBy: req.admin!.email, createdAt: new Date(), cancelledAt: null };
  const r = await maintenanceCol().insertOne(w);
  let sent = 0;
  if (b.notify) {
    const fmt = (d: Date) => d.toLocaleString('cs-CZ', { timeZone: 'Europe/Prague', day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const tenants = await col.tenants().find({ status: 'active' }).project<{ _id: string; email: string; companyName: string }>({ email: 1, companyName: 1 }).toArray();
    for (const t of tenants) {
      const text = `Dobrý den,\n\nplánujeme servisní odstávku platformy od ${fmt(b.from)} do ${fmt(b.to)}.\n${b.message}\n${b.readOnly ? '\nBěhem odstávky bude systém jen pro čtení. Záznamy ze zaměstnanecké aplikace se uloží v telefonu a odešlou se automaticky po jejím skončení.\n' : ''}\nDěkujeme za pochopení.`;
      const r2 = await sendEmail({ to: t.email, subject: `Plánovaná servisní odstávka ${fmt(b.from)}`, text, html: text.replace(/</g, '&lt;').replace(/\n/g, '<br>'), category: 'service', tenantId: t._id, idempotencyKey: `maintenance:${r.insertedId.toHexString()}:${t._id}` }).catch(() => null);
      if (r2) sent++;
    }
    await maintenanceCol().updateOne({ _id: r.insertedId }, { $set: { notified: true } });
  }
  resetMaintenanceCache();
  await recordEvent({ type: 'maintenance', message: `Naplánována odstávka ${b.from.toISOString()} – ${b.to.toISOString()}${b.readOnly ? ' (jen čtení)' : ''}` });
  await audit(req.actor!, 'maintenance.created', { target: r.insertedId.toHexString(), ip: req.ip, detail: { from: b.from, to: b.to, readOnly: b.readOnly, notified: sent } });
  res.status(201).json({ ...publicWindow({ ...w, _id: r.insertedId, notified: b.notify }), notifiedTenants: sent });
});

servicingRouter.post('/maintenance/:id/cancel', requireAdmin({ role: 'superadmin' }), async (req, res) => {
  const w = await maintenanceCol().findOneAndUpdate({ _id: oidParam(req.params.id), cancelledAt: null }, { $set: { cancelledAt: new Date() } }, { returnDocument: 'after' });
  if (!w) throw notFound('Odstávka nenalezena');
  resetMaintenanceCache();
  await recordEvent({ type: 'maintenance', message: `Odstávka ${w.from.toISOString()} zrušena / ukončena` });
  await audit(req.actor!, 'maintenance.cancelled', { target: w._id!.toHexString(), ip: req.ip });
  res.json(publicWindow(w));
});

servicingRouter.get('/releases', async (_req, res) => {
  const deployments = await deploymentsCol().find({}).sort({ startedAt: -1 }).limit(50).toArray();
  res.json({
    current: { version: appVersion(), gitSha: process.env.GIT_SHA ?? null, node: process.version },
    deployments: deployments.map((d) => ({ version: d.version, gitSha: d.gitSha, node: d.node, startedAt: d.startedAt, host: d.host })),
    changelog: readChangelog(),
  });
});

// ---------------------------------------------------------------- retence ukončených pronájmů

servicingRouter.get('/retention', async (_req, res) => {
  const list = await col.tenants().find({ status: 'terminated' }).sort({ retentionUntil: 1 }).limit(500).toArray();
  const now = Date.now();
  res.json({
    retentionDays: (await import('../config.js')).config.retentionDays,
    items: list.map((t) => ({ tenantId: t._id, companyName: t.companyName, terminatedAt: t.terminatedAt ?? null, retentionUntil: t.retentionUntil ?? null, purgedAt: t.purgedAt ?? null, daysLeft: t.retentionUntil && !t.purgedAt ? Math.ceil((t.retentionUntil.getTime() - now) / 86_400_000) : null })),
  });
});

servicingRouter.post('/retention/run', requireAdmin({ role: 'superadmin' }), async (req, res) => {
  const { purgeExpiredTenants } = await import('../services/retention.js');
  const purged = await purgeExpiredTenants();
  await audit(req.actor!, 'retention.run_manual', { ip: req.ip, detail: { purged } });
  res.json({ purged });
});
