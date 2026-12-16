import { Router } from 'express';
import { z } from 'zod';
import { col } from '../db.js';
import { audit } from '../lib/audit.js';
import { escapeRegex, parse, zDate } from '../lib/validate.js';
import { requireAdmin } from '../middleware/auth.js';
import { getReminderSettings, runScheduler } from '../services/scheduler.js';
import { LICENSE_PROJECTION, monthlyRevenue } from '../services/tenantService.js';

export const miscRouter = Router();
miscRouter.use(requireAdmin());

/** Auditní protokol (jen čtení). */
miscRouter.get('/audit', async (req, res) => {
  const q = parse(
    z.object({ action: z.string().max(60).optional(), tenantId: z.string().max(20).optional(), actor: z.string().max(120).optional(), from: zDate.optional(), to: zDate.optional(), limit: z.coerce.number().int().min(1).max(500).default(200) }),
    req.query,
  );
  const f: Record<string, unknown> = {};
  if (q.action) f.action = new RegExp('^' + escapeRegex(q.action));
  if (q.tenantId) f.tenantId = q.tenantId;
  if (q.actor) f['actor.email'] = new RegExp(escapeRegex(q.actor), 'i');
  if (q.from || q.to) f.at = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) };
  res.json({ items: await col.auditLogs().find(f).sort({ at: -1 }).limit(q.limit).toArray() });
});

miscRouter.get('/login-events', async (req, res) => {
  const q = parse(z.object({ kind: z.enum(['admin', 'user']).optional(), failedOnly: z.enum(['1']).optional() }), req.query);
  const f: Record<string, unknown> = {};
  if (q.kind) f.kind = q.kind;
  if (q.failedOnly) f.success = false;
  res.json({ items: await col.loginEvents().find(f).sort({ at: -1 }).limit(300).toArray() });
});

miscRouter.get('/email-log', async (req, res) => {
  const q = parse(z.object({ status: z.enum(['sent', 'logged', 'failed', 'skipped', 'pending']).optional() }), req.query);
  res.json({ items: await col.emailLog().find(q.status ? { status: q.status } : {}, { projection: { html: 0, text: 0 } }).sort({ at: -1 }).limit(300).toArray() });
});

/** Obsah e-mailu z vývojového transportu (MAIL_TRANSPORT=log). */
miscRouter.get('/email-log/:id', async (req, res) => {
  const { ObjectId } = await import('../lib/docstore.js');
  if (!ObjectId.isValid(req.params.id as string)) return res.status(400).json({ error: { code: 'INVALID_ID' } });
  const e = await col.emailLog().findOne({ _id: new ObjectId(req.params.id as string) });
  if (!e) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Nenalezeno' } });
  res.json(e);
});

/** Přehled všech licencí (bez hashů klíčů). */
miscRouter.get('/licenses', async (req, res) => {
  const q = parse(z.object({ status: z.enum(['issued', 'activated', 'revoked']).optional() }), req.query);
  const items = await col.licenses().find(q.status ? { status: q.status } : {}, { projection: LICENSE_PROJECTION }).sort({ createdAt: -1 }).limit(500).toArray();
  const tenants = await col.tenants().find({ _id: { $in: [...new Set(items.map((l) => l.tenantId))] } }, { projection: { companyName: 1 } }).toArray();
  const names = new Map(tenants.map((t) => [t._id, t.companyName]));
  res.json({ items: items.map((l) => ({ ...l, companyName: names.get(l.tenantId) ?? '' })) });
});

/** Přehled předplatných – seřazeno podle expirace. */
miscRouter.get('/subscriptions', async (_req, res) => {
  const subs = await col.subscriptions().find().sort({ expiresAt: 1 }).limit(1000).toArray();
  const tenants = await col.tenants().find({ _id: { $in: subs.map((s) => s.tenantId) } }, { projection: { companyName: 1, status: 1 } }).toArray();
  const plans = await col.plans().find().toArray();
  const tm = new Map(tenants.map((t) => [t._id, t]));
  const pm = new Map(plans.map((p) => [p.code, p.name]));
  res.json({
    items: subs.map((s) => ({
      tenantId: s.tenantId,
      companyName: tm.get(s.tenantId)?.companyName ?? '',
      status: tm.get(s.tenantId)?.status ?? '',
      planCode: s.planCode,
      planName: pm.get(s.planCode) ?? s.planCode,
      billingPeriod: s.billingPeriod,
      startsAt: s.startsAt,
      expiresAt: s.expiresAt,
      autoRenew: s.autoRenew,
      discountPercent: s.pricing.discountPercent,
      trialEndsAt: s.pricing.trialEndsAt ?? null,
      monthlyRevenue: monthlyRevenue(s),
    })),
  });
});

miscRouter.get('/settings/reminders', async (_req, res) => {
  res.json(await getReminderSettings());
});

miscRouter.put('/settings/reminders', async (req, res) => {
  const b = parse(z.object({ enabled: z.boolean(), offsets: z.array(z.number().int().min(-60).max(120)).min(1).max(10) }), req.body);
  const offsets = [...new Set(b.offsets)].sort((a, c) => c - a);
  await col.settings().updateOne({ _id: 'reminders' }, { $set: { enabled: b.enabled, offsets } }, { upsert: true });
  await audit(req.actor!, 'settings.reminders_updated', { ip: req.ip, detail: { ...b, offsets } });
  res.json({ enabled: b.enabled, offsets });
});

/** Ruční spuštění kontroly expirací a upomínek (idempotentní). */
miscRouter.post('/scheduler/run', async (req, res) => {
  const r = await runScheduler();
  await audit(req.actor!, 'scheduler.run_manual', { ip: req.ip, detail: r });
  res.json(r);
});
