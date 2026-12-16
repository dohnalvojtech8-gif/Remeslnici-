import crypto from 'node:crypto';
import { Router } from 'express';
import { DuplicateKeyError } from '../lib/docstore.js';
import { z } from 'zod';
import { config } from '../config.js';
import { col } from '../db.js';
import { audit } from '../lib/audit.js';
import { renderEmail } from '../lib/emailRender.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { getActiveTemplate, sendEmail } from '../lib/mailer.js';
import { TEMPLATE_META } from '../lib/templateDefaults.js';
import { parse } from '../lib/validate.js';
import { oid, requireAdmin } from '../middleware/auth.js';
import * as svc from '../services/tenantService.js';
import type { Actor, BulkJobType, Tenant, TenantStatus, TemplateKey } from '../types.js';

export const bulkRouter = Router();
bulkRouter.use(requireAdmin());

const BULK_TEMPLATES = ['bulk_message', 'expiration_reminder', 'payment_overdue'] as const satisfies readonly TemplateKey[];

const zSelection = z.object({
  tenantIds: z.array(z.string()).max(5000).optional(),
  statuses: z.array(z.enum(['pending_activation', 'active', 'suspended', 'expired', 'terminated'])).optional(),
  planCode: z.string().optional(),
  expiringDays: z.number().int().min(0).max(365).optional(),
});

const zParams = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('email'),
    templateKey: z.enum(BULK_TEMPLATES),
    subject: z.string().trim().min(2).max(200).optional(),
    message: z.string().trim().max(10000).optional(),
  }),
  z.object({ type: z.literal('extend'), months: z.number().int().min(1).max(36), notify: z.boolean().default(true) }),
  z.object({ type: z.literal('suspend'), reason: z.string().trim().min(3).max(500), notify: z.boolean().default(true) }),
  z.object({ type: z.literal('restore'), notify: z.boolean().default(true) }),
  z.object({ type: z.literal('change_plan'), planCode: z.string().min(1), applyPlanPrices: z.boolean().default(true), notify: z.boolean().default(true) }),
]);
type Params = z.infer<typeof zParams>;

async function selectTenants(sel: z.infer<typeof zSelection>): Promise<Tenant[]> {
  const filter: Record<string, unknown> = {};
  if (sel.tenantIds?.length) filter._id = { $in: sel.tenantIds };
  if (sel.statuses?.length) filter.status = { $in: sel.statuses as TenantStatus[] };
  const subFilter: Record<string, unknown> = {};
  if (sel.planCode) subFilter.planCode = sel.planCode;
  if (sel.expiringDays !== undefined) subFilter.expiresAt = { $gte: new Date(), $lte: svc.addDays(new Date(), sel.expiringDays) };
  if (Object.keys(subFilter).length) {
    const ids: string[] = await col.subscriptions().distinct('tenantId', subFilter);
    filter._id = filter._id ? { $in: (filter._id as { $in: string[] }).$in.filter((i) => ids.includes(i)) } : { $in: ids };
  }
  if (!Object.keys(filter).length) throw badRequest('EMPTY_SELECTION', 'Vyberte firmy nebo zadejte filtr');
  return col.tenants().find(filter).sort({ companyName: 1 }).toArray();
}

/** Pravidla způsobilosti – co se u které firmy provede a co se přeskočí (a proč). */
async function eligibility(t: Tenant, p: Params): Promise<string | null> {
  if (t.status === 'terminated') return 'Pronájem je ukončen';
  switch (p.type) {
    case 'email': {
      const cat = TEMPLATE_META[p.templateKey].category;
      if (cat === 'marketing' && !t.marketingConsent) return 'Firma nemá souhlas s obchodními sděleními';
      if (p.templateKey === 'payment_overdue' && !(await col.payments().findOne({ tenantId: t._id, status: 'unpaid' }))) return 'Nemá neuhrazenou platbu';
      return null;
    }
    case 'suspend':
      return t.status === 'suspended' ? 'Již pozastaveno' : null;
    case 'restore':
      return t.status !== 'suspended' ? 'Není pozastaveno' : null;
    case 'change_plan': {
      const s = await col.subscriptions().findOne({ tenantId: t._id });
      return s?.planCode === p.planCode ? 'Již má tento tarif' : null;
    }
    default:
      return null;
  }
}

function sign(adminId: string, p: Params, ids: string[], ts: number) {
  const payload = JSON.stringify({ adminId, p, ids: [...ids].sort(), ts });
  return `${ts}.${crypto.createHmac('sha256', config.tokenPepper).update(payload).digest('base64url')}`;
}

/**
 * Krok 1: náhled – vrací seznam dotčených firem (a přeskočených s důvodem)
 * a potvrzovací token vázaný na přesně tento seznam a parametry.
 */
bulkRouter.post('/preview', async (req, res) => {
  const b = parse(z.object({ selection: zSelection, params: zParams }), req.body);
  if (b.params.type === 'change_plan' && !(await col.plans().findOne({ code: b.params.planCode, active: true }))) throw badRequest('PLAN_NOT_FOUND', 'Tarif neexistuje');
  if (b.params.type === 'email' && b.params.templateKey === 'bulk_message' && (!b.params.subject || !b.params.message)) {
    throw badRequest('MESSAGE_REQUIRED', 'Vyplňte předmět a text zprávy');
  }
  const tenants = await selectTenants(b.selection);
  const rows = await Promise.all(tenants.map(async (t) => ({ tenantId: t._id, companyName: t.companyName, email: t.email, status: t.status, skipReason: await eligibility(t, b.params) })));
  const affected = rows.filter((r) => !r.skipReason).map((r) => r.tenantId);
  let sample: { subject: string; html: string } | null = null;
  if (b.params.type === 'email' && tenants.length) {
    const first = tenants.find((t) => affected.includes(t._id)) ?? tenants[0];
    sample = await renderBulkEmail(first, b.params);
  }
  res.json({ rows, affectedCount: affected.length, confirmationToken: affected.length ? sign(req.admin!._id.toHexString(), b.params, affected, Date.now()) : null, sample });
});

async function renderBulkEmail(t: Tenant, p: Extract<Params, { type: 'email' }>) {
  const tpl = await getActiveTemplate(p.templateKey);
  const vars: Record<string, string | number> = { ...(await svc.tenantVars(t)) };
  if (p.templateKey === 'bulk_message') vars.message = p.message ?? '';
  if (p.templateKey === 'expiration_reminder') {
    const s = await col.subscriptions().findOne({ tenantId: t._id });
    vars.daysLeft = s ? Math.max(0, Math.ceil((s.expiresAt.getTime() - Date.now()) / 86400_000)) : '';
  }
  if (p.templateKey === 'payment_overdue') {
    const pay = await col.payments().findOne({ tenantId: t._id, status: 'unpaid' }, { sort: { dueDate: 1 } });
    vars.amount = pay ? svc.fmtMoney(pay.amount) : '';
    vars.dueDate = pay ? svc.fmtDate(pay.dueDate) : '';
  }
  return renderEmail({ subject: p.subject ?? tpl.subject, body: tpl.body, vars, primaryColor: tpl.primaryColor, logoUrl: tpl.logoUrl });
}

/** Krok 2: provedení po potvrzení. Token je jednorázový (unikátní v bulkJobs). */
bulkRouter.post('/execute', async (req, res) => {
  const b = parse(z.object({ params: zParams, tenantIds: z.array(z.string()).min(1).max(5000), confirmationToken: z.string() }), req.body);
  const [tsStr] = b.confirmationToken.split('.');
  const ts = Number(tsStr);
  if (!ts || Date.now() - ts > 30 * 60_000) throw badRequest('CONFIRMATION_EXPIRED', 'Potvrzení vypršelo – vytvořte náhled znovu');
  const expected = sign(req.admin!._id.toHexString(), b.params, b.tenantIds, ts);
  if (expected !== b.confirmationToken) throw badRequest('CONFIRMATION_MISMATCH', 'Seznam firem nebo parametry neodpovídají potvrzenému náhledu');

  const actor = req.actor!;
  const type: BulkJobType = b.params.type;
  let jobId;
  try {
    jobId = (
      await col.bulkJobs().insertOne({
        type,
        params: { ...b.params },
        tenantIds: b.tenantIds,
        status: 'running',
        createdBy: actor.email!,
        createdAt: new Date(),
        results: [],
        confirmationHash: crypto.createHash('sha256').update(b.confirmationToken).digest('hex'),
      })
    ).insertedId;
  } catch (e) {
    if (e instanceof DuplicateKeyError && e.code === 11000) throw conflict('ALREADY_EXECUTED', 'Tato hromadná operace již byla provedena');
    throw e;
  }
  await audit(actor, `bulk.${type}`, { target: jobId.toHexString(), ip: req.ip, detail: { count: b.tenantIds.length, params: b.params } });

  const results: { tenantId: string; ok: boolean; skipped?: boolean; error?: string }[] = [];
  for (const tenantId of b.tenantIds) {
    try {
      const t = await col.tenants().findOne({ _id: tenantId });
      if (!t) throw notFound();
      // Způsobilost se ověří znovu v okamžiku provedení.
      const skip = await eligibility(t, b.params);
      if (skip) {
        results.push({ tenantId, ok: false, skipped: true, error: skip });
        continue;
      }
      await runOne(t, b.params, actor, jobId);
      results.push({ tenantId, ok: true });
    } catch (e) {
      results.push({ tenantId, ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }
  await col.bulkJobs().updateOne({ _id: jobId }, { $set: { results, status: 'done', finishedAt: new Date() } });
  res.json({ jobId, results });
});

async function runOne(t: Tenant, p: Params, actor: Actor, jobId: import('../lib/docstore.js').ObjectId) {
  switch (p.type) {
    case 'email': {
      const out = await renderBulkEmail(t, p);
      const r = await sendEmail({ to: t.email, ...out, templateKey: p.templateKey, tenantId: t._id, category: TEMPLATE_META[p.templateKey].category, idempotencyKey: `bulk:${jobId.toHexString()}:${t._id}`, bulkJobId: jobId });
      if (r.status === 'failed') throw new Error(r.error ?? 'Odeslání selhalo');
      return;
    }
    case 'extend':
      await svc.extend(t._id, { months: p.months }, actor, { notify: p.notify, note: 'Hromadné prodloužení' });
      return;
    case 'suspend':
      await svc.suspend(t._id, p.reason, actor, { notify: p.notify });
      return;
    case 'restore':
      await svc.restore(t._id, actor, { notify: p.notify, note: 'Hromadné obnovení' });
      return;
    case 'change_plan':
      await svc.changePlan(t._id, p.planCode, actor, { applyPlanPrices: p.applyPlanPrices, notify: p.notify, note: 'Hromadná změna tarifu' });
      return;
  }
}

bulkRouter.get('/jobs', async (_req, res) => {
  res.json({ items: await col.bulkJobs().find({}, { projection: { confirmationHash: 0 } }).sort({ createdAt: -1 }).limit(100).toArray() });
});

bulkRouter.get('/jobs/:id', async (req, res) => {
  const job = await col.bulkJobs().findOne({ _id: oid(req.params.id as string) }, { projection: { confirmationHash: 0 } });
  if (!job) throw notFound();
  res.json(job);
});
