import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { col, getDb } from '../src/db.js';
import { activate, agent, createPlan, createTenant, h, lastCode, loggedInAdmin, PASSWORD, setupDb, teardownDb, type Agent } from './helpers.js';

describe('Licence a aktivace (QA bod 2)', () => {
  let admin: Agent;
  beforeAll(async () => {
    await setupDb();
    admin = (await loggedInAdmin()).agent;
    await createPlan(admin);
  });
  afterAll(teardownDb);

  it('klíč má správný formát a v databázi je uložen pouze jako hash', async () => {
    const t = await createTenant(admin);
    expect(t.key).toMatch(/^RMSL(-[A-Z2-9]{5}){5}$/);
    const lic = await col.licenses().findOne({ _id: t.licenseId });
    expect(lic!.keyHash).toMatch(/^[a-f0-9]{64}$/);
    // Klíč se nesmí vyskytovat nikde v databázi.
    for (const name of await getDb().listCollections().toArray()) {
      if (name.name === 'emailLog') continue; // obsah vývojových e-mailů (transport "log") – v produkci se neukládá
      const docs = await getDb().collection(name.name).find().toArray();
      expect(JSON.stringify(docs)).not.toContain(t.key);
    }
  });

  it('API výpisy licencí neobsahují hash klíče', async () => {
    const t = await createTenant(admin);
    const r1 = await admin.get(`/api/v1/admin/tenants/${t.tenantId}/licenses`);
    const r2 = await admin.get('/api/v1/admin/licenses');
    const r3 = await admin.get(`/api/v1/admin/tenants/${t.tenantId}`);
    const r4 = await admin.get(`/api/v1/admin/tenants/${t.tenantId}/export`);
    for (const r of [r1, r2, r3, r4]) {
      expect(r.status).toBe(200);
      expect(JSON.stringify(r.body)).not.toContain('keyHash');
    }
  });

  it('aktivační klíč nelze použít podruhé', async () => {
    const t = await createTenant(admin);
    await activate(t);
    const r = await agent().post('/api/v1/activation/verify').set(h()).send({ key: t.key });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('INVALID_LICENSE');
    const tenant = await col.tenants().findOne({ _id: t.tenantId });
    expect(tenant!.status).toBe('active');
    expect(await col.users().countDocuments({ tenantId: t.tenantId, role: 'owner' })).toBe(1);
  });

  it('souběžné dokončení aktivace uspěje pouze jednou', async () => {
    const t = await createTenant(admin);
    const a1 = agent();
    const a2 = agent();
    const v1 = await a1.post('/api/v1/activation/verify').set(h()).send({ key: t.key });
    const c1 = await lastCode(t.email);
    const v2 = await a2.post('/api/v1/activation/verify').set(h()).send({ key: t.key });
    const c2 = await lastCode(t.email);
    const body = { key: t.key, email: t.email, firstName: 'A', lastName: 'B', password: PASSWORD };
    const [r1, r2] = await Promise.all([
      a1.post('/api/v1/activation/complete').set(h()).send({ ...body, challengeId: v1.body.challengeId, code: c1 }),
      a2.post('/api/v1/activation/complete').set(h()).send({ ...body, challengeId: v2.body.challengeId, code: c2 }),
    ]);
    expect([r1.status, r2.status].sort(), JSON.stringify([r1.body, r2.body])).toEqual([201, 400]);
    expect(await col.users().countDocuments({ tenantId: t.tenantId })).toBe(1);
  });

  it('vygenerování nové licence zneplatní starou', async () => {
    const t = await createTenant(admin);
    const r = await admin.post(`/api/v1/admin/tenants/${t.tenantId}/licenses`).set(h()).send({ sendEmail: false });
    expect(r.status).toBe(201);
    expect((await agent().post('/api/v1/activation/verify').set(h()).send({ key: t.key })).status).toBe(400);
    expect((await agent().post('/api/v1/activation/verify').set(h()).send({ key: r.body.license.key })).status).toBe(200);
    const old = await col.licenses().findOne({ _id: t.licenseId });
    expect(old!.status).toBe('revoked');
  });

  it('po aktivaci nelze vystavit novou licenci', async () => {
    const t = await createTenant(admin);
    await activate(t);
    const r = await admin.post(`/api/v1/admin/tenants/${t.tenantId}/licenses`).set(h()).send({ sendEmail: false });
    expect(r.status).toBe(409);
  });

  it('pozastavený pronájem nelze aktivovat', async () => {
    const t = await createTenant(admin);
    await admin.post(`/api/v1/admin/tenants/${t.tenantId}/suspend`).set(h()).send({ reason: 'Test', notify: false });
    const r = await agent().post('/api/v1/activation/verify').set(h()).send({ key: t.key });
    expect(r.status).toBe(403);
  });

  it('e-mail musí odpovídat pronájmu a kód má omezený počet pokusů', async () => {
    const t = await createTenant(admin);
    const a = agent();
    const v = await a.post('/api/v1/activation/verify').set(h()).send({ key: t.key });
    const base = { key: t.key, challengeId: v.body.challengeId, firstName: 'A', lastName: 'B', password: PASSWORD };
    const wrongEmail = await a.post('/api/v1/activation/complete').set(h()).send({ ...base, email: 'jiny@test.cz', code: '000000' });
    expect(wrongEmail.body.error.code).toBe('EMAIL_MISMATCH');
    const real = await lastCode(t.email);
    const wrong = real === '111111' ? '222222' : '111111';
    for (let i = 0; i < 5; i++) {
      const r = await a.post('/api/v1/activation/complete').set(h()).send({ ...base, email: t.email, code: wrong });
      expect(r.body.error.code).toBe('INVALID_CODE');
    }
    // I správný kód je po vyčerpání pokusů odmítnut.
    const r = await a.post('/api/v1/activation/complete').set(h()).send({ ...base, email: t.email, code: real });
    expect(r.body.error.code).toBe('INVALID_CODE');
    const lic = await col.licenses().findOne({ _id: t.licenseId });
    expect(lic!.status).toBe('issued');
  });

  it('aktivace zaznamená historii a události', async () => {
    const t = await createTenant(admin);
    await activate(t);
    const events = await col.activationEvents().find({ tenantId: t.tenantId }).toArray();
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(['license_issued', 'verify_ok', 'code_sent', 'activated']));
    const hist = await col.subscriptionHistory().find({ tenantId: t.tenantId }).toArray();
    expect(hist.map((x) => x.type)).toEqual(['created', 'activated']);
  });
});
