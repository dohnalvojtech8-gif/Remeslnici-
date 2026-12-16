import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { col } from '../db.js';
import { audit } from '../lib/audit.js';
import { getDummyHash, randomToken, tokenHash } from '../lib/crypto.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { sendTemplate } from '../lib/mailer.js';
import { parse, zEmail } from '../lib/validate.js';
import { oid, requireAdmin } from '../middleware/auth.js';
import { publicAdmin } from './adminAuth.js';

/** Správa administrátorských účtů – pouze role superadmin. */
export const adminsRouter = Router();
adminsRouter.use(requireAdmin({ role: 'superadmin' }));

adminsRouter.get('/', async (_req, res) => {
  const admins = await col.admins().find().sort({ createdAt: 1 }).toArray();
  res.json({ items: admins.map(publicAdmin) });
});

/**
 * Vytvoření administrátora: účet dostane náhodné nepoužitelné heslo a e-mail
 * s jednorázovým odkazem na nastavení hesla (platnost 72 h).
 */
adminsRouter.post('/', async (req, res) => {
  const body = parse(z.object({ email: zEmail, name: z.string().trim().min(2).max(120), role: z.enum(['superadmin', 'admin']) }), req.body);
  if (await col.admins().findOne({ email: body.email })) throw conflict('EMAIL_EXISTS', 'Administrátor s tímto e-mailem již existuje');
  const now = new Date();
  const { insertedId } = await col.admins().insertOne({
    ...body,
    passwordHash: await getDummyHash(),
    totpEnabled: false,
    failedLogins: 0,
    active: true,
    createdAt: now,
  });
  const token = randomToken(32);
  await col.passwordResets().insertOne({
    kind: 'admin',
    subjectId: insertedId,
    tokenHash: tokenHash(token),
    createdAt: now,
    expiresAt: new Date(Date.now() + 72 * 3600_000),
  });
  const mail = await sendTemplate('password_reset', body.email, {
    name: body.name,
    resetUrl: `${config.appUrl}/admin/obnova-hesla#token=${token}`,
    validMinutes: 72 * 60,
  });
  await audit(req.actor!, 'admin.created', { target: insertedId.toHexString(), ip: req.ip, detail: { email: body.email, role: body.role } });
  const admin = await col.admins().findOne({ _id: insertedId });
  res.status(201).json({ admin: publicAdmin(admin!), invitationEmail: mail.status });
});

adminsRouter.patch('/:id', async (req, res) => {
  const id = oid(req.params.id as string);
  const body = parse(z.object({ active: z.boolean().optional(), role: z.enum(['superadmin', 'admin']).optional(), reset2fa: z.boolean().optional() }), req.body);
  if (id.equals(req.admin!._id) && (body.active === false || body.role === 'admin')) {
    throw badRequest('SELF_LOCKOUT', 'Nelze deaktivovat ani degradovat vlastní účet');
  }
  const admin = await col.admins().findOne({ _id: id });
  if (!admin) throw notFound();
  const set: Record<string, unknown> = {};
  if (body.active !== undefined) set.active = body.active;
  if (body.role) set.role = body.role;
  if (body.reset2fa) Object.assign(set, { totpEnabled: false, totpSecretEnc: null, totpPendingEnc: null, totpLastStep: null });
  await col.admins().updateOne({ _id: id }, { $set: set });
  if (body.active === false || body.reset2fa) await col.sessions().deleteMany({ kind: 'admin', subjectId: id });
  await audit(req.actor!, 'admin.updated', { target: id.toHexString(), ip: req.ip, detail: body });
  res.json({ admin: publicAdmin((await col.admins().findOne({ _id: id }))!) });
});
