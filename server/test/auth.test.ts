import * as OTPAuth from 'otpauth';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { col } from '../src/db.js';
import { hashPassword } from '../src/lib/crypto.js';
import { agent, h, loggedInAdmin, PASSWORD, setupDb, teardownDb, totpFor } from './helpers.js';

async function plainAdmin(email: string) {
  await col.admins().insertOne({ email, name: 'Nový', role: 'superadmin', passwordHash: await hashPassword(PASSWORD), totpEnabled: false, failedLogins: 0, active: true, createdAt: new Date() });
}

describe('Přihlášení SUPERADMIN a 2FA', () => {
  beforeAll(setupDb);
  afterAll(teardownDb);

  it('změnové požadavky bez CSRF hlavičky jsou odmítnuty', async () => {
    const r = await agent().post('/api/v1/admin/auth/login').send({ email: 'x@test.cz', password: 'x' });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('CSRF');
  });

  it('neplatné heslo i neexistující účet vrací stejnou chybu', async () => {
    await plainAdmin('a1@test.cz');
    const r1 = await agent().post('/api/v1/admin/auth/login').set(h()).send({ email: 'a1@test.cz', password: 'spatne' });
    const r2 = await agent().post('/api/v1/admin/auth/login').set(h()).send({ email: 'nikdo@test.cz', password: 'spatne' });
    expect(r1.status).toBe(401);
    expect(r2.status).toBe(401);
    expect(r1.body.error.code).toBe(r2.body.error.code);
  });

  it('po 5 neúspěšných pokusech se účet uzamkne (i pro správné heslo)', async () => {
    await plainAdmin('a2@test.cz');
    for (let i = 0; i < 5; i++) await agent().post('/api/v1/admin/auth/login').set(h()).send({ email: 'a2@test.cz', password: 'spatne' });
    const r = await agent().post('/api/v1/admin/auth/login').set(h()).send({ email: 'a2@test.cz', password: PASSWORD });
    expect(r.status).toBe(423);
    expect(await col.loginEvents().countDocuments({ email: 'a2@test.cz', success: false })).toBeGreaterThanOrEqual(6);
  });

  it('administrátor bez 2FA musí nejprve nastavit 2FA', async () => {
    await plainAdmin('a3@test.cz');
    const a = agent();
    const r = await a.post('/api/v1/admin/auth/login').set(h()).send({ email: 'a3@test.cz', password: PASSWORD });
    expect(r.body.admin.mfaSetupRequired).toBe(true);
    const blocked = await a.get('/api/v1/admin/tenants');
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('MFA_SETUP_REQUIRED');

    const setup = await a.post('/api/v1/admin/auth/2fa/setup').set(h()).send({});
    expect(setup.body.qrDataUrl).toMatch(/^data:image\/png;base64,/);
    expect((await a.post('/api/v1/admin/auth/2fa/enable').set(h()).send({ code: '000000' })).status).toBe(400);
    const ok = await a.post('/api/v1/admin/auth/2fa/enable').set(h()).send({ code: totpFor(setup.body.secret) });
    expect(ok.status).toBe(200);
    expect((await a.get('/api/v1/admin/tenants')).status).toBe(200);
    const stored = await col.admins().findOne({ email: 'a3@test.cz' });
    expect(stored!.totpSecretEnc).not.toContain(setup.body.secret); // tajemství je šifrované

    // Další přihlášení vyžaduje druhý faktor.
    const b = agent();
    const step1 = await b.post('/api/v1/admin/auth/login').set(h()).send({ email: 'a3@test.cz', password: PASSWORD });
    expect(step1.body.mfaRequired).toBe(true);
    expect((await b.get('/api/v1/admin/tenants')).status).toBe(401);
    // Stejný kód nelze použít znovu (replay) – použijeme kód z dalšího časového okna.
    const r2 = await b.post('/api/v1/admin/auth/login/mfa').set(h()).send({ code: totpFor(setup.body.secret, 1) });
    expect(r2.status).toBe(200);
    expect((await b.get('/api/v1/admin/tenants')).status).toBe(200);
  });

  it('opakované použití stejného TOTP kódu je odmítnuto', async () => {
    const { email, secret } = await loggedInAdmin();
    const a = agent();
    await a.post('/api/v1/admin/auth/login').set(h()).send({ email, password: PASSWORD });
    const r = await a.post('/api/v1/admin/auth/login/mfa').set(h()).send({ code: totpFor(secret) });
    expect(r.status).toBe(401);
  });

  it('obnova hesla: jednorázový token, odhlášení relací', async () => {
    const { agent: a, email } = await loggedInAdmin();
    await agent().post('/api/v1/admin/auth/password-reset/request').set(h()).send({ email });
    const mail = await col.emailLog().find({ to: email, templateKey: 'password_reset' }).sort({ at: -1 }).next();
    const token = mail!.text!.match(/#token=([A-Za-z0-9_-]+)/)![1];
    const r = await agent().post('/api/v1/admin/auth/password-reset/confirm').set(h()).send({ token, newPassword: 'NoveHeslo2024x' });
    expect(r.status).toBe(200);
    expect((await agent().post('/api/v1/admin/auth/password-reset/confirm').set(h()).send({ token, newPassword: 'JineHeslo2024x' })).status).toBe(400);
    expect((await a.get('/api/v1/admin/tenants')).status).toBe(401);
  });

  it('běžný admin nemůže spravovat administrátory', async () => {
    const { agent: a } = await loggedInAdmin('admin');
    expect((await a.get('/api/v1/admin/admins')).status).toBe(403);
    const { agent: s } = await loggedInAdmin('superadmin');
    const r = await s.post('/api/v1/admin/admins').set(h()).send({ email: 'novy@test.cz', name: 'Nový Admin', role: 'admin' });
    expect(r.status).toBe(201);
    expect(r.body.admin.totpEnabled).toBe(false);
    void OTPAuth;
  });
});
