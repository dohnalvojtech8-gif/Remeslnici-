import type { ObjectId } from '../lib/docstore.js';
import { config } from '../config.js';
import { col } from '../db.js';
import { audit } from '../lib/audit.js';
import { randomCode, tokenHash } from '../lib/crypto.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { appendHistory } from '../lib/history.js';
import { sendTemplate, type SendResult } from '../lib/mailer.js';
import type { Actor, Limits, ModuleKey, Plan, Pricing, Subscription, Tenant, TenantRole } from '../types.js';

export function fmtDate(d: Date | null | undefined): string {
  return d ? new Date(d).toLocaleDateString('cs-CZ', { day: 'numeric', month: 'numeric', year: 'numeric', timeZone: 'Europe/Prague' }) : '';
}

export function fmtMoney(n: number): string {
  return new Intl.NumberFormat('cs-CZ', { style: 'currency', currency: 'CZK', maximumFractionDigits: 0 }).format(n);
}

export function addMonths(date: Date, months: number): Date {
  const d = new Date(date);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d;
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 86400_000);
}

/** Měsíční ekvivalent ceny po slevě (pro MRR). Ve zkušebním období 0. */
export function monthlyRevenue(sub: Subscription, now = new Date()): number {
  const p = sub.pricing;
  if (p.trialEndsAt && p.trialEndsAt > now) return 0;
  const base = sub.billingPeriod === 'monthly' ? p.monthlyPrice : p.yearlyPrice / 12;
  return Math.round(base * (1 - p.discountPercent / 100) * 100) / 100;
}

export async function tenantVars(tenant: Tenant, sub?: Subscription | null) {
  sub ??= await col.subscriptions().findOne({ tenantId: tenant._id });
  const plan = sub ? await col.plans().findOne({ _id: sub.planId }) : null;
  return {
    companyName: tenant.companyName,
    contactName: tenant.contactName,
    tenantId: tenant._id,
    email: tenant.email,
    planName: plan?.name ?? sub?.planCode ?? '',
    expiresAt: fmtDate(sub?.expiresAt),
    appUrl: config.appUrl,
    employeeAppUrl: config.employeeAppUrl,
  };
}

async function notify(tenant: Tenant, key: Parameters<typeof sendTemplate>[0], extra: Record<string, string | number> = {}, idempotencyKey?: string): Promise<SendResult> {
  return sendTemplate(key, tenant.email, { ...(await tenantVars(tenant)), ...extra }, { tenantId: tenant._id, idempotencyKey });
}

export async function getTenantOr404(tenantId: string): Promise<Tenant> {
  const t = await col.tenants().findOne({ _id: tenantId });
  if (!t) throw notFound('Pronájem nenalezen');
  return t;
}

async function getSub(tenantId: string): Promise<Subscription & { _id: ObjectId }> {
  const s = await col.subscriptions().findOne({ tenantId });
  if (!s) throw notFound('Předplatné nenalezeno');
  return s as Subscription & { _id: ObjectId };
}

// ---------------------------------------------------------------- licence

export const LICENSE_KEY_PREFIX = 'RMSL';

/** 25 znaků z abecedy o 32 znacích = 125 bitů entropie. */
export function generateLicenseKey(): string {
  const raw = randomCode(25);
  return `${LICENSE_KEY_PREFIX}-${raw.match(/.{5}/g)!.join('-')}`;
}

export function normalizeLicenseKey(input: string): string {
  const compact = input.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const body = compact.startsWith(LICENSE_KEY_PREFIX) ? compact.slice(LICENSE_KEY_PREFIX.length) : compact;
  if (body.length !== 25) return '';
  return `${LICENSE_KEY_PREFIX}-${body.match(/.{5}/g)!.join('-')}`;
}

export function activationUrl(key: string) {
  // Klíč je ve fragmentu (#) – prohlížeč jej neposílá na server, neobjeví se v access logech.
  return `${config.appUrl}/aktivace#klic=${encodeURIComponent(key)}`;
}

/**
 * Vystaví novou licenci s jednorázovým aktivačním klíčem. Dosud nepoužité
 * licence tenanta se zneplatní. Klíč se vrací pouze zde – ukládá se jen hash.
 */
export async function issueLicense(tenantId: string, actor: Actor) {
  const tenant = await getTenantOr404(tenantId);
  if (tenant.status === 'terminated') throw badRequest('TENANT_TERMINATED', 'Ukončenému pronájmu nelze vystavit licenci');
  if (tenant.activatedAt) throw conflict('ALREADY_ACTIVATED', 'Pronájem je již aktivován – novou licenci nelze vystavit');
  const now = new Date();
  const revoked = await col.licenses().updateMany({ tenantId, status: 'issued' }, { $set: { status: 'revoked', revokedAt: now } });
  if (revoked.modifiedCount) {
    await col.activationEvents().insertOne({ type: 'license_revoked', tenantId, reason: 'replaced', at: now });
  }
  const key = generateLicenseKey();
  const licenseId = `LIC-${randomCode(10)}`;
  await col.licenses().insertOne({
    _id: licenseId,
    tenantId,
    keyHash: tokenHash(key),
    keyHint: key.slice(-4),
    status: 'issued',
    createdAt: now,
    createdBy: actor.email ?? actor.id,
  });
  await col.activationEvents().insertOne({ type: 'license_issued', tenantId, licenseId, at: now });
  await audit(actor, 'license.issued', { tenantId, target: licenseId, detail: { revokedPrevious: revoked.modifiedCount } });
  return { licenseId, key, activationUrl: activationUrl(key) };
}

/** Bezpečná projekce: keyHash se nikdy nevrací v API výpisech. */
export const LICENSE_PROJECTION = { keyHash: 0 } as const;

// ---------------------------------------------------------------- vytvoření

export interface CreateTenantInput {
  companyName: string;
  ico: string;
  dic?: string;
  address: Tenant['address'];
  contactName: string;
  email: string;
  phone: string;
  planCode: string;
  billingPeriod: 'monthly' | 'yearly';
  durationMonths: number;
  startsAt?: Date;
  autoRenew: boolean;
  pricing?: Partial<Omit<Pricing, 'limits'>> & { limits?: Limits };
  trialDays?: number;
  branding?: Partial<Tenant['branding']>;
  modules?: ModuleKey[];
  defaultRole?: TenantRole;
  marketingConsent?: boolean;
  sendEmail: boolean;
}

export async function createTenant(input: CreateTenantInput, actor: Actor) {
  const plan = await col.plans().findOne({ code: input.planCode, active: true });
  if (!plan) throw badRequest('PLAN_NOT_FOUND', 'Tarif neexistuje nebo není aktivní');
  const now = new Date();
  const startsAt = input.startsAt ?? now;
  const trialEndsAt = input.trialDays ? addDays(startsAt, input.trialDays) : null;
  const expiresAt = addMonths(startsAt, input.durationMonths);
  const limits = input.pricing?.limits ?? plan.limits;
  let tenantId = '';
  for (let i = 0; i < 5; i++) {
    tenantId = `T-${randomCode(8)}`;
    if (!(await col.tenants().findOne({ _id: tenantId }))) break;
  }
  const tenant: Tenant = {
    _id: tenantId,
    companyName: input.companyName,
    ico: input.ico,
    dic: input.dic,
    address: input.address,
    contactName: input.contactName,
    email: input.email,
    phone: input.phone,
    status: 'pending_activation',
    branding: {
      displayName: input.branding?.displayName || input.companyName,
      logoUrl: input.branding?.logoUrl,
      primaryColor: input.branding?.primaryColor ?? '#18232E',
      accentColor: input.branding?.accentColor ?? '#B76B45',
    },
    // Moduly firmy nesmí přesáhnout moduly tarifu.
    modules: (input.modules ?? plan.modules).filter((m) => plan.modules.includes(m)),
    limits,
    defaultRole: input.defaultRole ?? 'employee',
    marketingConsent: input.marketingConsent ?? false,
    reminderOffsets: null,
    createdAt: now,
    updatedAt: now,
    createdBy: actor.email ?? actor.id,
  };
  await col.tenants().insertOne(tenant);
  const pricing: Pricing = {
    monthlyPrice: input.pricing?.monthlyPrice ?? plan.monthlyPrice,
    yearlyPrice: input.pricing?.yearlyPrice ?? plan.yearlyPrice,
    discountPercent: input.pricing?.discountPercent ?? 0,
    oneTimeFee: input.pricing?.oneTimeFee ?? 0,
    trialEndsAt,
    priceValidFrom: input.pricing?.priceValidFrom ?? startsAt,
    priceValidTo: input.pricing?.priceValidTo ?? null,
    licensedEmployees: input.pricing?.licensedEmployees ?? limits.employees,
    limits,
  };
  const sub: Subscription = {
    tenantId,
    planId: plan._id!,
    planCode: plan.code,
    billingPeriod: input.billingPeriod,
    startsAt,
    expiresAt,
    autoRenew: input.autoRenew,
    pricing,
    createdAt: now,
    updatedAt: now,
  };
  await col.subscriptions().insertOne(sub);
  await appendHistory(tenantId, 'created', actor, { planCode: plan.code, billingPeriod: input.billingPeriod, startsAt, expiresAt, pricing });
  await audit(actor, 'tenant.created', { tenantId, detail: { companyName: input.companyName, ico: input.ico, planCode: plan.code } });
  const license = await issueLicense(tenantId, actor);
  const emails: Record<string, string> = {};
  if (input.sendEmail) {
    emails.tenant_created = (await notify(tenant, 'tenant_created')).status;
    emails.activation_instructions = (await sendActivationInstructions(tenant, license)).status;
  }
  return { tenant, subscription: sub, license, emails };
}

export async function sendActivationInstructions(tenant: Tenant, license: { licenseId: string; key: string; activationUrl: string }) {
  return notify(tenant, 'activation_instructions', {
    activationKey: license.key,
    activationUrl: license.activationUrl,
    licenseId: license.licenseId,
  });
}

// ---------------------------------------------------------------- předplatné

export async function changePlan(tenantId: string, planCode: string, actor: Actor, opts: { applyPlanPrices: boolean; notify: boolean; note?: string }) {
  const tenant = await getTenantOr404(tenantId);
  const sub = await getSub(tenantId);
  const plan = await col.plans().findOne({ code: planCode, active: true });
  if (!plan) throw badRequest('PLAN_NOT_FOUND', 'Tarif neexistuje nebo není aktivní');
  if (plan.code === sub.planCode) throw badRequest('SAME_PLAN', 'Pronájem již tento tarif má');
  const prevPlan = await col.plans().findOne({ _id: sub.planId });
  const set: Record<string, unknown> = { planId: plan._id, planCode: plan.code, updatedAt: new Date() };
  if (opts.applyPlanPrices) {
    set['pricing.monthlyPrice'] = plan.monthlyPrice;
    set['pricing.yearlyPrice'] = plan.yearlyPrice;
    set['pricing.limits'] = plan.limits;
    set['pricing.licensedEmployees'] = plan.limits.employees;
  }
  await col.subscriptions().updateOne({ _id: sub._id }, { $set: set });
  // Moduly firmy se omezí na moduly nového tarifu.
  await col.tenants().updateOne(
    { _id: tenantId },
    { $set: { modules: tenant.modules.filter((m) => plan.modules.includes(m)), ...(opts.applyPlanPrices ? { limits: plan.limits } : {}), updatedAt: new Date() } },
  );
  await appendHistory(tenantId, 'plan_changed', actor, { from: sub.planCode, to: plan.code, applyPlanPrices: opts.applyPlanPrices }, opts.note);
  await audit(actor, 'subscription.plan_changed', { tenantId, detail: { from: sub.planCode, to: plan.code } });
  if (opts.notify) await notify((await getTenantOr404(tenantId)), 'plan_changed', { previousPlanName: prevPlan?.name ?? sub.planCode });
}

export async function setPricing(tenantId: string, pricing: Partial<Pricing> & { billingPeriod?: 'monthly' | 'yearly'; autoRenew?: boolean }, actor: Actor, note?: string) {
  await getTenantOr404(tenantId);
  const sub = await getSub(tenantId);
  const { billingPeriod, autoRenew, ...p } = pricing;
  const before = { ...sub.pricing, billingPeriod: sub.billingPeriod, autoRenew: sub.autoRenew };
  const set: Record<string, unknown> = { updatedAt: new Date() };
  for (const [k, v] of Object.entries(p)) if (v !== undefined) set[`pricing.${k}`] = v;
  if (billingPeriod) set.billingPeriod = billingPeriod;
  if (autoRenew !== undefined) set.autoRenew = autoRenew;
  await col.subscriptions().updateOne({ _id: sub._id }, { $set: set });
  if (p.limits) await col.tenants().updateOne({ _id: tenantId }, { $set: { limits: p.limits, updatedAt: new Date() } });
  const after = await getSub(tenantId);
  await appendHistory(tenantId, 'price_changed', actor, { before, after: { ...after.pricing, billingPeriod: after.billingPeriod, autoRenew: after.autoRenew } }, note);
  await audit(actor, 'subscription.price_changed', { tenantId, detail: { changes: pricing } });
}

/** Stav po obnovení/prodloužení podle aktivace a platnosti. */
function lifecycleStatus(tenant: Tenant, expiresAt: Date): Tenant['status'] {
  if (!tenant.activatedAt) return 'pending_activation';
  return expiresAt > new Date() ? 'active' : 'expired';
}

export async function extend(tenantId: string, by: { months?: number; days?: number; until?: Date }, actor: Actor, opts: { notify: boolean; note?: string }) {
  const tenant = await getTenantOr404(tenantId);
  if (tenant.status === 'terminated') throw badRequest('TENANT_TERMINATED', 'Ukončený pronájem nelze prodloužit');
  const sub = await getSub(tenantId);
  const now = new Date();
  // Prodlužuje se od data expirace; u již vypršelého předplatného od dneška.
  const base = sub.expiresAt > now ? sub.expiresAt : now;
  let next: Date;
  if (by.until) next = by.until;
  else if (by.months) next = addMonths(base, by.months);
  else if (by.days) next = addDays(base, by.days);
  else throw badRequest('INVALID_EXTENSION', 'Zadejte délku prodloužení');
  if (next <= sub.expiresAt) throw badRequest('NOT_EXTENSION', 'Nové datum musí být později než současná expirace');
  await col.subscriptions().updateOne({ _id: sub._id }, { $set: { expiresAt: next, updatedAt: now } });
  const set: Partial<Tenant> = { updatedAt: now };
  if (tenant.status === 'expired') set.status = lifecycleStatus(tenant, next);
  await col.tenants().updateOne({ _id: tenantId }, { $set: set });
  await appendHistory(tenantId, 'extended', actor, { from: sub.expiresAt, to: next, by }, opts.note);
  await audit(actor, 'subscription.extended', { tenantId, detail: { from: sub.expiresAt, to: next } });
  if (opts.notify) await notify((await getTenantOr404(tenantId)), 'subscription_extended', { previousExpiresAt: fmtDate(sub.expiresAt) });
  return next;
}

export async function shorten(tenantId: string, until: Date, actor: Actor, note?: string) {
  const tenant = await getTenantOr404(tenantId);
  const sub = await getSub(tenantId);
  if (until >= sub.expiresAt) throw badRequest('NOT_SHORTENING', 'Nové datum musí být dříve než současná expirace');
  if (until < sub.startsAt) throw badRequest('BEFORE_START', 'Datum nemůže být před zahájením předplatného');
  const now = new Date();
  await col.subscriptions().updateOne({ _id: sub._id }, { $set: { expiresAt: until, updatedAt: now } });
  await appendHistory(tenantId, 'shortened', actor, { from: sub.expiresAt, to: until }, note);
  await audit(actor, 'subscription.shortened', { tenantId, detail: { from: sub.expiresAt, to: until } });
  if (until <= now && tenant.status === 'active') await markExpired(tenantId, actor);
}

export async function markExpired(tenantId: string, actor: Actor) {
  const r = await col.tenants().updateOne({ _id: tenantId, status: 'active' }, { $set: { status: 'expired', updatedAt: new Date() } });
  if (r.modifiedCount) {
    await appendHistory(tenantId, 'expired', actor, {});
    await audit(actor, 'tenant.expired', { tenantId });
  }
  return r.modifiedCount > 0;
}

/** Pozastavení – data zůstávají zachována, přístup firmy se zablokuje a relace se ukončí. */
export async function suspend(tenantId: string, reason: string, actor: Actor, opts: { notify: boolean }) {
  const tenant = await getTenantOr404(tenantId);
  if (tenant.status === 'suspended') throw badRequest('ALREADY_SUSPENDED', 'Pronájem je již pozastaven');
  if (tenant.status === 'terminated') throw badRequest('TENANT_TERMINATED', 'Pronájem byl ukončen');
  const now = new Date();
  await col.tenants().updateOne({ _id: tenantId }, { $set: { status: 'suspended', suspendedAt: now, updatedAt: now } });
  await col.sessions().deleteMany({ kind: 'user', tenantId });
  await appendHistory(tenantId, 'suspended', actor, { previousStatus: tenant.status, reason });
  await audit(actor, 'tenant.suspended', { tenantId, detail: { reason } });
  if (opts.notify) await notify(tenant, 'account_suspended', { reason });
}

export async function restore(tenantId: string, actor: Actor, opts: { notify: boolean; note?: string }) {
  const tenant = await getTenantOr404(tenantId);
  if (tenant.status !== 'suspended') throw badRequest('NOT_SUSPENDED', 'Pronájem není pozastaven');
  const sub = await getSub(tenantId);
  const status = lifecycleStatus(tenant, sub.expiresAt);
  await col.tenants().updateOne({ _id: tenantId }, { $set: { status, suspendedAt: null, updatedAt: new Date() } });
  await appendHistory(tenantId, 'restored', actor, { status }, opts.note);
  await audit(actor, 'tenant.restored', { tenantId, detail: { status } });
  if (opts.notify) await notify((await getTenantOr404(tenantId)), 'account_restored');
  return status;
}

/** Bezpečné ukončení: přístup se zablokuje, data se zachovají do konce retenční lhůty. */
export async function terminate(tenantId: string, reason: string, actor: Actor) {
  const tenant = await getTenantOr404(tenantId);
  if (tenant.status === 'terminated') throw badRequest('ALREADY_TERMINATED', 'Pronájem je již ukončen');
  const now = new Date();
  const retentionUntil = addDays(now, config.retentionDays);
  await col.tenants().updateOne({ _id: tenantId }, { $set: { status: 'terminated', terminatedAt: now, retentionUntil, updatedAt: now } });
  await col.sessions().deleteMany({ kind: 'user', tenantId });
  await col.licenses().updateMany({ tenantId, status: 'issued' }, { $set: { status: 'revoked', revokedAt: now } });
  await appendHistory(tenantId, 'terminated', actor, { reason, retentionUntil });
  await audit(actor, 'tenant.terminated', { tenantId, detail: { reason, retentionUntil } });
  return retentionUntil;
}

// ---------------------------------------------------------------- platby

export async function recordPayment(
  tenantId: string,
  input: { amount: number; dueDate: Date; status: 'paid' | 'unpaid'; paidAt?: Date | null; periodFrom?: Date | null; periodTo?: Date | null; method?: string; reference?: string; note?: string },
  actor: Actor,
) {
  await getTenantOr404(tenantId);
  const doc = { tenantId, currency: 'CZK' as const, ...input, paidAt: input.status === 'paid' ? (input.paidAt ?? new Date()) : null, createdAt: new Date(), createdBy: actor.email ?? actor.id };
  const { insertedId } = await col.payments().insertOne(doc);
  await appendHistory(tenantId, input.status === 'paid' ? 'payment_received' : 'payment_unpaid', actor, { paymentId: insertedId.toHexString(), amount: input.amount, dueDate: input.dueDate, reference: input.reference });
  await audit(actor, `payment.${input.status}`, { tenantId, target: insertedId.toHexString(), detail: { amount: input.amount } });
  return { ...doc, _id: insertedId };
}

export async function markPaymentPaid(tenantId: string, paymentId: ObjectId, actor: Actor) {
  const p = await col.payments().findOneAndUpdate(
    { _id: paymentId, tenantId, status: 'unpaid' },
    { $set: { status: 'paid', paidAt: new Date() } },
    { returnDocument: 'after' },
  );
  if (!p) throw notFound('Neuhrazená platba nenalezena');
  await appendHistory(tenantId, 'payment_received', actor, { paymentId: paymentId.toHexString(), amount: p.amount });
  await audit(actor, 'payment.paid', { tenantId, target: paymentId.toHexString(), detail: { amount: p.amount } });
  // Uhrazená obnovovací platba prodlouží předplatné do konce zaplaceného období.
  if (p.kind === 'renewal' && p.periodTo) {
    const sub = await getSub(tenantId);
    const t = await getTenantOr404(tenantId);
    if (p.periodTo > sub.expiresAt && t.status !== 'terminated') {
      await extend(tenantId, { until: p.periodTo }, actor, { notify: true, note: 'Automatická obnova po úhradě' });
    }
  }
  return p;
}

export async function sendPaymentReminder(tenantId: string, paymentId: ObjectId, actor: Actor) {
  const tenant = await getTenantOr404(tenantId);
  const p = await col.payments().findOne({ _id: paymentId, tenantId, status: 'unpaid' });
  if (!p) throw notFound('Neuhrazená platba nenalezena');
  const r = await notify(tenant, 'payment_overdue', { amount: fmtMoney(p.amount), dueDate: fmtDate(p.dueDate) });
  await audit(actor, 'payment.reminder_sent', { tenantId, target: paymentId.toHexString(), detail: { status: r.status } });
  return r;
}

export type { Plan };
