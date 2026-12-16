import { Router } from 'express';
import { z } from 'zod';
import { col, getDb } from '../db.js';
import { parse } from '../lib/validate.js';
import { requireAdmin } from '../middleware/auth.js';
import { addDays, monthlyRevenue } from '../services/tenantService.js';
import type { DashboardLayout } from '../types.js';

export const WIDGET_IDS = [
  'tenant_status',
  'revenue',
  'expiring',
  'unpaid',
  'registrations',
  'employees',
  'activity',
  'platform',
] as const;

export const DEFAULT_DASHBOARD: DashboardLayout = {
  periodDays: 30,
  widgets: [
    { id: 'tenant_status', size: 'L' },
    { id: 'revenue', size: 'M' },
    { id: 'expiring', size: 'M' },
    { id: 'unpaid', size: 'M' },
    { id: 'registrations', size: 'M' },
    { id: 'employees', size: 'S' },
    { id: 'activity', size: 'L' },
    { id: 'platform', size: 'S' },
  ],
};

export const dashboardRouter = Router();
dashboardRouter.use(requireAdmin());

const startedAt = new Date();

dashboardRouter.get('/', async (req, res) => {
  const { periodDays } = parse(z.object({ periodDays: z.coerce.number().int().min(1).max(365).default(30) }), req.query);
  const now = new Date();
  const since = addDays(now, -periodDays);
  const [statusAgg, subs, employees, unpaid, newTenants, activity, expiring] = await Promise.all([
    col.tenants().aggregate<{ _id: string; n: number }>([{ $group: { _id: '$status', n: { $sum: 1 } } }]).toArray(),
    col.subscriptions().find().toArray(),
    col.users().countDocuments({ active: true }),
    col.payments().aggregate<{ n: number; sum: number }>([{ $match: { status: 'unpaid' } }, { $group: { _id: null, n: { $sum: 1 }, sum: { $sum: '$amount' } } }]).toArray(),
    col.tenants().find({ createdAt: { $gte: since } }, { projection: { companyName: 1, createdAt: 1, status: 1 } }).sort({ createdAt: -1 }).toArray(),
    col.auditLogs().find({ action: { $ne: 'tenant.viewed' } }).sort({ at: -1 }).limit(15).toArray(),
    col.subscriptions().find({ expiresAt: { $gte: now, $lte: addDays(now, 14) } }).sort({ expiresAt: 1 }).toArray(),
  ]);
  const statuses = Object.fromEntries(statusAgg.map((s) => [s._id, s.n]));
  const activeIds = new Set((await col.tenants().find({ status: 'active' }, { projection: { _id: 1 } }).toArray()).map((t) => t._id));
  const mrr = subs.filter((s) => activeIds.has(s.tenantId)).reduce((sum, s) => sum + monthlyRevenue(s, now), 0);
  const paidInPeriod = await col.payments().aggregate<{ sum: number }>([{ $match: { status: 'paid', paidAt: { $gte: since } } }, { $group: { _id: null, sum: { $sum: '$amount' } } }]).toArray();
  const paidYear = await col.payments().aggregate<{ sum: number }>([{ $match: { status: 'paid', paidAt: { $gte: addDays(now, -365) } } }, { $group: { _id: null, sum: { $sum: '$amount' } } }]).toArray();
  const expTenants = await col.tenants().find({ _id: { $in: expiring.map((s) => s.tenantId) }, status: { $in: ['active', 'pending_activation'] } }).toArray();
  const expMap = new Map(expTenants.map((t) => [t._id, t]));

  let dbOk = true;
  let dbLatencyMs = 0;
  try {
    const t0 = Date.now();
    await getDb().command({ ping: 1 });
    dbLatencyMs = Date.now() - t0;
  } catch {
    dbOk = false;
  }
  const failedEmails = await col.emailLog().countDocuments({ status: 'failed', at: { $gte: since } });
  const failedLogins = await col.loginEvents().countDocuments({ success: false, at: { $gte: addDays(now, -1) } });

  res.json({
    periodDays,
    tenants: {
      total: statusAgg.reduce((a, s) => a + s.n, 0),
      active: statuses.active ?? 0,
      suspended: statuses.suspended ?? 0,
      expired: statuses.expired ?? 0,
      pendingActivation: statuses.pending_activation ?? 0,
      terminated: statuses.terminated ?? 0,
      expiringSoon: expTenants.length,
    },
    revenue: { mrr: Math.round(mrr), arr: Math.round(mrr * 12), paidInPeriod: paidInPeriod[0]?.sum ?? 0, paidLast12Months: paidYear[0]?.sum ?? 0 },
    unpaid: { count: unpaid[0]?.n ?? 0, amount: unpaid[0]?.sum ?? 0 },
    employees,
    registrations: newTenants.map((t) => ({ tenantId: t._id, companyName: t.companyName, createdAt: t.createdAt, status: t.status })),
    expiring: expiring
      .filter((s) => expMap.has(s.tenantId))
      .map((s) => ({ tenantId: s.tenantId, companyName: expMap.get(s.tenantId)!.companyName, expiresAt: s.expiresAt, planCode: s.planCode })),
    activity: activity.map((a) => ({ at: a.at, action: a.action, actor: a.actor.email ?? a.actor.kind, tenantId: a.tenantId })),
    platform: {
      api: 'ok',
      database: dbOk ? 'ok' : 'error',
      dbLatencyMs,
      uptimeSeconds: Math.round((now.getTime() - startedAt.getTime()) / 1000),
      memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
      failedEmails,
      failedLoginsLast24h: failedLogins,
      version: process.env.APP_VERSION ?? '0.1.0',
    },
  });
});

/** Globální vyhledávání (horní lišta). */
dashboardRouter.get('/search', async (req, res) => {
  const { q } = parse(z.object({ q: z.string().trim().min(2).max(100) }), req.query);
  const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  const [tenants, licenses] = await Promise.all([
    col.tenants().find({ $or: [{ companyName: rx }, { ico: rx }, { email: rx }, { contactName: rx }, { _id: rx }] }, { projection: { companyName: 1, ico: 1, status: 1 } }).limit(10).toArray(),
    col.licenses().find({ _id: rx }, { projection: { keyHash: 0 } }).limit(5).toArray(),
  ]);
  res.json({
    tenants: tenants.map((t) => ({ tenantId: t._id, companyName: t.companyName, ico: t.ico, status: t.status })),
    licenses: licenses.map((l) => ({ licenseId: l._id, tenantId: l.tenantId, status: l.status })),
  });
});
