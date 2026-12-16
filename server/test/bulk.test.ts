import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { col } from '../src/db.js';
import { activate, createPlan, createTenant, h, loggedInAdmin, setupDb, teardownDb, type Agent } from './helpers.js';

describe('Hromadné operace (QA bod 10)', () => {
  let admin: Agent;
  let ids: string[];
  beforeAll(async () => {
    await setupDb();
    admin = (await loggedInAdmin()).agent;
    await createPlan(admin);
    const a = await createTenant(admin, { marketingConsent: true });
    const b = await createTenant(admin, { marketingConsent: false });
    const c = await createTenant(admin, { marketingConsent: true });
    await activate(a);
    ids = [a.tenantId, b.tenantId, c.tenantId];
  });
  afterAll(teardownDb);

  it('náhled zobrazí dotčené firmy a přeskočí ty bez souhlasu', async () => {
    const r = await admin.post('/api/v1/admin/bulk/preview').set(h()).send({ selection: { tenantIds: ids }, params: { type: 'email', templateKey: 'bulk_message', subject: 'Novinky', message: 'Text <b>zprávy</b>' } });
    expect(r.status).toBe(200);
    expect(r.body.rows).toHaveLength(3);
    expect(r.body.affectedCount).toBe(2);
    expect(r.body.rows.find((x: { tenantId: string }) => x.tenantId === ids[1]).skipReason).toMatch(/souhlas/);
    expect(r.body.sample.html).not.toContain('<b>zprávy');
  });

  it('provedení vyžaduje platné potvrzení a odešle e-mail jen jednou', async () => {
    const params = { type: 'email', templateKey: 'bulk_message', subject: 'Novinky', message: 'Ahoj' };
    const p = await admin.post('/api/v1/admin/bulk/preview').set(h()).send({ selection: { tenantIds: ids }, params });
    const affected = p.body.rows.filter((x: { skipReason: string | null }) => !x.skipReason).map((x: { tenantId: string }) => x.tenantId);
    // Podvržený seznam (přidaná firma) je odmítnut.
    const forged = await admin.post('/api/v1/admin/bulk/execute').set(h()).send({ params, tenantIds: ids, confirmationToken: p.body.confirmationToken });
    expect(forged.body.error.code).toBe('CONFIRMATION_MISMATCH');
    const ok = await admin.post('/api/v1/admin/bulk/execute').set(h()).send({ params, tenantIds: affected, confirmationToken: p.body.confirmationToken });
    expect(ok.status).toBe(200);
    expect(ok.body.results.every((x: { ok: boolean }) => x.ok)).toBe(true);
    const again = await admin.post('/api/v1/admin/bulk/execute').set(h()).send({ params, tenantIds: affected, confirmationToken: p.body.confirmationToken });
    expect(again.status).toBe(409);
    expect(await col.emailLog().countDocuments({ bulkJobId: ok.body.jobId ? { $exists: true } : null, templateKey: 'bulk_message' })).toBe(2);
  });

  it('hromadné prodloužení a pozastavení zapíše historii u každé firmy', async () => {
    const before = await col.subscriptions().find({ tenantId: { $in: ids } }).toArray();
    const params = { type: 'extend', months: 2, notify: false };
    const p = await admin.post('/api/v1/admin/bulk/preview').set(h()).send({ selection: { tenantIds: ids }, params });
    const r = await admin.post('/api/v1/admin/bulk/execute').set(h()).send({ params, tenantIds: ids, confirmationToken: p.body.confirmationToken });
    expect(r.body.results.every((x: { ok: boolean }) => x.ok)).toBe(true);
    const after = await col.subscriptions().find({ tenantId: { $in: ids } }).toArray();
    for (const s of after) expect(s.expiresAt.getTime()).toBeGreaterThan(before.find((b) => b.tenantId === s.tenantId)!.expiresAt.getTime());
    expect(await col.subscriptionHistory().countDocuments({ tenantId: { $in: ids }, type: 'extended' })).toBe(3);

    const sp = { type: 'suspend', reason: 'Údržba', notify: false };
    const p2 = await admin.post('/api/v1/admin/bulk/preview').set(h()).send({ selection: { tenantIds: [ids[0]] }, params: sp });
    await admin.post('/api/v1/admin/bulk/execute').set(h()).send({ params: sp, tenantIds: [ids[0]], confirmationToken: p2.body.confirmationToken });
    expect((await col.tenants().findOne({ _id: ids[0] }))!.status).toBe('suspended');
  });
});
