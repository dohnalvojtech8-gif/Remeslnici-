import { Router, type Request, type Response } from 'express';
import QRCode from 'qrcode';
import { ObjectId } from '../lib/docstore.js';
import { col } from '../db.js';
import { audit, systemActor } from '../lib/audit.js';
import { badRequest, HttpError, notFound } from '../lib/errors.js';
import { recordEvent } from '../lib/metrics.js';
import { requirePerm } from '../lib/permissions.js';
import { oidParam } from '../lib/projectAccess.js';
import { requireAdmin } from '../middleware/auth.js';
import { activeProvider, getProvider, providerStatus, renewalLeadDays, runAutoRenewal, settlePayment, type PaymentWithId } from '../services/payments.js';
import type { Payment } from '../types.js';

/**
 * Předplatné z pohledu firmy + notifikace platební brány.
 * Firma vidí jen své platby (tenantScope) a údaje k úhradě neuhrazených.
 */
export const companyBillingRouter = Router();

companyBillingRouter.get('/subscription', requirePerm('settings:view'), async (req, res) => {
  const tenantId = req.tenant!._id;
  const [sub, payments] = await Promise.all([
    col.subscriptions().findOne({ tenantId }),
    req.scope!.find<Payment>('payments', { status: { $ne: 'cancelled' } }).sort({ dueDate: -1 }).limit(60).toArray(),
  ]);
  const plan = sub ? await col.plans().findOne({ _id: sub.planId }, { projection: { name: 1 } }) : null;
  const provider = activeProvider();
  res.json({
    subscription: sub
      ? {
          planName: plan?.name ?? sub.planCode,
          billingPeriod: sub.billingPeriod,
          expiresAt: sub.expiresAt,
          autoRenew: sub.autoRenew,
          price: sub.billingPeriod === 'yearly' ? sub.pricing.yearlyPrice : sub.pricing.monthlyPrice,
          discountPercent: sub.pricing.discountPercent,
          renewalLeadDays: renewalLeadDays(),
        }
      : null,
    provider: { id: provider.id, label: provider.label, configured: provider.isConfigured() },
    payments: payments.map((p) => ({
      _id: p._id,
      amount: p.amount,
      currency: p.currency,
      periodFrom: p.periodFrom ?? null,
      periodTo: p.periodTo ?? null,
      dueDate: p.dueDate,
      status: p.status,
      paidAt: p.paidAt ?? null,
      kind: p.kind ?? 'manual',
      variableSymbol: p.variableSymbol ?? null,
    })),
  });
});

/** Údaje k úhradě konkrétní neuhrazené platby (QR platba nebo odkaz na bránu). */
companyBillingRouter.post('/subscription/payments/:id/checkout', requirePerm('settings:view'), async (req, res) => {
  const p = await req.scope!.findOne<Payment>('payments', { _id: oidParam(req.params.id as string) });
  if (!p) throw notFound('Platba nenalezena');
  if (p.status !== 'unpaid') throw badRequest('NOT_PAYABLE', 'Platba není k úhradě');
  const provider = getProvider(p.method ?? '') ?? activeProvider();
  if (!provider.isConfigured()) throw new HttpError(503, 'PAYMENTS_NOT_CONFIGURED', 'Platby zatím nejsou nastaveny. Kontaktujte správce platformy.');
  let checkout;
  try {
    checkout = await provider.checkout(p as PaymentWithId, req.tenant!);
  } catch (e) {
    throw new HttpError(502, 'GATEWAY_FAILED', `Platební bránu se nepodařilo otevřít (${e instanceof Error ? e.message : 'chyba'}). Zkuste to prosím znovu.`);
  }
  if (checkout.kind === 'redirect' && checkout.providerRef) await col.payments().updateOne({ _id: p._id }, { $set: { providerRef: checkout.providerRef, method: provider.id } });
  await audit(req.actor!, 'payment.checkout', { tenantId: req.tenant!._id, target: String(p._id), detail: { provider: provider.id } });
  const qr = checkout.kind === 'bank_transfer' ? await QRCode.toDataURL(checkout.spayd, { margin: 1, width: 240, errorCorrectionLevel: 'M' }) : null;
  res.json({ checkout, qr });
});

/** Po návratu z brány: ověří stav přímo u brány (pro případ, že notifikace ještě nedorazila). */
companyBillingRouter.post('/subscription/payments/:id/refresh', requirePerm('settings:view'), async (req, res) => {
  const p = await req.scope!.findOne<Payment>('payments', { _id: oidParam(req.params.id as string) });
  if (!p) throw notFound('Platba nenalezena');
  if (p.status !== 'unpaid' || !p.providerRef) return res.json({ status: p.status });
  const provider = getProvider(p.method ?? '');
  if (!provider?.checkStatus) return res.json({ status: p.status });
  const r = await provider.checkStatus(p.providerRef).catch(() => null);
  if (r?.status === 'paid' && r.paymentId === String(p._id)) await settlePayment(p._id!, r.providerRef, r.amountCents);
  res.json({ status: (await col.payments().findOne({ _id: p._id }))!.status });
});

/** SUPERADMIN: stav platební brány a ruční spuštění obnovy. */
export const adminPaymentsRouter = Router();
adminPaymentsRouter.use(requireAdmin());

adminPaymentsRouter.get('/provider', (_req, res) => {
  res.json({ ...providerStatus(), renewalLeadDays: renewalLeadDays() });
});

adminPaymentsRouter.post('/renewal/run', requireAdmin({ role: 'superadmin' }), async (req, res) => {
  const r = await runAutoRenewal();
  await audit(req.actor!, 'payment.renewal_run_manual', { ip: req.ip, detail: r });
  res.json(r);
});

/**
 * Notifikace platební brány. Ověření zajišťuje adaptér (podpis), proto je endpoint
 * mimo CSRF ochranu i přihlášení a čte surové tělo požadavku.
 */
export async function paymentWebhookHandler(req: Request, res: Response) {
  const provider = getProvider(req.params.provider as string);
  if (!provider?.parseWebhook) throw notFound('Neznámý poskytovatel plateb');
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
  const query = Object.fromEntries(Object.entries(req.query).map(([k, v]) => [k, String(v)]));
  let result;
  try {
    result = await provider.parseWebhook(raw, req.headers, query);
  } catch {
    throw new HttpError(502, 'GATEWAY_UNAVAILABLE', 'Stav platby nelze ověřit, zkuste to později');
  }
  if (!result) {
    await recordEvent({ type: 'alert', message: `Neplatná notifikace platební brány ${provider.id}`, path: req.path });
    throw new HttpError(401, 'INVALID_SIGNATURE', 'Neplatný podpis notifikace');
  }
  if (!ObjectId.isValid(result.paymentId)) throw badRequest('INVALID_PAYMENT', 'Neplatné ID platby');
  const payment = await col.payments().findOne({ _id: new ObjectId(result.paymentId) });
  if (!payment || (payment.method && payment.method !== provider.id)) throw notFound('Platba nenalezena');
  if (result.status === 'paid') {
    const r = await settlePayment(payment._id, result.providerRef, result.amountCents);
    await audit(systemActor, 'payment.webhook', { tenantId: payment.tenantId, target: result.paymentId, detail: { provider: provider.id, status: result.status, already: 'already' in r ? r.already : false } });
    return res.json({ ok: r.ok });
  }
  await audit(systemActor, 'payment.webhook', { tenantId: payment.tenantId, target: result.paymentId, detail: { provider: provider.id, status: result.status } });
  res.json({ ok: true });
}
