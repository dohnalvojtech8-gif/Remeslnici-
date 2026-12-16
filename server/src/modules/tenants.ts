import { Router } from 'express';
import { z } from 'zod';
import { col } from '../db.js';
import { audit } from '../lib/audit.js';
import { badRequest } from '../lib/errors.js';
import { verifyHistory } from '../lib/history.js';
import { escapeRegex, isValidIco, parse, zColor, zDate, zEmail, zMoney, zIcoInput, zPhone, zZip } from '../lib/validate.js';
import { oid, requireAdmin } from '../middleware/auth.js';
import * as svc from '../services/tenantService.js';
import { MODULES, type Tenant, type TenantStatus } from '../types.js';
import { zLimits } from './plans.js';

export const tenantsRouter = Router();
tenantsRouter.use(requireAdmin());

const zAddress = z.object({
  street: z.string().trim().min(1).max(200),
  city: z.string().trim().min(1).max(100),
  zip: zZip,
  country: z.string().trim().min(2).max(60).default('Česká republika'),
});

const zCompany = z.object({
  companyName: z.string().trim().min(2).max(200),
  ico: zIcoInput.refine(isValidIco, 'Neplatné IČO'),
  // DIČ: mezery a malá písmena nevadí, bez „CZ“ se doplní.
  dic: z
    .string()
    .transform((s) => s.replace(/\s/g, '').toUpperCase())
    .transform((s) => (/^\d{8,10}$/.test(s) ? `CZ${s}` : s))
    .pipe(z.string().regex(/^(CZ\d{8,10})?$/, 'DIČ ve tvaru CZ12345678'))
    .optional(),
  address: zAddress,
  contactName: z.string().trim().min(2).max(120),
  email: zEmail,
  phone: zPhone,
});

const zPricingInput = z.object({
  monthlyPrice: zMoney.optional(),
  yearlyPrice: zMoney.optional(),
  discountPercent: z.number().min(0).max(100).optional(),
  oneTimeFee: zMoney.optional(),
  priceValidFrom: zDate.nullable().optional(),
  priceValidTo: zDate.nullable().optional(),
  trialEndsAt: zDate.nullable().optional(),
  licensedEmployees: z.number().int().min(1).max(100000).optional(),
  limits: zLimits.optional(),
});

const zCreate = zCompany.extend({
  planCode: z.string().min(1),
  billingPeriod: z.enum(['monthly', 'yearly']),
  durationMonths: z.number().int().min(1).max(120),
  startsAt: zDate.optional(),
  autoRenew: z.boolean().default(false),
  trialDays: z.number().int().min(0).max(365).optional(),
  pricing: zPricingInput.optional(),
  branding: z
    .object({ displayName: z.string().trim().max(120).optional(), logoUrl: z.url().optional().or(z.literal('')), primaryColor: zColor.optional(), accentColor: zColor.optional() })
    .optional(),
  modules: z.array(z.enum(MODULES)).optional(),
  defaultRole: z.enum(['admin', 'site_manager', 'lead', 'employee']).optional(),
  marketingConsent: z.boolean().optional(),
  sendEmail: z.boolean().default(true),
});

const STATUSES: TenantStatus[] = ['pending_activation', 'active', 'suspended', 'expired', 'terminated'];

/** Seznam pronájmů s filtrováním. */
tenantsRouter.get('/', async (req, res) => {
  const q = parse(
    z.object({
      status: z.enum(STATUSES as [TenantStatus, ...TenantStatus[]]).optional(),
      plan: z.string().optional(),
      search: z.string().trim().max(100).optional(),
      expiringDays: z.coerce.number().int().min(0).max(365).optional(),
      unpaid: z.enum(['1']).optional(),
    }),
    req.query,
  );
  const filter: Record<string, unknown> = {};
  if (q.status) filter.status = q.status;
  if (q.search) {
    const rx = new RegExp(escapeRegex(q.search), 'i');
    filter.$or = [{ companyName: rx }, { ico: rx }, { email: rx }, { contactName: rx }, { _id: rx }];
  }
  const subFilter: Record<string, unknown> = {};
  if (q.plan) subFilter.planCode = q.plan;
  if (q.expiringDays !== undefined) subFilter.expiresAt = { $gte: new Date(), $lte: svc.addDays(new Date(), q.expiringDays) };
  if (Object.keys(subFilter).length) {
    const ids = await col.subscriptions().distinct('tenantId', subFilter);
    filter._id = { $in: ids };
  }
  if (q.unpaid) {
    const ids = await col.payments().distinct('tenantId', { status: 'unpaid' });
    filter._id = filter._id ? { $in: (filter._id as { $in: string[] }).$in.filter((i) => ids.includes(i)) } : { $in: ids };
  }
  const tenants = await col.tenants().find(filter).sort({ createdAt: -1 }).limit(500).toArray();
  res.json({ items: await enrichList(tenants) });
});

export async function enrichList(tenants: Tenant[]) {
  const ids = tenants.map((t) => t._id);
  const [subs, plans, users, unpaid, lastLogins] = await Promise.all([
    col.subscriptions().find({ tenantId: { $in: ids } }).toArray(),
    col.plans().find().toArray(),
    col.users().aggregate<{ _id: string; n: number }>([{ $match: { tenantId: { $in: ids }, active: true } }, { $group: { _id: '$tenantId', n: { $sum: 1 } } }]).toArray(),
    col.payments().aggregate<{ _id: string; n: number; sum: number }>([{ $match: { tenantId: { $in: ids }, status: 'unpaid' } }, { $group: { _id: '$tenantId', n: { $sum: 1 }, sum: { $sum: '$amount' } } }]).toArray(),
    col.loginEvents().aggregate<{ _id: string; at: Date }>([{ $match: { tenantId: { $in: ids }, success: true } }, { $group: { _id: '$tenantId', at: { $max: '$at' } } }]).toArray(),
  ]);
  const subBy = new Map(subs.map((s) => [s.tenantId, s]));
  const planBy = new Map(plans.map((p) => [p.code, p]));
  const usersBy = new Map(users.map((u) => [u._id, u.n]));
  const unpaidBy = new Map(unpaid.map((u) => [u._id, u]));
  const loginBy = new Map(lastLogins.map((l) => [l._id, l.at]));
  return tenants.map((t) => {
    const s = subBy.get(t._id);
    return {
      tenantId: t._id,
      companyName: t.companyName,
      ico: t.ico,
      email: t.email,
      contactName: t.contactName,
      status: t.status,
      createdAt: t.createdAt,
      planCode: s?.planCode ?? null,
      planName: s ? (planBy.get(s.planCode)?.name ?? s.planCode) : null,
      billingPeriod: s?.billingPeriod ?? null,
      expiresAt: s?.expiresAt ?? null,
      monthlyRevenue: s ? svc.monthlyRevenue(s) : 0,
      employees: usersBy.get(t._id) ?? 0,
      unpaidCount: unpaidBy.get(t._id)?.n ?? 0,
      unpaidAmount: unpaidBy.get(t._id)?.sum ?? 0,
      lastLoginAt: loginBy.get(t._id) ?? null,
    };
  });
}

tenantsRouter.post('/', async (req, res) => {
  const body = parse(zCreate, req.body);
  const result = await svc.createTenant(
    { ...body, branding: { ...body.branding, logoUrl: body.branding?.logoUrl || undefined } },
    req.actor!,
  );
  res.status(201).json({
    tenantId: result.tenant._id,
    license: result.license, // klíč je vrácen jen jednou
    emails: result.emails,
  });
});

/** Detail pronájmu – přístup administrátora k zákaznickým datům se audituje. */
tenantsRouter.get('/:id', async (req, res) => {
  const tenant = await svc.getTenantOr404(req.params.id as string);
  const [sub, plan, employees, owner, projects, lastLogin, unpaid] = await Promise.all([
    col.subscriptions().findOne({ tenantId: tenant._id }),
    col.subscriptions().findOne({ tenantId: tenant._id }).then((s) => (s ? col.plans().findOne({ _id: s.planId }) : null)),
    col.users().countDocuments({ tenantId: tenant._id, active: true }),
    col.users().findOne({ tenantId: tenant._id, role: 'owner' }, { projection: { passwordHash: 0 } }),
    col.projects().countDocuments({ tenantId: tenant._id, status: { $in: ['planned', 'active'] } }),
    col.loginEvents().find({ tenantId: tenant._id, success: true }).sort({ at: -1 }).limit(1).next(),
    col.payments().countDocuments({ tenantId: tenant._id, status: 'unpaid' }),
  ]);
  const license = await col.licenses().find({ tenantId: tenant._id }, { projection: svc.LICENSE_PROJECTION }).sort({ createdAt: -1 }).limit(1).next();
  await audit(req.actor!, 'tenant.viewed', { tenantId: tenant._id, ip: req.ip });
  res.json({
    tenant,
    subscription: sub ? { ...sub, monthlyRevenue: svc.monthlyRevenue(sub) } : null,
    plan,
    stats: { employees, activeProjects: projects, storageMb: 0, unpaidPayments: unpaid, lastLoginAt: lastLogin?.at ?? null },
    owner: owner ? { email: owner.email, name: `${owner.firstName} ${owner.lastName}`, createdAt: owner.createdAt } : null,
    activation: { status: tenant.activatedAt ? 'activated' : 'pending', activatedAt: tenant.activatedAt ?? null, license },
  });
});

tenantsRouter.patch('/:id', async (req, res) => {
  const id = req.params.id as string;
  const before = await svc.getTenantOr404(id);
  const body = parse(zCompany.partial(), req.body);
  await col.tenants().updateOne({ _id: id }, { $set: { ...body, updatedAt: new Date() } });
  const changed = Object.fromEntries(Object.entries(body).map(([k, v]) => [k, { from: before[k as keyof Tenant], to: v }]));
  await audit(req.actor!, 'tenant.updated', { tenantId: id, ip: req.ip, detail: changed });
  res.json({ tenant: await svc.getTenantOr404(id) });
});

/** Konfigurace: vzhled, moduly (omezené tarifem), výchozí role, intervaly upomínek. */
tenantsRouter.put('/:id/config', async (req, res) => {
  const id = req.params.id as string;
  await svc.getTenantOr404(id);
  const body = parse(
    z.object({
      branding: z.object({ displayName: z.string().trim().min(1).max(120), logoUrl: z.url().optional().or(z.literal('')), primaryColor: zColor, accentColor: zColor }).optional(),
      modules: z.array(z.enum(MODULES)).optional(),
      defaultRole: z.enum(['admin', 'site_manager', 'lead', 'employee']).optional(),
      reminderOffsets: z.array(z.number().int().min(-60).max(120)).max(10).nullable().optional(),
      marketingConsent: z.boolean().optional(),
    }),
    req.body,
  );
  const set: Record<string, unknown> = { updatedAt: new Date() };
  if (body.branding) set.branding = { ...body.branding, logoUrl: body.branding.logoUrl || undefined };
  if (body.modules) {
    const sub = await col.subscriptions().findOne({ tenantId: id });
    const plan = sub ? await col.plans().findOne({ _id: sub.planId }) : null;
    const notAllowed = body.modules.filter((m) => !plan?.modules.includes(m));
    if (notAllowed.length) throw badRequest('MODULE_NOT_IN_PLAN', `Moduly mimo tarif: ${notAllowed.join(', ')}`);
    set.modules = body.modules;
  }
  if (body.defaultRole) set.defaultRole = body.defaultRole;
  if (body.reminderOffsets !== undefined) set.reminderOffsets = body.reminderOffsets;
  if (body.marketingConsent !== undefined) set.marketingConsent = body.marketingConsent;
  await col.tenants().updateOne({ _id: id }, { $set: set });
  await audit(req.actor!, 'tenant.config_updated', { tenantId: id, ip: req.ip, detail: body });
  res.json({ tenant: await svc.getTenantOr404(id) });
});

// ---------------------------------------------------------------- akce předplatného

tenantsRouter.post('/:id/change-plan', async (req, res) => {
  const b = parse(z.object({ planCode: z.string(), applyPlanPrices: z.boolean().default(true), notify: z.boolean().default(true), note: z.string().max(500).optional() }), req.body);
  await svc.changePlan(req.params.id as string, b.planCode, req.actor!, b);
  res.json({ ok: true });
});

tenantsRouter.put('/:id/pricing', async (req, res) => {
  const b = parse(zPricingInput.extend({ billingPeriod: z.enum(['monthly', 'yearly']).optional(), autoRenew: z.boolean().optional(), note: z.string().max(500).optional() }), req.body);
  const { note, ...pricing } = b;
  if (pricing.priceValidFrom && pricing.priceValidTo && pricing.priceValidTo < pricing.priceValidFrom) {
    throw badRequest('INVALID_RANGE', 'Konec platnosti ceny je před začátkem');
  }
  await svc.setPricing(req.params.id as string, pricing, req.actor!, note);
  res.json({ ok: true });
});

tenantsRouter.post('/:id/extend', async (req, res) => {
  const b = parse(
    z
      .object({ months: z.number().int().min(1).max(120).optional(), days: z.number().int().min(1).max(3650).optional(), until: zDate.optional(), notify: z.boolean().default(true), note: z.string().max(500).optional() })
      .refine((v) => [v.months, v.days, v.until].filter((x) => x !== undefined).length === 1, 'Zadejte právě jednu z hodnot: months, days, until'),
    req.body,
  );
  const expiresAt = await svc.extend(req.params.id as string, b, req.actor!, b);
  res.json({ expiresAt });
});

tenantsRouter.post('/:id/shorten', async (req, res) => {
  const b = parse(z.object({ until: zDate, note: z.string().max(500).optional() }), req.body);
  await svc.shorten(req.params.id as string, b.until, req.actor!, b.note);
  res.json({ ok: true });
});

tenantsRouter.post('/:id/suspend', async (req, res) => {
  const b = parse(z.object({ reason: z.string().trim().min(3).max(500), notify: z.boolean().default(true) }), req.body);
  await svc.suspend(req.params.id as string, b.reason, req.actor!, b);
  res.json({ ok: true });
});

tenantsRouter.post('/:id/restore', async (req, res) => {
  const b = parse(z.object({ notify: z.boolean().default(true), note: z.string().max(500).optional() }), req.body);
  const status = await svc.restore(req.params.id as string, req.actor!, b);
  res.json({ status });
});

tenantsRouter.post('/:id/terminate', async (req, res) => {
  const b = parse(z.object({ reason: z.string().trim().min(3).max(500), confirmCompanyName: z.string() }), req.body);
  const t = await svc.getTenantOr404(req.params.id as string);
  if (b.confirmCompanyName.trim() !== t.companyName) throw badRequest('CONFIRMATION_MISMATCH', 'Pro potvrzení zadejte přesný název společnosti');
  const retentionUntil = await svc.terminate(t._id, b.reason, req.actor!);
  res.json({ retentionUntil });
});

tenantsRouter.post('/:id/history/note', async (req, res) => {
  const b = parse(z.object({ note: z.string().trim().min(3).max(1000) }), req.body);
  const id = req.params.id as string;
  await svc.getTenantOr404(id);
  const { appendHistory } = await import('../lib/history.js');
  await appendHistory(id, 'manual', req.actor!, {}, b.note);
  await audit(req.actor!, 'subscription.manual_note', { tenantId: id, ip: req.ip });
  res.json({ ok: true });
});

tenantsRouter.get('/:id/history', async (req, res) => {
  const id = req.params.id as string;
  const [items, integrity] = await Promise.all([col.subscriptionHistory().find({ tenantId: id }).sort({ seq: -1 }).toArray(), verifyHistory(id)]);
  res.json({ items, integrity });
});

// ---------------------------------------------------------------- licence a aktivace

tenantsRouter.get('/:id/licenses', async (req, res) => {
  const id = req.params.id as string;
  const [licenses, events] = await Promise.all([
    col.licenses().find({ tenantId: id }, { projection: svc.LICENSE_PROJECTION }).sort({ createdAt: -1 }).toArray(),
    col.activationEvents().find({ tenantId: id }).sort({ at: -1 }).limit(200).toArray(),
  ]);
  res.json({ licenses, events });
});

tenantsRouter.post('/:id/licenses', async (req, res) => {
  const b = parse(z.object({ sendEmail: z.boolean().default(true) }), req.body);
  const id = req.params.id as string;
  const license = await svc.issueLicense(id, req.actor!);
  let email: string | null = null;
  if (b.sendEmail) email = (await svc.sendActivationInstructions(await svc.getTenantOr404(id), license)).status;
  res.status(201).json({ license, email });
});

// ---------------------------------------------------------------- platby, přihlášení, export

tenantsRouter.get('/:id/payments', async (req, res) => {
  res.json({ items: await col.payments().find({ tenantId: req.params.id as string }).sort({ dueDate: -1 }).toArray() });
});

tenantsRouter.post('/:id/payments', async (req, res) => {
  const b = parse(
    z.object({
      amount: zMoney.refine((v) => v > 0, 'Částka musí být kladná'),
      dueDate: zDate,
      status: z.enum(['paid', 'unpaid']),
      paidAt: zDate.nullable().optional(),
      periodFrom: zDate.nullable().optional(),
      periodTo: zDate.nullable().optional(),
      method: z.string().max(60).optional(),
      reference: z.string().max(60).optional(),
      note: z.string().max(500).optional(),
    }),
    req.body,
  );
  res.status(201).json(await svc.recordPayment(req.params.id as string, b, req.actor!));
});

tenantsRouter.post('/:id/payments/:pid/paid', async (req, res) => {
  res.json(await svc.markPaymentPaid(req.params.id as string, oid(req.params.pid as string), req.actor!));
});

tenantsRouter.post('/:id/payments/:pid/remind', async (req, res) => {
  res.json(await svc.sendPaymentReminder(req.params.id as string, oid(req.params.pid as string), req.actor!));
});

tenantsRouter.get('/:id/logins', async (req, res) => {
  res.json({ items: await col.loginEvents().find({ tenantId: req.params.id as string }).sort({ at: -1 }).limit(200).toArray() });
});

tenantsRouter.get('/:id/emails', async (req, res) => {
  res.json({ items: await col.emailLog().find({ tenantId: req.params.id as string }, { projection: { html: 0, text: 0 } }).sort({ at: -1 }).limit(200).toArray() });
});

tenantsRouter.get('/:id/audit', async (req, res) => {
  res.json({ items: await col.auditLogs().find({ tenantId: req.params.id as string }).sort({ at: -1 }).limit(300).toArray() });
});

/** Export zákaznických dat (JSON). Hesla, hashe klíčů a tokeny se neexportují. */
tenantsRouter.get('/:id/export', async (req, res) => {
  const id = req.params.id as string;
  const tenant = await svc.getTenantOr404(id);
  const [subscription, history, payments, licenses, users, projects] = await Promise.all([
    col.subscriptions().findOne({ tenantId: id }),
    col.subscriptionHistory().find({ tenantId: id }).sort({ seq: 1 }).toArray(),
    col.payments().find({ tenantId: id }).toArray(),
    col.licenses().find({ tenantId: id }, { projection: svc.LICENSE_PROJECTION }).toArray(),
    col.users().find({ tenantId: id }, { projection: { passwordHash: 0 } }).toArray(),
    col.projects().find({ tenantId: id }).toArray(),
  ]);
  await audit(req.actor!, 'tenant.exported', { tenantId: id, ip: req.ip });
  res.setHeader('Content-Disposition', `attachment; filename="export-${id}.json"`);
  res.json({ exportedAt: new Date(), tenant, subscription, history, payments, licenses, users, projects });
});
