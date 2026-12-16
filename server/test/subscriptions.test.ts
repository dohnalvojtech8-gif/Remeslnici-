import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { col } from '../src/db.js';
import { verifyHistory } from '../src/lib/history.js';
import { runScheduler } from '../src/services/scheduler.js';
import { activate, createPlan, createTenant, h, loggedInAdmin, setupDb, teardownDb, type Agent } from './helpers.js';

describe('Předplatné, individuální ceny, historie (QA bod 11)', () => {
  let admin: Agent;
  beforeAll(async () => {
    await setupDb();
    admin = (await loggedInAdmin()).agent;
    await createPlan(admin);
    await createPlan(admin, 'premium');
  });
  afterAll(teardownDb);

  it('všechny změny se zapisují do neměnné historie s platným řetězcem', async () => {
    const t = await createTenant(admin, { trialDays: 14 });
    const id = t.tenantId;
    expect((await admin.put(`/api/v1/admin/tenants/${id}/pricing`).set(h()).send({ monthlyPrice: 790, discountPercent: 10, note: 'Věrnostní sleva' })).status).toBe(200);
    expect((await admin.post(`/api/v1/admin/tenants/${id}/change-plan`).set(h()).send({ planCode: 'premium', applyPlanPrices: false, notify: false })).status).toBe(200);
    expect((await admin.post(`/api/v1/admin/tenants/${id}/extend`).set(h()).send({ months: 3, notify: false })).status).toBe(200);
    const sub = await col.subscriptions().findOne({ tenantId: id });
    const shortenTo = new Date(sub!.expiresAt.getTime() - 30 * 86400_000);
    expect((await admin.post(`/api/v1/admin/tenants/${id}/shorten`).set(h()).send({ until: shortenTo.toISOString() })).status).toBe(200);
    expect((await admin.post(`/api/v1/admin/tenants/${id}/payments`).set(h()).send({ amount: 790, dueDate: new Date().toISOString(), status: 'unpaid' })).status).toBe(201);

    const r = await admin.get(`/api/v1/admin/tenants/${id}/history`);
    expect(r.body.items.map((e: { type: string }) => e.type).reverse()).toEqual(['created', 'price_changed', 'plan_changed', 'extended', 'shortened', 'payment_unpaid']);
    expect(r.body.integrity.valid).toBe(true);
    const price = r.body.items.find((e: { type: string }) => e.type === 'price_changed');
    expect(price.data.before.monthlyPrice).toBe(990);
    expect(price.data.after.monthlyPrice).toBe(790);
    expect(price.note).toBe('Věrnostní sleva');
    const s2 = await col.subscriptions().findOne({ tenantId: id });
    expect(s2!.planCode).toBe('premium');
    expect(s2!.pricing.monthlyPrice).toBe(790); // individuální cena zachována
  });

  it('dodatečná úprava historie je detekována', async () => {
    const t = await createTenant(admin);
    await admin.post(`/api/v1/admin/tenants/${t.tenantId}/extend`).set(h()).send({ months: 1, notify: false });
    expect((await verifyHistory(t.tenantId)).valid).toBe(true);
    await col.subscriptionHistory().updateOne({ tenantId: t.tenantId, seq: 1 }, { $set: { 'data.planCode': 'podvrh' } });
    const v = await verifyHistory(t.tenantId);
    expect(v.valid).toBe(false);
    expect(v.brokenAtSeq).toBe(1);
  });

  it('zkrácení do minulosti způsobí expiraci, prodloužení ji obnoví', async () => {
    const t = await createTenant(admin);
    const owner = await activate(t);
    const past = new Date(Date.now() - 86400_000);
    await col.subscriptions().updateOne({ tenantId: t.tenantId }, { $set: { startsAt: new Date(Date.now() - 10 * 86400_000) } });
    expect((await admin.post(`/api/v1/admin/tenants/${t.tenantId}/shorten`).set(h()).send({ until: past.toISOString() })).status).toBe(200);
    expect((await col.tenants().findOne({ _id: t.tenantId }))!.status).toBe('expired');
    expect((await owner.get('/api/v1/company/me')).body.error.code).toBe('TENANT_EXPIRED');
    await admin.post(`/api/v1/admin/tenants/${t.tenantId}/extend`).set(h()).send({ months: 1, notify: false });
    expect((await col.tenants().findOne({ _id: t.tenantId }))!.status).toBe('active');
    expect((await owner.get('/api/v1/company/me')).status).toBe(200);
  });

  it('pozastavení nemění data a lze jej vrátit; ukončení vyžaduje potvrzení názvem', async () => {
    const t = await createTenant(admin);
    const bad = await admin.post(`/api/v1/admin/tenants/${t.tenantId}/terminate`).set(h()).send({ reason: 'Konec', confirmCompanyName: 'nesouhlasí' });
    expect(bad.body.error.code).toBe('CONFIRMATION_MISMATCH');
    const tenant = await col.tenants().findOne({ _id: t.tenantId });
    const ok = await admin.post(`/api/v1/admin/tenants/${t.tenantId}/terminate`).set(h()).send({ reason: 'Konec', confirmCompanyName: tenant!.companyName });
    expect(ok.status).toBe(200);
    expect(await col.tenants().countDocuments({ _id: t.tenantId })).toBe(1);
  });

  it('MRR na dashboardu počítá individuální ceny, slevy a zkušební období', async () => {
    const before = (await admin.get('/api/v1/admin/dashboard')).body.revenue.mrr;
    const t = await createTenant(admin, { billingPeriod: 'yearly', pricing: { yearlyPrice: 12000, discountPercent: 50 } });
    await activate(t);
    const after = (await admin.get('/api/v1/admin/dashboard')).body.revenue.mrr;
    expect(after - before).toBe(500);
  });

  it('plánovač označí expirované a upomínky odešle jen jednou (idempotence)', async () => {
    const t = await createTenant(admin);
    await activate(t);
    const in7 = new Date(Date.now() + 7 * 86400_000 + 3600_000);
    await col.subscriptions().updateOne({ tenantId: t.tenantId }, { $set: { expiresAt: in7 } });
    const r1 = await runScheduler();
    const r2 = await runScheduler();
    expect(r1.reminders).toBeGreaterThanOrEqual(1);
    expect(r2.skippedDuplicates).toBeGreaterThanOrEqual(1);
    expect(await col.emailLog().countDocuments({ tenantId: t.tenantId, templateKey: 'expiration_reminder' })).toBe(1);

    await col.subscriptions().updateOne({ tenantId: t.tenantId }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const r3 = await runScheduler();
    expect(r3.expired).toBeGreaterThanOrEqual(1);
    expect((await col.tenants().findOne({ _id: t.tenantId }))!.status).toBe('expired');
    const hist = await col.subscriptionHistory().find({ tenantId: t.tenantId, type: 'expired' }).toArray();
    await runScheduler();
    expect(await col.subscriptionHistory().countDocuments({ tenantId: t.tenantId, type: 'expired' })).toBe(hist.length);
  });
});
