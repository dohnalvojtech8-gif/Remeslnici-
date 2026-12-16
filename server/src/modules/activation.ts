import { Router, type Request } from 'express';
import { DuplicateKeyError } from '../lib/docstore.js';
import { z } from 'zod';
import { config } from '../config.js';
import { col } from '../db.js';
import { audit } from '../lib/audit.js';
import { hashPassword, randomDigits, safeEqual, tokenHash } from '../lib/crypto.js';
import { badRequest, HttpError } from '../lib/errors.js';
import { appendHistory } from '../lib/history.js';
import { recordLoginSuccess } from '../lib/login.js';
import { ensureTenantRoles } from '../lib/permissions.js';
import { sendTemplate } from '../lib/mailer.js';
import { parse, zEmail, zPassword } from '../lib/validate.js';
import { createSession } from '../middleware/auth.js';
import { normalizeLicenseKey, tenantVars } from '../services/tenantService.js';
import type { ActivationEventType, License, Tenant } from '../types.js';

export const activationRouter = Router();

const CODE_MINUTES = 15;
const MAX_CODE_ATTEMPTS = 5;

function maskEmail(email: string) {
  const [user, domain] = email.split('@');
  return `${user.slice(0, 2)}${'•'.repeat(Math.max(1, user.length - 2))}@${domain}`;
}

async function event(req: Request, type: ActivationEventType, opts: { tenantId?: string; licenseId?: string; reason?: string } = {}) {
  await col.activationEvents().insertOne({
    type,
    tenantId: opts.tenantId ?? null,
    licenseId: opts.licenseId ?? null,
    reason: opts.reason,
    ip: req.ip,
    userAgent: req.get('user-agent')?.slice(0, 300),
    at: new Date(),
  });
}

/** Ověří licenci a platnost pronájmu. Chyby jsou záměrně obecné (žádné prozrazení stavu cizích klíčů). */
async function validateKey(req: Request, rawKey: string): Promise<{ license: License; tenant: Tenant }> {
  const key = normalizeLicenseKey(rawKey);
  const invalid = new HttpError(400, 'INVALID_LICENSE', 'Aktivační klíč je neplatný nebo již byl použit');
  if (!key) {
    await event(req, 'verify_failed', { reason: 'format' });
    throw invalid;
  }
  const license = await col.licenses().findOne({ keyHash: tokenHash(key) });
  if (!license || license.status !== 'issued') {
    await event(req, 'verify_failed', { tenantId: license?.tenantId, licenseId: license?._id, reason: license ? `status_${license.status}` : 'unknown' });
    throw invalid;
  }
  const tenant = await col.tenants().findOne({ _id: license.tenantId });
  const sub = await col.subscriptions().findOne({ tenantId: license.tenantId });
  if (!tenant || tenant.status !== 'pending_activation') {
    await event(req, 'rejected', { tenantId: license.tenantId, licenseId: license._id, reason: `tenant_${tenant?.status ?? 'missing'}` });
    throw new HttpError(403, 'TENANT_NOT_ACTIVATABLE', 'Pronájem nelze aktivovat. Kontaktujte provozovatele platformy.');
  }
  if (!sub || sub.expiresAt <= new Date()) {
    await event(req, 'rejected', { tenantId: tenant._id, licenseId: license._id, reason: 'subscription_expired' });
    throw new HttpError(403, 'SUBSCRIPTION_EXPIRED', 'Předplatné pronájmu vypršelo. Kontaktujte provozovatele platformy.');
  }
  return { license, tenant };
}

/** Krok 1–4: ověření licence, platnosti pronájmu a odeslání ověřovacího kódu na e-mail firmy. */
activationRouter.post('/verify', async (req, res) => {
  const { key } = parse(z.object({ key: z.string().max(100) }), req.body);
  const { license, tenant } = await validateKey(req, key);
  await event(req, 'verify_ok', { tenantId: tenant._id, licenseId: license._id });
  const code = randomDigits(6);
  const { insertedId } = await col.activationChallenges().insertOne({
    licenseId: license._id,
    tenantId: tenant._id,
    codeHash: tokenHash(`${license._id}:${code}`),
    attempts: 0,
    expiresAt: new Date(Date.now() + CODE_MINUTES * 60_000),
    usedAt: null,
    createdAt: new Date(),
  });
  const mail = await sendTemplate('activation_code', tenant.email, { companyName: tenant.companyName, code, validMinutes: CODE_MINUTES }, { tenantId: tenant._id });
  await event(req, 'code_sent', { tenantId: tenant._id, licenseId: license._id, reason: mail.status });
  res.json({
    challengeId: insertedId.toHexString(),
    companyName: tenant.companyName,
    contactName: tenant.contactName,
    emailMasked: maskEmail(tenant.email),
  });
});

/**
 * Krok 5–8: ověření kódu, vytvoření majitelského účtu, aktivace prostředí.
 * Jednorázovost klíče zajišťuje atomická změna stavu licence issued → activated.
 */
activationRouter.post('/complete', async (req, res) => {
  const b = parse(
    z.object({
      key: z.string().max(100),
      challengeId: z.string().regex(/^[a-f0-9]{24}$/),
      code: z.string().trim().regex(/^\d{6}$/, 'Kód má 6 číslic'),
      email: zEmail,
      firstName: z.string().trim().min(1).max(80),
      lastName: z.string().trim().min(1).max(80),
      password: zPassword,
    }),
    req.body,
  );
  const { license, tenant } = await validateKey(req, b.key);
  if (b.email !== tenant.email) {
    await event(req, 'rejected', { tenantId: tenant._id, licenseId: license._id, reason: 'email_mismatch' });
    throw badRequest('EMAIL_MISMATCH', 'E-mail musí odpovídat kontaktnímu e-mailu pronájmu');
  }
  const { ObjectId } = await import('../lib/docstore.js');
  const challenge = await col.activationChallenges().findOneAndUpdate(
    { _id: new ObjectId(b.challengeId), licenseId: license._id, usedAt: null, expiresAt: { $gt: new Date() }, attempts: { $lt: MAX_CODE_ATTEMPTS } },
    { $inc: { attempts: 1 } },
    { returnDocument: 'after' },
  );
  if (!challenge || !safeEqual(challenge.codeHash, tokenHash(`${license._id}:${b.code}`))) {
    await event(req, 'code_failed', { tenantId: tenant._id, licenseId: license._id });
    throw badRequest('INVALID_CODE', 'Ověřovací kód je neplatný nebo vypršel');
  }
  if (await col.users().findOne({ email: b.email })) throw badRequest('EMAIL_IN_USE', 'Tento e-mail již používá jiný účet');

  // Atomické a jednorázové „spotřebování“ licence.
  const now = new Date();
  const claimed = await col.licenses().findOneAndUpdate(
    { _id: license._id, status: 'issued' },
    { $set: { status: 'activated', activatedAt: now } },
    { returnDocument: 'after' },
  );
  if (!claimed) {
    await event(req, 'verify_failed', { tenantId: tenant._id, licenseId: license._id, reason: 'race_already_used' });
    throw new HttpError(400, 'INVALID_LICENSE', 'Aktivační klíč je neplatný nebo již byl použit');
  }
  let userId;
  try {
    const r = await col.users().insertOne({
      tenantId: tenant._id,
      email: b.email,
      firstName: b.firstName,
      lastName: b.lastName,
      role: 'owner',
      passwordHash: await hashPassword(b.password),
      active: true,
      failedLogins: 0,
      createdAt: now,
      lastLoginAt: now,
    });
    userId = r.insertedId;
  } catch (e) {
    // Kompenzace: licence se vrátí do stavu „vystavena“, aby ji šlo použít znovu.
    await col.licenses().updateOne({ _id: license._id }, { $set: { status: 'issued', activatedAt: null } });
    if (e instanceof DuplicateKeyError && e.code === 11000) throw badRequest('EMAIL_IN_USE', 'Tento e-mail již používá jiný účet');
    throw e;
  }
  await col.licenses().updateOne({ _id: license._id }, { $set: { activatedByUserId: userId } });
  await ensureTenantRoles(tenant._id);
  await col.activationChallenges().updateOne({ _id: challenge._id }, { $set: { usedAt: now } });
  await col.tenants().updateOne({ _id: tenant._id, status: 'pending_activation' }, { $set: { status: 'active', activatedAt: now, updatedAt: now } });
  const actor = { kind: 'user' as const, id: userId.toHexString(), email: b.email, tenantId: tenant._id };
  await appendHistory(tenant._id, 'activated', actor, { licenseId: license._id });
  await event(req, 'activated', { tenantId: tenant._id, licenseId: license._id });
  await audit(actor, 'tenant.activated', { tenantId: tenant._id, target: license._id, ip: req.ip });
  await sendTemplate(
    'activation_confirmed',
    tenant.email,
    { ...(await tenantVars(tenant)), ownerName: `${b.firstName} ${b.lastName}`, loginUrl: `${config.appUrl}/firma/prihlaseni` },
    { tenantId: tenant._id, idempotencyKey: `activation_confirmed:${tenant._id}` },
  );
  await recordLoginSuccess('user', { _id: userId, email: b.email, tenantId: tenant._id }, req);
  await createSession(res, req, 'user', userId, { tenantId: tenant._id });
  res.status(201).json({ tenantId: tenant._id, companyName: tenant.companyName });
});
