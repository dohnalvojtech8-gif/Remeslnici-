import os from 'node:os';
import { Router } from 'express';
import { z } from 'zod';
import { col, getDb } from '../db.js';
import { audit } from '../lib/audit.js';
import { badRequest } from '../lib/errors.js';
import { sendEmail } from '../lib/mailer.js';
import { metricsSummary, recordEvent, startedAt, systemEvents } from '../lib/metrics.js';
import { MODULE_LABEL } from '../lib/moduleLabels.js';
import { oidParam } from '../lib/projectAccess.js';
import { parse } from '../lib/validate.js';
import { requireAdmin } from '../middleware/auth.js';
import { evaluateFlag, flagsCol, type FeatureFlag } from '../services/featureFlags.js';
import { appVersion } from '../services/release.js';
import { MODULES, type ModuleKey } from '../types.js';

/**
 * Etapa 6 – SUPERADMIN: funkční přepínače a technický monitoring.
 */
export const platformRouter = Router();
platformRouter.use(requireAdmin());

// ---------------------------------------------------------------- funkční přepínače

platformRouter.get('/flags', async (_req, res) => {
  const [flags, tenants, subs, plans] = await Promise.all([
    flagsCol().find().toArray(),
    col.tenants().find({ status: { $in: ['active', 'pending_activation', 'suspended', 'expired'] } }).project<{ _id: string; companyName: string; modules: ModuleKey[] }>({ companyName: 1, modules: 1 }).toArray(),
    col.subscriptions().find({}).project<{ tenantId: string; planCode: string }>({ tenantId: 1, planCode: 1 }).toArray(),
    col.plans().find({}).project<{ code: string; name: string }>({ code: 1, name: 1 }).toArray(),
  ]);
  const byId = new Map(flags.map((f) => [f._id, f]));
  const planOf = new Map(subs.map((s) => [s.tenantId, s.planCode]));
  res.json({
    items: MODULES.map((m) => {
      const f = byId.get(m);
      const configured = tenants.filter((t) => t.modules.includes(m)).length;
      const effective = tenants.filter((t) => (f ? evaluateFlag(f, t, planOf.get(t._id) ?? null) : t.modules.includes(m))).length;
      return {
        module: m, label: MODULE_LABEL[m] ?? m,
        state: f?.state ?? 'on', rolloutPercent: f?.rolloutPercent ?? 100, plans: f?.plans ?? [], overrides: f?.overrides ?? {},
        configured, effective, updatedAt: f?.updatedAt ?? null, updatedBy: f?.updatedBy ?? null,
      };
    }),
    tenants: tenants.map((t) => ({ id: t._id, name: t.companyName })),
    plans,
  });
});

const zFlag = z.object({
  state: z.enum(['on', 'off', 'rollout']),
  rolloutPercent: z.number().int().min(0).max(100).default(100),
  plans: z.array(z.string().max(40)).max(50).default([]),
  overrides: z.record(z.string().regex(/^T-[A-Z0-9]{4,20}$/), z.boolean()).default({}),
});

platformRouter.put('/flags/:module', async (req, res) => {
  const m = req.params.module as ModuleKey;
  if (!MODULES.includes(m)) throw badRequest('MODULE', 'Neznámý modul');
  const b = parse(zFlag, req.body);
  const before = await flagsCol().findOne({ _id: m });
  const doc: Omit<FeatureFlag, '_id'> = { ...b, updatedAt: new Date(), updatedBy: req.admin!.email };
  await flagsCol().updateOne({ _id: m }, { $set: doc }, { upsert: true });
  await audit(req.actor!, 'flag.updated', { target: m, ip: req.ip, detail: { before: before ? { state: before.state, rolloutPercent: before.rolloutPercent, plans: before.plans, overrides: before.overrides } : null, after: b } });
  res.json({ ok: true });
});

// ---------------------------------------------------------------- technický monitoring

export interface Thresholds { errorRatePct: number; avgMs: number; emailFailures24h: number; failedLogins1h: number; alertEmail: string | null }
export const DEFAULT_THRESHOLDS: Thresholds = { errorRatePct: 5, avgMs: 1500, emailFailures24h: 10, failedLogins1h: 50, alertEmail: null };

const settings = () => getDb().collection<{ _id: string; value: Thresholds }>('settings');
export async function getThresholds(): Promise<Thresholds> {
  const s = await settings().findOne({ _id: 'monitoring' });
  return { ...DEFAULT_THRESHOLDS, ...(s?.value ?? {}) };
}

async function dbStatus() {
  const t0 = Date.now();
  try {
    await getDb().command({ ping: 1 });
    const ms = Date.now() - t0;
    const st = await getDb().stats();
    return { ok: true, pingMs: ms, dataSizeMb: Math.round((st.dataSize / 1048576) * 10) / 10, storageSizeMb: Math.round((st.storageSize / 1048576) * 10) / 10, collections: st.collections };
  } catch (e) {
    return { ok: false, pingMs: Date.now() - t0, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Souhrn stavu platformy pro SUPERADMIN. */
export async function monitoringSnapshot() {
  const since24 = new Date(Date.now() - 86_400_000);
  const since1h = new Date(Date.now() - 3_600_000);
  const [db, th, emailFailed, emailTotal, failedLogins24, failedLogins1h, storage, events, offlineSync, outages] = await Promise.all([
    dbStatus(),
    getThresholds(),
    col.emailLog().countDocuments({ status: 'failed', at: { $gte: since24 } } as never),
    col.emailLog().countDocuments({ at: { $gte: since24 } } as never),
    col.loginEvents().countDocuments({ success: false, at: { $gte: since24 } }),
    col.loginEvents().countDocuments({ success: false, at: { $gte: since1h } }),
    getDb().collection('files').aggregate<{ _id: null; bytes: number; n: number }>([{ $match: { deletedAt: null } }, { $group: { _id: null, bytes: { $sum: '$size' }, n: { $sum: 1 } } }]).toArray(),
    systemEvents().find({}).sort({ at: -1 }).limit(50).toArray(),
    Promise.all(['attendance', 'workLogs', 'materialMovements', 'expenses'].map((c) => getDb().collection(c).countDocuments({ clientId: { $type: 'string' }, createdAt: { $gte: since24 } }))),
    systemEvents().find({ type: { $in: ['outage', 'recovered'] } }).sort({ at: -1 }).limit(20).toArray(),
  ]);
  const m60 = metricsSummary(60);
  const m5 = metricsSummary(5);
  const tenantIds = m60.tenants5xx.map((t) => t.tenantId);
  const names = tenantIds.length ? await col.tenants().find({ _id: { $in: tenantIds } }).project<{ _id: string; companyName: string }>({ companyName: 1 }).toArray() : [];
  const nm = new Map(names.map((t) => [t._id, t.companyName]));
  const mem = process.memoryUsage();
  const checks = [
    { id: 'api', label: 'Dostupnost API', ok: true, value: 'odpovídá' },
    { id: 'db', label: 'Databáze', ok: db.ok, value: db.ok ? `ping ${db.pingMs} ms` : 'nedostupná' },
    { id: 'errors', label: 'Chybovost (5 min)', ok: m5.errorRate <= th.errorRatePct, value: `${m5.errorRate} %` },
    { id: 'latency', label: 'Průměrná odezva (5 min)', ok: m5.avgMs <= th.avgMs, value: `${m5.avgMs} ms` },
    { id: 'email', label: 'Selhání e-mailů (24 h)', ok: emailFailed <= th.emailFailures24h, value: `${emailFailed} z ${emailTotal}` },
    { id: 'logins', label: 'Neúspěšná přihlášení (1 h)', ok: failedLogins1h <= th.failedLogins1h, value: String(failedLogins1h) },
  ];
  return {
    status: checks.every((c) => c.ok) ? 'ok' : db.ok ? 'degraded' : 'down',
    checks,
    server: { uptimeS: Math.round(process.uptime()), startedAt, node: process.version, version: appVersion(), memoryMb: Math.round(mem.rss / 1048576), heapMb: Math.round(mem.heapUsed / 1048576), load: os.loadavg().map((x) => Math.round(x * 100) / 100), cpus: os.cpus().length, totalMemMb: Math.round(os.totalmem() / 1048576), freeMemMb: Math.round(os.freemem() / 1048576) },
    db,
    requests: { ...m60, tenants5xx: m60.tenants5xx.map((t) => ({ ...t, name: nm.get(t.tenantId) ?? t.tenantId })) },
    email: { failed24h: emailFailed, total24h: emailTotal },
    logins: { failed24h: failedLogins24, failed1h: failedLogins1h },
    storage: { files: storage[0]?.n ?? 0, mb: Math.round(((storage[0]?.bytes ?? 0) / 1048576) * 10) / 10 },
    sync: { offlineRecords24h: offlineSync.reduce((s, n) => s + n, 0) },
    events: events.map((e) => ({ type: e.type, message: e.message, tenantId: e.tenantId ?? null, path: e.path ?? null, at: e.at })),
    outages: outages.map((e) => ({ type: e.type, message: e.message, at: e.at })),
    thresholds: th,
  };
}

platformRouter.get('/monitoring', async (_req, res) => {
  res.json(await monitoringSnapshot());
});

platformRouter.put('/monitoring/thresholds', async (req, res) => {
  const b = parse(z.object({
    errorRatePct: z.number().min(0).max(100), avgMs: z.number().int().min(50).max(60_000), emailFailures24h: z.number().int().min(0).max(100_000), failedLogins1h: z.number().int().min(0).max(100_000),
    alertEmail: z.email().nullable().optional().or(z.literal('').transform(() => null)),
  }), req.body);
  await settings().updateOne({ _id: 'monitoring' }, { $set: { value: { ...b, alertEmail: b.alertEmail ?? null } } }, { upsert: true });
  await audit(req.actor!, 'monitoring.thresholds', { ip: req.ip, detail: b });
  res.json({ thresholds: await getThresholds() });
});

/**
 * Pravidelná kontrola (scheduler): výpadek databáze, překročené limity → systémová událost
 * a e-mail správcům. Idempotence: jedna výstraha daného typu za hodinu.
 */
export async function runHealthCheck(now = new Date()) {
  const hour = now.toISOString().slice(0, 13);
  const snap = await monitoringSnapshot().catch(() => null);
  const failing = snap ? snap.checks.filter((c) => !c.ok) : [{ id: 'db', label: 'Databáze', value: 'nedostupná', ok: false }];
  const prev = await systemEvents().find({ type: { $in: ['outage', 'recovered'] } }).sort({ at: -1 }).limit(1).next().catch(() => null);
  const dbDown = failing.some((c) => c.id === 'db');
  if (dbDown && prev?.type !== 'outage') await recordEvent({ type: 'outage', message: 'Databáze je nedostupná' });
  if (!dbDown && prev?.type === 'outage') await recordEvent({ type: 'recovered', message: 'Databáze je opět dostupná' });
  let alerts = 0;
  for (const c of failing) {
    const key = `alert:${c.id}:${hour}`;
    const exists = await systemEvents().findOne({ key }).catch(() => null);
    if (exists) continue;
    await recordEvent({ type: 'alert', message: `${c.label}: ${c.value}`, key });
    alerts++;
    const th = snap?.thresholds ?? DEFAULT_THRESHOLDS;
    const admins = th.alertEmail ? [th.alertEmail] : (await col.admins().find({ active: true }).project<{ email: string }>({ email: 1 }).toArray()).map((a) => a.email);
    for (const to of admins) {
      await sendEmail({ to, subject: `Výstraha monitoringu: ${c.label}`, html: `<p>${c.label}: <strong>${c.value}</strong></p><p>Čas: ${now.toLocaleString('cs-CZ')}</p>`, text: `${c.label}: ${c.value}`, category: 'security', idempotencyKey: `${key}:${to}` }).catch(() => null);
    }
  }
  return { failing: failing.map((c) => c.id), alerts };
}

// ---------------------------------------------------------------- zálohy (QA 13)

platformRouter.get('/backups', async (_req, res) => {
  const { backupsCol } = await import('../services/backup.js');
  const items = await backupsCol().find({}).sort({ createdAt: -1 }).limit(60).toArray();
  res.json({ items: items.map((b) => ({ id: b._id!.toHexString(), createdAt: b.createdAt, createdBy: b.createdBy, sizeBytes: b.sizeBytes, sha256: b.sha256, records: Object.values(b.counts).reduce((s, n) => s + n, 0), collections: Object.keys(b.counts).length, verifiedAt: b.verifiedAt ?? null, verifyResult: b.verifyResult ?? null })) });
});

platformRouter.post('/backups', requireAdmin({ role: 'superadmin' }), async (req, res) => {
  const { createBackup } = await import('../services/backup.js');
  const rec = await createBackup(req.admin!.email);
  await audit(req.actor!, 'backup.created', { target: rec._id.toHexString(), ip: req.ip });
  res.status(201).json({ id: rec._id.toHexString() });
});

platformRouter.post('/backups/:id/verify', async (req, res) => {
  const { verifyBackup } = await import('../services/backup.js');
  const result = await verifyBackup(oidParam(req.params.id)).catch((e: Error) => { throw badRequest('BACKUP', e.message); });
  await audit(req.actor!, 'backup.verified', { target: String(req.params.id), ip: req.ip, detail: result });
  res.json(result);
});

platformRouter.post('/backups/:id/restore-tenant', requireAdmin({ role: 'superadmin' }), async (req, res) => {
  const b = parse(z.object({ tenantId: z.string().min(1), confirm: z.string().min(1) }), req.body);
  if (b.confirm !== b.tenantId) throw badRequest('CONFIRM', 'Pro potvrzení opište ID firmy');
  const { restoreTenant } = await import('../services/backup.js');
  const restored = await restoreTenant(oidParam(req.params.id), b.tenantId).catch((e: Error) => { throw badRequest('BACKUP', e.message); });
  await audit(req.actor!, 'backup.restored_tenant', { target: b.tenantId, ip: req.ip, detail: { backup: req.params.id, restored } });
  res.json({ restored });
});
