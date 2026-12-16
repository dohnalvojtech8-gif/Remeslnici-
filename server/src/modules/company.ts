import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { col } from '../db.js';
import { audit } from '../lib/audit.js';
import { hashPassword, randomToken, tokenHash } from '../lib/crypto.js';
import { badRequest, HttpError } from '../lib/errors.js';
import { checkCredentials, recordLoginSuccess } from '../lib/login.js';
import { sendTemplate } from '../lib/mailer.js';
import { parse, zEmail, zPassword } from '../lib/validate.js';
import { createSession, destroySession, tenantBlockedMessage } from '../middleware/auth.js';
import { effectivePermissions, requirePerm } from '../lib/permissions.js';
import { companyConfig, navFor } from './companyTeam.js';
import type { TenantUser } from '../types.js';

/** Přihlášení uživatelů firem (majitel; v Etapě 2 i zaměstnanci). */
export const userAuthRouter = Router();

userAuthRouter.post('/login', async (req, res) => {
  const body = parse(z.object({ email: zEmail, password: z.string().min(1).max(200) }), req.body);
  const user = await checkCredentials<TenantUser>(col.users(), 'user', body.email, body.password, req);
  const tenant = await col.tenants().findOne({ _id: user.tenantId });
  if (!tenant || tenant.status !== 'active') {
    await col.loginEvents().insertOne({ kind: 'user', subjectId: user._id, tenantId: user.tenantId, email: user.email ?? '', success: false, reason: `tenant_${tenant?.status}`, ip: req.ip, at: new Date() });
    throw new HttpError(403, `TENANT_${(tenant?.status ?? 'missing').toUpperCase()}`, tenantBlockedMessage(tenant?.status ?? 'terminated'));
  }
  await col.users().updateOne({ _id: user._id }, { $set: { lastLoginAt: new Date() } });
  await recordLoginSuccess('user', user, req);
  await createSession(res, req, 'user', user._id, { tenantId: user.tenantId });
  res.json({ ok: true });
});

userAuthRouter.post('/logout', async (req, res) => {
  await destroySession(req, res, 'user');
  res.json({ ok: true });
});

const RESET_MINUTES = 60;
userAuthRouter.post('/password-reset/request', async (req, res) => {
  const { email } = parse(z.object({ email: zEmail }), req.body);
  const user = await col.users().findOne({ email, active: true });
  if (user) {
    const token = randomToken(32);
    await col.passwordResets().insertOne({ kind: 'user', subjectId: user._id!, tokenHash: tokenHash(token), createdAt: new Date(), expiresAt: new Date(Date.now() + RESET_MINUTES * 60_000) });
    await sendTemplate('password_reset', user.email!, { name: user.firstName, resetUrl: `${config.appUrl}/firma/obnova-hesla#token=${token}`, validMinutes: RESET_MINUTES }, { tenantId: user.tenantId });
  }
  res.json({ ok: true });
});

userAuthRouter.post('/password-reset/confirm', async (req, res) => {
  const b = parse(z.object({ token: z.string().min(20).max(200), newPassword: zPassword }), req.body);
  const reset = await col.passwordResets().findOneAndUpdate(
    { tokenHash: tokenHash(b.token), kind: 'user', usedAt: null, expiresAt: { $gt: new Date() } },
    { $set: { usedAt: new Date() } },
  );
  if (!reset) throw badRequest('INVALID_TOKEN', 'Odkaz pro obnovení hesla je neplatný nebo vypršel');
  await col.users().updateOne({ _id: reset.subjectId }, { $set: { passwordHash: await hashPassword(b.newPassword), failedLogins: 0, lockedUntil: null, passwordChangedAt: new Date() } });
  await col.sessions().deleteMany({ kind: 'user', subjectId: reset.subjectId });
  const u = await col.users().findOne({ _id: reset.subjectId });
  if (u) await audit({ kind: 'user', id: u._id!.toHexString(), email: u.email ?? '', tenantId: u.tenantId }, 'user.password_reset', { tenantId: u.tenantId, ip: req.ip });
  res.json({ ok: true });
});

/**
 * Firemní API. Všechny dotazy jdou přes req.scope (tenantScope),
 * takže uživatel nikdy nedosáhne na data jiné firmy – ani podvrženým ID.
 */
export const companyRouter = Router();

companyRouter.get('/me', async (req, res) => {
  const t = req.tenant!;
  const u = req.user!;
  const sub = await col.subscriptions().findOne({ tenantId: t._id });
  res.json({
    user: { id: u._id.toHexString(), email: u.email, firstName: u.firstName, lastName: u.lastName, role: u.role, roleName: req.role!.name, photoUrl: u.photoUrl ?? null },
    tenant: { tenantId: t._id, companyName: t.companyName, branding: t.branding, modules: req.effectiveModules, status: t.status, activatedAt: t.activatedAt },
    permissions: effectivePermissions(req),
    projectScope: u.role === 'owner' ? 'all' : req.role!.projectScope,
    nav: navFor(req, companyConfig(req)),
    config: companyConfig(req),
    subscription: sub ? { planCode: sub.planCode, expiresAt: sub.expiresAt, billingPeriod: sub.billingPeriod } : null,
    employeeAppUrl: config.employeeAppUrl,
    unreadNotifications: await req.scope!.count('notifications', { userId: u._id, readAt: null }),
  });
});

companyRouter.get('/users', requirePerm('employees:view'), async (req, res) => {
  const users = await req.scope!.find<TenantUser>('users', {}).project({ passwordHash: 0, failedLogins: 0, lockedUntil: 0 }).toArray();
  res.json({ items: users });
});

companyRouter.get('/users/:id', requirePerm('employees:view'), async (req, res) => {
  const { ObjectId } = await import('../lib/docstore.js');
  const id = req.params.id as string;
  if (!ObjectId.isValid(id)) throw badRequest('INVALID_ID', 'Neplatné ID');
  const user = await req.scope!.findOne<TenantUser>('users', { _id: new ObjectId(id) });
  if (!user) throw new HttpError(404, 'NOT_FOUND', 'Nenalezeno');
  const { passwordHash, ...rest } = user;
  void passwordHash;
  res.json(rest);
});
