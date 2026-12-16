import { Router } from 'express';
import * as OTPAuth from 'otpauth';
import QRCode from 'qrcode';
import { z } from 'zod';
import { config } from '../config.js';
import { col } from '../db.js';
import { audit } from '../lib/audit.js';
import { encrypt, hashPassword, randomToken, tokenHash, verifyPassword } from '../lib/crypto.js';
import { badRequest, HttpError, unauthorized } from '../lib/errors.js';
import { checkCredentials, recordLoginSuccess, verifyTotp, buildTotp } from '../lib/login.js';
import { sendTemplate } from '../lib/mailer.js';
import { parse, zEmail, zPassword } from '../lib/validate.js';
import { createSession, destroySession, requireAdmin, requireAdminMfaPending } from '../middleware/auth.js';
import { DEFAULT_DASHBOARD, WIDGET_IDS } from './dashboard.js';
import type { Admin } from '../types.js';

export const adminAuthRouter = Router();

export function publicAdmin(a: Admin) {
  return {
    id: a._id!.toHexString(),
    email: a.email,
    name: a.name,
    role: a.role,
    totpEnabled: a.totpEnabled,
    lastLoginAt: a.lastLoginAt ?? null,
    createdAt: a.createdAt,
    active: a.active,
    mfaSetupRequired: config.requireAdmin2fa && !a.totpEnabled,
  };
}

adminAuthRouter.post('/login', async (req, res) => {
  const body = parse(z.object({ email: zEmail, password: z.string().min(1).max(200) }), req.body);
  const admin = await checkCredentials<Admin>(col.admins(), 'admin', body.email, body.password, req);
  if (admin.totpEnabled) {
    await createSession(res, req, 'admin', admin._id, { mfaPending: true });
    return res.json({ mfaRequired: true });
  }
  await col.admins().updateOne({ _id: admin._id }, { $set: { lastLoginAt: new Date() } });
  await recordLoginSuccess('admin', admin, req);
  await createSession(res, req, 'admin', admin._id);
  await audit({ kind: 'admin', id: admin._id.toHexString(), email: admin.email }, 'admin.login', { ip: req.ip });
  res.json({ mfaRequired: false, admin: publicAdmin(admin) });
});

adminAuthRouter.post('/login/mfa', requireAdminMfaPending, async (req, res) => {
  const { code } = parse(z.object({ code: z.string().trim() }), req.body);
  const s = req.session!;
  const admin = await col.admins().findOne({ _id: s.subjectId, active: true });
  if (!admin || !admin.totpSecretEnc) throw unauthorized();
  // Pokusy o druhý faktor se počítají do stejného limitu jako hesla.
  if (admin.lockedUntil && admin.lockedUntil > new Date()) throw new HttpError(423, 'ACCOUNT_LOCKED', 'Účet je dočasně uzamčen');
  const step = verifyTotp(admin.totpSecretEnc, admin.email, code, admin.totpLastStep);
  if (step === null) {
    const failed = (admin.failedLogins ?? 0) + 1;
    await col.admins().updateOne(
      { _id: admin._id },
      { $set: failed >= 5 ? { failedLogins: 0, lockedUntil: new Date(Date.now() + 15 * 60_000) } : { failedLogins: failed } },
    );
    await col.loginEvents().insertOne({ kind: 'admin', subjectId: admin._id, email: admin.email, success: false, reason: 'bad_totp', ip: req.ip, at: new Date() });
    if (failed >= 5) await col.sessions().deleteOne({ _id: s._id });
    throw new HttpError(401, 'INVALID_MFA', 'Neplatný ověřovací kód');
  }
  await col.sessions().deleteOne({ _id: s._id });
  await col.admins().updateOne({ _id: admin._id }, { $set: { lastLoginAt: new Date(), totpLastStep: step, failedLogins: 0 } });
  await recordLoginSuccess('admin', { _id: admin._id!, email: admin.email }, req);
  await createSession(res, req, 'admin', admin._id!);
  await audit({ kind: 'admin', id: admin._id!.toHexString(), email: admin.email }, 'admin.login', { ip: req.ip, detail: { mfa: true } });
  res.json({ admin: publicAdmin(admin) });
});

adminAuthRouter.post('/logout', async (req, res) => {
  await destroySession(req, res, 'admin');
  res.json({ ok: true });
});

adminAuthRouter.get('/me', requireAdmin({ allowWithout2fa: true }), async (req, res) => {
  res.json({ admin: publicAdmin(req.admin!) });
});

/** Krok 1 nastavení 2FA: vygeneruje tajemství a QR kód pro aplikaci autentizátoru. */
adminAuthRouter.post('/2fa/setup', requireAdmin({ allowWithout2fa: true }), async (req, res) => {
  const admin = req.admin!;
  if (admin.totpEnabled) throw badRequest('MFA_ALREADY_ENABLED', '2FA je již zapnuté');
  const secret = new OTPAuth.Secret({ size: 20 }).base32;
  await col.admins().updateOne({ _id: admin._id }, { $set: { totpPendingEnc: encrypt(secret) } });
  const uri = buildTotp(secret, admin.email).toString();
  res.json({ secret, otpauthUrl: uri, qrDataUrl: await QRCode.toDataURL(uri, { margin: 1, width: 220 }) });
});

/** Krok 2: potvrzení kódem z aplikace – teprve poté je 2FA aktivní. */
adminAuthRouter.post('/2fa/enable', requireAdmin({ allowWithout2fa: true }), async (req, res) => {
  const { code } = parse(z.object({ code: z.string().trim() }), req.body);
  const admin = req.admin!;
  if (!admin.totpPendingEnc) throw badRequest('MFA_NOT_STARTED', 'Nejprve spusťte nastavení 2FA');
  const step = verifyTotp(admin.totpPendingEnc, admin.email, code);
  if (step === null) throw badRequest('INVALID_MFA', 'Neplatný ověřovací kód');
  await col.admins().updateOne(
    { _id: admin._id },
    { $set: { totpSecretEnc: admin.totpPendingEnc, totpPendingEnc: null, totpEnabled: true, totpLastStep: step } },
  );
  await audit(req.actor!, 'admin.2fa_enabled', { target: admin._id.toHexString(), ip: req.ip });
  res.json({ ok: true });
});

adminAuthRouter.post('/password', requireAdmin({ allowWithout2fa: true }), async (req, res) => {
  const body = parse(z.object({ currentPassword: z.string(), newPassword: zPassword }), req.body);
  const admin = req.admin!;
  if (!(await verifyPassword(body.currentPassword, admin.passwordHash))) throw badRequest('INVALID_PASSWORD', 'Současné heslo není správné');
  await col.admins().updateOne({ _id: admin._id }, { $set: { passwordHash: await hashPassword(body.newPassword) } });
  // Odhlásit ostatní relace.
  await col.sessions().deleteMany({ kind: 'admin', subjectId: admin._id, _id: { $ne: req.session!._id } });
  await audit(req.actor!, 'admin.password_changed', { target: admin._id.toHexString(), ip: req.ip });
  res.json({ ok: true });
});

const RESET_MINUTES = 60;

/** Bezpečné obnovení hesla: odpověď je vždy stejná (žádná enumerace účtů). */
adminAuthRouter.post('/password-reset/request', async (req, res) => {
  const { email } = parse(z.object({ email: zEmail }), req.body);
  const admin = await col.admins().findOne({ email, active: true });
  if (admin) {
    const token = randomToken(32);
    await col.passwordResets().insertOne({
      kind: 'admin',
      subjectId: admin._id!,
      tokenHash: tokenHash(token),
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + RESET_MINUTES * 60_000),
    });
    await sendTemplate('password_reset', admin.email, {
      name: admin.name,
      resetUrl: `${config.appUrl}/admin/obnova-hesla#token=${token}`,
      validMinutes: RESET_MINUTES,
    });
    await audit({ kind: 'admin', id: admin._id!.toHexString(), email: admin.email }, 'admin.password_reset_requested', { ip: req.ip });
  }
  res.json({ ok: true });
});

adminAuthRouter.post('/password-reset/confirm', async (req, res) => {
  const body = parse(z.object({ token: z.string().min(20).max(200), newPassword: zPassword }), req.body);
  const reset = await col.passwordResets().findOneAndUpdate(
    { tokenHash: tokenHash(body.token), kind: 'admin', usedAt: null, expiresAt: { $gt: new Date() } },
    { $set: { usedAt: new Date() } },
  );
  if (!reset) throw badRequest('INVALID_TOKEN', 'Odkaz pro obnovení hesla je neplatný nebo vypršel');
  await col.admins().updateOne(
    { _id: reset.subjectId },
    { $set: { passwordHash: await hashPassword(body.newPassword), failedLogins: 0, lockedUntil: null } },
  );
  await col.sessions().deleteMany({ kind: 'admin', subjectId: reset.subjectId });
  const admin = await col.admins().findOne({ _id: reset.subjectId });
  if (admin) await audit({ kind: 'admin', id: admin._id!.toHexString(), email: admin.email }, 'admin.password_reset', { ip: req.ip });
  res.json({ ok: true });
});

adminAuthRouter.get('/dashboard-layout', requireAdmin(), async (req, res) => {
  res.json(req.admin!.dashboard ?? DEFAULT_DASHBOARD);
});

adminAuthRouter.put('/dashboard-layout', requireAdmin(), async (req, res) => {
  const layout = parse(
    z.object({
      widgets: z
        .array(z.object({ id: z.enum(WIDGET_IDS), size: z.enum(['S', 'M', 'L']), hidden: z.boolean().optional() }))
        .max(WIDGET_IDS.length)
        .refine((w) => new Set(w.map((x) => x.id)).size === w.length, 'Duplicitní widget'),
      periodDays: z.number().int().min(1).max(365),
    }),
    req.body,
  );
  await col.admins().updateOne({ _id: req.admin!._id }, { $set: { dashboard: layout } });
  res.json(layout);
});
