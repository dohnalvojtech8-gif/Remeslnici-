import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { col, tenantScope } from '../src/db.js';
import { activate, agent, createPlan, createTenant, h, loggedInAdmin, setupDb, teardownDb, type Agent } from './helpers.js';

describe('Izolace tenantů (QA bod 1, 3, 4)', () => {
  let admin: Agent;
  let A: Awaited<ReturnType<typeof createTenant>>;
  let B: Awaited<ReturnType<typeof createTenant>>;
  let ownerA: Agent;
  let ownerB: Agent;

  beforeAll(async () => {
    await setupDb();
    admin = (await loggedInAdmin()).agent;
    await createPlan(admin);
    A = await createTenant(admin);
    B = await createTenant(admin);
    ownerA = await activate(A);
    ownerB = await activate(B);
  });
  afterAll(teardownDb);

  it('majitel vidí jen uživatele své firmy', async () => {
    const r = await ownerA.get('/api/v1/company/users');
    expect(r.status).toBe(200);
    expect(r.body.items).toHaveLength(1);
    expect(r.body.items.every((u: { tenantId: string }) => u.tenantId === A.tenantId)).toBe(true);
    expect(JSON.stringify(r.body)).not.toContain('passwordHash');
  });

  it('přímý dotaz na ID uživatele jiné firmy vrací 404', async () => {
    const userB = await col.users().findOne({ tenantId: B.tenantId });
    const r = await ownerA.get(`/api/v1/company/users/${userB!._id!.toHexString()}`);
    expect(r.status).toBe(404);
    const own = await col.users().findOne({ tenantId: A.tenantId });
    expect((await ownerA.get(`/api/v1/company/users/${own!._id!.toHexString()}`)).status).toBe(200);
  });

  it('podvržený tenantId v dotazu nemá vliv (serverová session rozhoduje)', async () => {
    const r = await ownerA.get(`/api/v1/company/users?tenantId=${B.tenantId}`).set('X-Tenant-Id', B.tenantId);
    expect(r.body.items.every((u: { tenantId: string }) => u.tenantId === A.tenantId)).toBe(true);
    const me = await ownerA.get('/api/v1/company/me');
    expect(me.body.tenant.tenantId).toBe(A.tenantId);
  });

  it('tenantScope přepíše tenantId ve filtru i v zapisovaném dokumentu', async () => {
    const scope = tenantScope(A.tenantId);
    const found = await scope.find('users', { tenantId: B.tenantId }).toArray();
    expect(found.every((u) => u.tenantId === A.tenantId)).toBe(true);
    const ins = await scope.insertOne('projects', { name: 'Test', tenantId: B.tenantId });
    const doc = await col.projects().findOne({ _id: ins.insertedId });
    expect(doc!.tenantId).toBe(A.tenantId);
    await expect(scope.updateOne('projects', {}, { $set: { tenantId: B.tenantId } })).rejects.toThrow();
  });

  it('firemní uživatel nemá přístup do SUPERADMIN API', async () => {
    expect((await ownerA.get('/api/v1/admin/tenants')).status).toBe(401);
    expect((await ownerA.get('/api/v1/admin/dashboard')).status).toBe(401);
  });

  it('nepřihlášený nemá přístup k firemnímu API', async () => {
    expect((await agent().get('/api/v1/company/me')).status).toBe(401);
  });

  it('pozastavení zablokuje přístup a ukončí relace, data zůstanou', async () => {
    const r = await admin.post(`/api/v1/admin/tenants/${A.tenantId}/suspend`).set(h()).send({ reason: 'Neuhrazeno', notify: false });
    expect(r.status).toBe(200);
    expect((await ownerA.get('/api/v1/company/me')).status).toBe(401); // session smazána
    const relogin = await agent().post('/api/v1/auth/login').set(h()).send({ email: A.email, password: 'Heslo12345abc' });
    expect(relogin.status).toBe(403);
    expect(relogin.body.error.code).toBe('TENANT_SUSPENDED');
    expect(await col.users().countDocuments({ tenantId: A.tenantId })).toBe(1);
    // Ostatní firmy nejsou dotčeny.
    expect((await ownerB.get('/api/v1/company/me')).status).toBe(200);
  });

  it('obnovení vrátí přístup', async () => {
    const r = await admin.post(`/api/v1/admin/tenants/${A.tenantId}/restore`).set(h()).send({ notify: false });
    expect(r.body.status).toBe('active');
    const a = agent();
    expect((await a.post('/api/v1/auth/login').set(h()).send({ email: A.email, password: 'Heslo12345abc' })).status).toBe(200);
    expect((await a.get('/api/v1/company/me')).status).toBe(200);
  });

  it('přístup administrátora k detailu firmy je auditován', async () => {
    await admin.get(`/api/v1/admin/tenants/${B.tenantId}`);
    expect(await col.auditLogs().countDocuments({ action: 'tenant.viewed', tenantId: B.tenantId })).toBeGreaterThan(0);
  });
});
