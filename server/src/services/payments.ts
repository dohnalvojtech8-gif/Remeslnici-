import crypto from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import type { ObjectId } from '../lib/docstore.js';
import { config } from '../config.js';
import { col } from '../db.js';
import { audit, systemActor } from '../lib/audit.js';
import { sendTemplate } from '../lib/mailer.js';
import type { Payment, Subscription, Tenant } from '../types.js';
import { gopayProvider } from './gopay.js';
import { addDays, addMonths, fmtDate, fmtMoney, markPaymentPaid, tenantVars } from './tenantService.js';

/**
 * Platební brána jako oddělený adaptér.
 *
 * Zbytek systému zná jen rozhraní PaymentProvider. Konkrétní poskytovatel
 * (GoPay, Comgate, Stripe…) se doplní jako další implementace a zapne se
 * proměnnou PAYMENT_PROVIDER – nic jiného se měnit nemusí.
 * Výchozí a vždy dostupný je „bankovní převod“ s QR platbou (SPAYD).
 */

export type PaymentWithId = Payment & { _id: ObjectId };

export type Checkout =
  | { kind: 'redirect'; provider: string; url: string; providerRef?: string }
  | {
      kind: 'bank_transfer';
      provider: 'bank_transfer';
      iban: string;
      accountName: string;
      amount: number;
      currency: 'CZK';
      variableSymbol: string;
      message: string;
      /** Řetězec pro QR platbu podle standardu ČBA (Short Payment Descriptor). */
      spayd: string;
    };

export interface WebhookResult {
  paymentId: string;
  status: 'paid' | 'failed' | 'pending';
  providerRef?: string;
  /** Uhrazená částka v haléřích (kontrola proti platbě). */
  amountCents?: number;
}

export interface PaymentProvider {
  id: string;
  label: string;
  /** Je poskytovatel nastaven (přístupy v proměnných prostředí)? */
  isConfigured(): boolean;
  /** Připraví úhradu – přesměrování na bránu nebo údaje k převodu. */
  checkout(payment: PaymentWithId, tenant: Tenant): Promise<Checkout>;
  /** Ověří podpis notifikace brány a vrátí výsledek. null = neplatná notifikace. */
  parseWebhook?(rawBody: Buffer, headers: IncomingHttpHeaders, query: Record<string, string>): Promise<WebhookResult | null>;
  /** Zjištění stavu platby přímo u brány (návrat zákazníka z brány). */
  checkStatus?(providerRef: string): Promise<WebhookResult | null>;
}

// ---------------------------------------------------------------- bankovní převod

export function normalizeIban(iban: string) {
  return iban.replace(/\s+/g, '').toUpperCase();
}

/** Kontrola IBAN (mod 97). */
export function isValidIban(iban: string) {
  const s = normalizeIban(iban);
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(s)) return false;
  const moved = s.slice(4) + s.slice(0, 4);
  const digits = moved.replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let rem = 0;
  for (const ch of digits) rem = (rem * 10 + Number(ch)) % 97;
  return rem === 1;
}

function spaydText(s: string, max: number) {
  // Hvězdička je oddělovač – nesmí být v hodnotě; diakritiku banky často nezobrazí.
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\*/g, ' ')
    .slice(0, max);
}

export function buildSpayd(p: { iban: string; amount: number; variableSymbol: string; message: string; recipient?: string; dueDate?: Date }) {
  const parts = ['SPD', '1.0', `ACC:${normalizeIban(p.iban)}`, `AM:${p.amount.toFixed(2)}`, 'CC:CZK', `X-VS:${p.variableSymbol}`, `MSG:${spaydText(p.message, 60)}`];
  if (p.recipient) parts.push(`RN:${spaydText(p.recipient, 35)}`);
  if (p.dueDate) parts.push(`DT:${p.dueDate.toISOString().slice(0, 10).replace(/-/g, '')}`);
  return parts.join('*');
}

export const bankTransferProvider: PaymentProvider = {
  id: 'bank_transfer',
  label: 'Bankovní převod (QR platba)',
  isConfigured: () => isValidIban(process.env.PLATFORM_IBAN ?? ''),
  async checkout(p, tenant) {
    const iban = normalizeIban(process.env.PLATFORM_IBAN ?? '');
    const accountName = process.env.PLATFORM_ACCOUNT_NAME ?? 'Řemeslníci';
    const variableSymbol = p.variableSymbol ?? '';
    const message = `Predplatne ${tenant._id}`;
    return {
      kind: 'bank_transfer',
      provider: 'bank_transfer',
      iban,
      accountName,
      amount: p.amount,
      currency: 'CZK',
      variableSymbol,
      message,
      spayd: buildSpayd({ iban, amount: p.amount, variableSymbol, message, recipient: accountName, dueDate: p.dueDate }),
    };
  },
  // Převody se párují ručně (SUPERADMIN → „Označit jako zaplacené“) nebo budoucím napojením na banku.
};

// ---------------------------------------------------------------- registr

const providers = new Map<string, PaymentProvider>([[bankTransferProvider.id, bankTransferProvider], [gopayProvider.id, gopayProvider]]);

/** Registrace dalšího poskytovatele (napojení konkrétní brány, testy). */
export function registerProvider(p: PaymentProvider) {
  providers.set(p.id, p);
}
export function unregisterProvider(id: string) {
  if (id !== bankTransferProvider.id) providers.delete(id);
}
export function getProvider(id: string) {
  return providers.get(id) ?? null;
}
export function activeProviderId() {
  return process.env.PAYMENT_PROVIDER || bankTransferProvider.id;
}
export function activeProvider(): PaymentProvider {
  return providers.get(activeProviderId()) ?? bankTransferProvider;
}
export function providerStatus() {
  return {
    active: activeProvider().id,
    requested: activeProviderId(),
    providers: [...providers.values()].map((p) => ({ id: p.id, label: p.label, configured: p.isConfigured(), webhook: !!p.parseWebhook })),
  };
}

// ---------------------------------------------------------------- variabilní symbol

/** Jedinečný 10místný variabilní symbol (RRMM + 6 náhodných číslic). */
export async function newVariableSymbol(now = new Date()) {
  const prefix = `${String(now.getUTCFullYear()).slice(2)}${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  for (let i = 0; i < 8; i++) {
    const vs = prefix + String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    if (!(await col.payments().findOne({ variableSymbol: vs }, { projection: { _id: 1 } }))) return vs;
  }
  throw new Error('Nepodařilo se vytvořit variabilní symbol');
}

// ---------------------------------------------------------------- vyrovnání platby

/**
 * Označí platbu jako uhrazenou (z notifikace brány). Idempotentní – opakovaná
 * notifikace stejné platby nic nezmění. Obnovovací platba prodlouží předplatné.
 */
export async function settlePayment(paymentId: ObjectId, providerRef?: string, amountCents?: number) {
  const p = await col.payments().findOne({ _id: paymentId });
  if (!p) return { ok: false as const, reason: 'NOT_FOUND' };
  if (amountCents != null && amountCents !== Math.round(p.amount * 100)) return { ok: false as const, reason: 'AMOUNT_MISMATCH' };
  if (p.status === 'paid') return { ok: true as const, already: true };
  if (p.status === 'cancelled') return { ok: false as const, reason: 'CANCELLED' };
  if (providerRef) await col.payments().updateOne({ _id: paymentId }, { $set: { providerRef } });
  await markPaymentPaid(p.tenantId, paymentId, systemActor);
  return { ok: true as const, already: false };
}

// ---------------------------------------------------------------- automatická obnova

export function renewalAmount(sub: Subscription, at: Date) {
  const p = sub.pricing;
  const inPrice = (!p.priceValidFrom || p.priceValidFrom <= at) && (!p.priceValidTo || p.priceValidTo >= at);
  if (!inPrice) return null;
  const base = sub.billingPeriod === 'yearly' ? p.yearlyPrice : p.monthlyPrice;
  return Math.round(base * (1 - (p.discountPercent ?? 0) / 100) * 100) / 100;
}

export function renewalLeadDays() {
  const n = Number(process.env.RENEWAL_LEAD_DAYS ?? 14);
  return Number.isFinite(n) && n >= 1 && n <= 60 ? n : 14;
}

/**
 * Pro pronájmy s automatickou obnovou vystaví X dní před expirací platbu za další
 * období a pošle firmě pokyny k úhradě. Po zaplacení se předplatné prodlouží samo.
 * Idempotence: jedna obnovovací platba na tenant a začátek období.
 */
export async function runAutoRenewal(now = new Date()) {
  const lead = renewalLeadDays();
  const subs = await col.subscriptions().find({ autoRenew: true, expiresAt: { $gt: addDays(now, -1), $lte: addDays(now, lead) } }).toArray();
  if (!subs.length) return { created: 0, skipped: 0 };
  const tenants = await col.tenants().find({ _id: { $in: subs.map((s) => s.tenantId) }, status: { $in: ['active', 'expired'] } }).toArray();
  const tm = new Map(tenants.map((t) => [t._id, t]));
  let created = 0;
  let skipped = 0;
  for (const sub of subs) {
    const tenant = tm.get(sub.tenantId);
    if (!tenant) continue;
    const periodFrom = sub.expiresAt;
    const exists = await col.payments().findOne({ tenantId: sub.tenantId, kind: 'renewal', periodFrom });
    if (exists) {
      skipped++;
      continue;
    }
    const amount = renewalAmount(sub, periodFrom);
    if (!amount || amount <= 0) {
      skipped++;
      continue;
    }
    const periodTo = addMonths(periodFrom, sub.billingPeriod === 'yearly' ? 12 : 1);
    const provider = activeProvider();
    const doc: Payment = {
      tenantId: sub.tenantId,
      amount,
      currency: 'CZK',
      periodFrom,
      periodTo,
      dueDate: periodFrom,
      status: 'unpaid',
      paidAt: null,
      method: provider.id,
      kind: 'renewal',
      variableSymbol: await newVariableSymbol(now),
      reference: '',
      note: 'Automatická obnova předplatného',
      createdAt: now,
      createdBy: 'system',
    };
    doc.reference = doc.variableSymbol;
    let insertedId: ObjectId;
    try {
      ({ insertedId } = await col.payments().insertOne(doc));
    } catch (e) {
      // Souběh dvou instancí – unikátní index zabrání dvojí platbě.
      if ((e as { code?: number }).code === 11000) {
        skipped++;
        continue;
      }
      throw e;
    }
    created++;
    await audit(systemActor, 'payment.renewal_issued', { tenantId: tenant._id, target: insertedId.toHexString(), detail: { amount, periodFrom, periodTo } });
    await sendTemplate(
      'renewal_payment',
      tenant.email,
      {
        ...(await tenantVars(tenant, sub)),
        amount: fmtMoney(amount),
        dueDate: fmtDate(periodFrom),
        periodTo: fmtDate(periodTo),
        variableSymbol: doc.variableSymbol ?? '',
        paymentUrl: `${config.appUrl}/firma/predplatne`,
      },
      { tenantId: tenant._id, idempotencyKey: `renewal:${insertedId.toHexString()}` },
    );
  }
  return { created, skipped };
}
