import crypto from 'node:crypto';
import * as OTPAuth from 'otpauth';
import request from 'supertest';
import { inject } from 'vitest';
import { createApp } from '../src/app.js';
import { closeDb, col, connectDb } from '../src/db.js';
import { encrypt, hashPassword } from '../src/lib/crypto.js';
import { ensureDefaultTemplates } from '../src/lib/mailer.js';

export const PASSWORD = 'Heslo12345abc';
export type Agent = ReturnType<typeof request.agent>;
let app: ReturnType<typeof createApp>;

export async function setupDb() {
  await connectDb(inject('mongoUri'), `test_${crypto.randomBytes(6).toString('hex')}`);
  await ensureDefaultTemplates();
  app = createApp();
}

export async function teardownDb() {
  const { getDb } = await import('../src/db.js');
  await getDb().dropDatabase();
  await closeDb();
}

/** Agent s cookies a CSRF hlavičkou. */
export function agent(): Agent {
  return request.agent(app);
}
export function h() {
  return { 'X-Requested-With': 'remeslnici' };
}

export function totpFor(secret: string, offsetSteps = 0) {
  const t = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' });
  return t.generate({ timestamp: Date.now() + offsetSteps * 30_000 });
}

/** Založí administrátora se zapnutým 2FA a vrátí přihlášeného agenta. */
export async function loggedInAdmin(role: 'superadmin' | 'admin' = 'superadmin') {
  const email = `admin-${crypto.randomBytes(4).toString('hex')}@test.cz`;
  const secret = new OTPAuth.Secret({ size: 20 }).base32;
  await col.admins().insertOne({
    email,
    name: 'Test Admin',
    role,
    passwordHash: await hashPassword(PASSWORD),
    totpSecretEnc: encrypt(secret),
    totpEnabled: true,
    failedLogins: 0,
    active: true,
    createdAt: new Date(),
  });
  const a = agent();
  const r1 = await a.post('/api/v1/admin/auth/login').set(h()).send({ email, password: PASSWORD });
  if (r1.status !== 200 || !r1.body.mfaRequired) throw new Error('login failed ' + JSON.stringify(r1.body));
  const r2 = await a.post('/api/v1/admin/auth/login/mfa').set(h()).send({ code: totpFor(secret) });
  if (r2.status !== 200) throw new Error('mfa failed ' + JSON.stringify(r2.body));
  return { agent: a, email, secret };
}

export async function createPlan(a: Agent, code = 'standard') {
  const r = await a
    .post('/api/v1/admin/plans')
    .set(h())
    .send({ code, name: code.toUpperCase(), monthlyPrice: 990, yearlyPrice: 9900, modules: ['attendance', 'materials', 'photos'], limits: { employees: 10, projects: 50, storageMb: 5000 } });
  if (r.status !== 201) throw new Error('plan ' + JSON.stringify(r.body));
  return r.body;
}

// Platná IČO (kontrolní součet).
export const ICOS = ['27082440', '25596641', '45274649', '00006947', '26185610'];
let icoIdx = 0;

export async function createTenant(a: Agent, overrides: Record<string, unknown> = {}) {
  const n = crypto.randomBytes(3).toString('hex');
  const r = await a
    .post('/api/v1/admin/tenants')
    .set(h())
    .send({
      companyName: `Stavby ${n} s.r.o.`,
      ico: ICOS[icoIdx++ % ICOS.length],
      address: { street: 'Hlavní 1', city: 'Liberec', zip: '460 01', country: 'Česká republika' },
      contactName: 'Jan Majitel',
      email: `firma-${n}@test.cz`,
      phone: '+420 777 123 456',
      planCode: 'standard',
      billingPeriod: 'monthly',
      durationMonths: 12,
      sendEmail: true,
      ...overrides,
    });
  if (r.status !== 201) throw new Error('tenant ' + JSON.stringify(r.body));
  const t = await col.tenants().findOne({ _id: r.body.tenantId });
  return { tenantId: r.body.tenantId as string, key: r.body.license.key as string, licenseId: r.body.license.licenseId as string, email: t!.email };
}

export async function lastCode(email: string): Promise<string> {
  const e = await col.emailLog().find({ to: email, templateKey: 'activation_code' }).sort({ at: -1 }).limit(1).next();
  const m = e?.text?.match(/^(\d{6})$/m);
  if (!m) throw new Error('code not found');
  return m[1];
}

/** Kompletní aktivace; vrací agenta přihlášeného majitele. */
export async function activate(tenant: { key: string; email: string }) {
  const a = agent();
  const v = await a.post('/api/v1/activation/verify').set(h()).send({ key: tenant.key });
  if (v.status !== 200) throw new Error('verify ' + JSON.stringify(v.body));
  const code = await lastCode(tenant.email);
  const c = await a
    .post('/api/v1/activation/complete')
    .set(h())
    .send({ key: tenant.key, challengeId: v.body.challengeId, code, email: tenant.email, firstName: 'Jan', lastName: 'Majitel', password: PASSWORD });
  if (c.status !== 201) throw new Error('complete ' + JSON.stringify(c.body));
  return a;
}
