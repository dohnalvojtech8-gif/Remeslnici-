import crypto from 'node:crypto';
import { ObjectId } from '../src/lib/docstore.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { col, ensureIndexes, getDb } from '../src/db.js';
import { sanitizeReceipt } from '../src/lib/receiptAi.js';
import { resetMaintenanceCache } from '../src/modules/servicing.js';
import { purgeExpiredTenants } from '../src/services/retention.js';
import { buildSpayd, isValidIban, registerProvider, runAutoRenewal, unregisterProvider, type PaymentProvider } from '../src/services/payments.js';
import { terminate } from '../src/services/tenantService.js';
import { systemActor } from '../src/lib/audit.js';
import { addEmployee, agent, h, PASSWORD, setupCompany, setupDb, teardownDb, type Agent } from './helpers.js';

const IBAN = 'CZ65 0800 0000 1920 0014 5399';

describe('0.7.0 – integrace, servis, retence, účetní exporty, platby, aktualizace', () => {
  let admin: Agent;
  let owner: Agent;
  let tenantId: string;
  let project: string;
  let other: { owner: Agent; tenantId: string };

  beforeAll(async () => {
    await setupDb();
    const c = await setupCompany();
    admin = c.admin;
    owner = c.owner;
    tenantId = c.tenant.tenantId;
    project = (await owner.post('/api/v1/company/projects').set(h()).send({ name: 'Dům Lipová', customer: { name: 'Novák' }, address: 'Lipová 1', status: 'active' })).body.id;
    const c2 = await setupCompany();
    other = { owner: c2.owner, tenantId: c2.tenant.tenantId };
    await other.owner.post('/api/v1/company/projects').set(h()).send({ name: 'Cizí stavba', customer: { name: 'X' }, address: 'Jinde 2', status: 'active' });
  });
  afterAll(teardownDb);

  it('API klíče: klíč se ukáže jen jednou, platí jen pro svou firmu a rozsah, lze ho zneplatnit', async () => {
    const r = await admin.post('/api/v1/admin/api-keys').set(h()).send({ tenantId, name: 'Účetní systém', scopes: ['projects:read'] });
    expect(r.status).toBe(201);
    const key: string = r.body.key;
    expect(key).toMatch(/^rk_/);
    const stored = await getDb().collection('apiKeys').findOne({ tenantId });
    expect(JSON.stringify(stored)).not.toContain(key);
    expect((await admin.get('/api/v1/admin/api-keys')).body.items[0].key).toBeUndefined();

    const api = agent();
    const list = await api.get('/api/v1/integration/projects').set('Authorization', `Bearer ${key}`);
    expect(list.status).toBe(200);
    expect(list.body.items.map((p: { name: string }) => p.name)).toEqual(['Dům Lipová']);
    // Rozsah: faktury nejsou povolené.
    expect((await api.get('/api/v1/integration/invoices').set('Authorization', `Bearer ${key}`)).status).toBe(403);
    expect((await api.get('/api/v1/integration/projects').set('Authorization', 'Bearer rk_neplatny')).status).toBe(401);
    expect((await api.get('/api/v1/integration/projects')).status).toBe(401);
    // Firma sama klíče spravovat nemůže.
    expect((await owner.post('/api/v1/admin/api-keys').set(h()).send({ tenantId, name: 'x', scopes: ['projects:read'] })).status).toBe(401);

    expect((await admin.post(`/api/v1/admin/api-keys/${r.body.id}/revoke`).set(h())).status).toBe(200);
    expect((await api.get('/api/v1/integration/projects').set('Authorization', `Bearer ${key}`)).status).toBe(401);
    expect(await col.auditLogs().countDocuments({ action: { $in: ['api_key.created', 'api_key.revoked'] } })).toBe(2);
  });

  it('servisní odstávka: banner je veřejný, změny vrací 503, podpora a čtení fungují', async () => {
    const from = new Date(Date.now() - 60_000);
    const to = new Date(Date.now() + 3_600_000);
    const w = await admin.post('/api/v1/admin/maintenance').set(h()).send({ from, to, message: 'Aktualizace databáze', readOnly: true, notify: true });
    expect(w.status).toBe(201);
    expect(w.body.state).toBe('active');
    expect(w.body.notifiedTenants).toBeGreaterThanOrEqual(2);
    const pub = await agent().get('/api/v1/public/maintenance');
    expect(pub.body.items[0]).toMatchObject({ message: 'Aktualizace databáze', readOnly: true });
    resetMaintenanceCache();
    const blocked = await owner.post('/api/v1/company/projects').set(h()).send({ name: 'Nová', customer: { name: 'Y' }, address: 'Z 1', status: 'active' });
    expect(blocked.status).toBe(503);
    expect(blocked.body.error.code).toBe('MAINTENANCE');
    expect((await owner.get('/api/v1/company/projects')).status).toBe(200);
    expect((await owner.post('/api/v1/company/support').set(h()).send({ subject: 'Dotaz', category: 'other', body: 'Kdy to skončí?' })).status).toBe(201);
    expect((await admin.post(`/api/v1/admin/maintenance/${w.body.id}/cancel`).set(h())).status).toBe(200);
    resetMaintenanceCache();
    expect((await owner.post('/api/v1/company/projects').set(h()).send({ name: 'Nová', customer: { name: 'Y' }, address: 'Z 1', status: 'active' })).status).toBe(201);
    // Nesmyslné okno se odmítne.
    expect((await admin.post('/api/v1/admin/maintenance').set(h()).send({ from: to, to: new Date(to.getTime() + 72 * 3_600_000), message: 'Moc dlouho' })).status).toBe(400);
  });

  it('historie verzí vrací aktuální verzi a změny z CHANGELOGu', async () => {
    const r = await admin.get('/api/v1/admin/releases');
    expect(r.status).toBe(200);
    expect(r.body.current.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(r.body.changelog.length).toBeGreaterThan(3);
  });

  it('účetní exporty: ISDOC jedné faktury a Pohoda XML za období, správné escapování', async () => {
    await owner.put('/api/v1/company/billing').set(h()).send({ bankAccount: '123456789/0100', iban: IBAN, vatPayer: true, dueDays: 14, numberPrefix: 'FV' });
    const c = await owner.post('/api/v1/company/invoices').set(h()).send({ customer: { name: 'Novák & syn <s.r.o.>', ico: '27074358' }, projectId: project, items: [{ text: 'Zdění "1. NP"', qty: 40, unit: 'h', unitPrice: 500, vatRate: 21 }, { text: 'Materiál', qty: 1, unitPrice: 1000, vatRate: 12 }] });
    const id = c.body.id;
    // Koncept nejde exportovat.
    expect((await owner.get(`/api/v1/company/invoices/${id}/isdoc`)).status).toBe(400);
    const iss = await owner.post(`/api/v1/company/invoices/${id}/issue`).set(h());
    expect(iss.body).toMatchObject({ status: 'issued' });
    const x = await owner.get(`/api/v1/company/invoices/${id}/isdoc`);
    expect(x.status).toBe(200);
    expect(x.text).toContain('xmlns="http://isdoc.cz/namespace/2013"');
    expect(x.text).toContain(`<ID>${iss.body.number}</ID>`);
    expect(x.text).toContain('Novák &amp; syn &lt;s.r.o.&gt;');
    expect(x.text).toContain('<TaxInclusiveAmount>25320.00</TaxInclusiveAmount>');
    expect(x.text.match(/<TaxSubTotal>/g)).toHaveLength(2);

    const today = new Date().toISOString().slice(0, 10);
    const p = await owner.get(`/api/v1/company/accounting-export?format=pohoda&from=${today}&to=${today}`);
    expect(p.status).toBe(200);
    expect(p.text).toContain('<dat:dataPack');
    expect(p.text).toContain('<inv:invoiceType>issuedInvoice</inv:invoiceType>');
    expect(p.text).toContain('<inv:rateVAT>high</inv:rateVAT>');
    expect(p.text).toContain('<inv:rateVAT>low</inv:rateVAT>');
    // Jiná firma fakturu nevidí ani přes export.
    expect((await other.owner.get(`/api/v1/company/invoices/${id}/isdoc`)).status).toBe(404);
    expect((await other.owner.get(`/api/v1/company/accounting-export?format=pohoda&from=${today}&to=${today}`)).status).toBe(400);
    // Zaměstnanec bez oprávnění nemá přístup.
    const worker = await addEmployee(owner, { firstName: 'Petr', lastName: 'Zedník' });
    expect((await worker.agent.get(`/api/v1/company/invoices/${id}/isdoc`)).status).toBe(403);
  });

  it('vytěžení účtenky: bez AI klíče 501, výstup modelu se vždy ověří', async () => {
    expect((await owner.get('/api/v1/company/receipts/extract')).body.available).toBe(false);
    const r = await owner.post('/api/v1/company/receipts/extract').set(h()).set('Content-Type', 'image/jpeg').send(Buffer.alloc(500));
    expect(r.status).toBe(501);
    expect(r.body.error.code).toBe('AI_UNAVAILABLE');
    const today = new Date().toISOString().slice(0, 10);
    expect(sanitizeReceipt({ supplier: '  Hornbach  ', supplierIco: '2617 7005', date: today, total: 1234.567, vatRate: 21, category: 'material', description: 'Cement' })).toMatchObject({ supplier: 'Hornbach', supplierIco: '26177005', date: today, total: 1234.57, vatRate: 21, category: 'material' });
    expect(sanitizeReceipt({ supplier: '', supplierIco: '123', date: '2090-01-01', total: -5, vatRate: 19, category: 'nesmysl' as 'other', description: null })).toMatchObject({ supplier: null, supplierIco: null, date: null, total: null, vatRate: null, category: 'other' });
  });

  it('platby: QR platba (SPAYD), kontrola IBAN', () => {
    expect(isValidIban(IBAN)).toBe(true);
    expect(isValidIban('CZ65 0800 0000 1920 0014 5398')).toBe(false);
    const s = buildSpayd({ iban: IBAN, amount: 990, variableSymbol: '2612000001', message: 'Předplatné*firma', dueDate: new Date('2026-12-31T00:00:00Z') });
    expect(s).toBe('SPD*1.0*ACC:CZ6508000000192000145399*AM:990.00*CC:CZK*X-VS:2612000001*MSG:Predplatne firma*DT:20261231');
  });

  it('automatická obnova: platba se vystaví jednou, po úhradě přes bránu se předplatné prodlouží', async () => {
    process.env.PLATFORM_IBAN = IBAN;
    const sub = await col.subscriptions().findOne({ tenantId });
    const expiresAt = new Date(Date.now() + 5 * 86_400_000);
    await col.subscriptions().updateOne({ _id: sub!._id }, { $set: { expiresAt, autoRenew: true } });
    await col.subscriptions().updateOne({ tenantId: other.tenantId }, { $set: { expiresAt, autoRenew: false } });

    expect(await runAutoRenewal()).toMatchObject({ created: 1 });
    expect(await runAutoRenewal()).toMatchObject({ created: 0, skipped: 1 });
    const pay = await col.payments().findOne({ tenantId, kind: 'renewal' });
    expect(pay).toMatchObject({ amount: 990, status: 'unpaid', method: 'bank_transfer' });
    expect(pay!.variableSymbol).toMatch(/^\d{10}$/);
    expect(await col.payments().countDocuments({ tenantId: other.tenantId })).toBe(0);
    expect(await col.emailLog().countDocuments({ tenantId, templateKey: 'renewal_payment' })).toBe(1);

    // Firma vidí platbu a údaje k QR platbě; cizí platbu ne.
    const b = await owner.get('/api/v1/company/subscription');
    expect(b.status).toBe(200);
    expect(b.body.subscription.autoRenew).toBe(true);
    expect(b.body.payments[0]).toMatchObject({ kind: 'renewal', status: 'unpaid' });
    const co = await owner.post(`/api/v1/company/subscription/payments/${pay!._id}/checkout`).set(h());
    expect(co.status).toBe(200);
    expect(co.body.checkout.spayd).toContain(`X-VS:${pay!.variableSymbol}`);
    expect((await other.owner.post(`/api/v1/company/subscription/payments/${pay!._id}/checkout`).set(h())).status).toBe(404);

    // Testovací brána s podpisem HMAC – ověřuje rozhraní adaptéru a webhook.
    const secret = crypto.randomBytes(16).toString('hex');
    const testProvider: PaymentProvider = {
      id: 'testgw',
      label: 'Testovací brána',
      isConfigured: () => true,
      checkout: async (p) => ({ kind: 'redirect', provider: 'testgw', url: `https://brana.test/pay/${p._id}` }),
      parseWebhook: async (raw, headers) => {
        const sig = crypto.createHmac('sha256', secret).update(raw).digest('hex');
        if (headers['x-signature'] !== sig) return null;
        const j = JSON.parse(raw.toString());
        return { paymentId: j.id, status: j.state === 'PAID' ? 'paid' : 'pending', providerRef: j.tx };
      },
    };
    registerProvider(testProvider);
    try {
      await col.payments().updateOne({ _id: pay!._id }, { $set: { method: 'testgw' } });
      const body = JSON.stringify({ id: pay!._id.toHexString(), state: 'PAID', tx: 'T-1' });
      const hook = () => agent().post('/api/v1/payments/webhook/testgw').set('Content-Type', 'application/json');
      expect((await hook().set('X-Signature', 'spatny').send(body)).status).toBe(401);
      expect((await col.payments().findOne({ _id: pay!._id }))!.status).toBe('unpaid');
      const sig = crypto.createHmac('sha256', secret).update(body).digest('hex');
      const ok = await hook().set('X-Signature', sig).send(body);
      expect(ok.status).toBe(200);
      // Opakovaná notifikace nic nezmění.
      expect((await hook().set('X-Signature', sig).send(body)).status).toBe(200);
      const paid = await col.payments().findOne({ _id: pay!._id });
      expect(paid).toMatchObject({ status: 'paid', providerRef: 'T-1' });
      const after = await col.subscriptions().findOne({ tenantId });
      expect(after!.expiresAt.getTime()).toBe(pay!.periodTo!.getTime());
      expect(await col.subscriptionHistory().countDocuments({ tenantId, type: 'extended' })).toBe(1);
      expect((await agent().post('/api/v1/payments/webhook/neznamy').send(body)).status).toBe(404);
    } finally {
      unregisterProvider('testgw');
      delete process.env.PLATFORM_IBAN;
    }
    expect((await admin.get('/api/v1/admin/payments/provider')).body).toMatchObject({ active: 'bank_transfer' });
  });

  it('retence: po uplynutí lhůty se smažou provozní data, účetní záznamy zůstanou', async () => {
    const c3 = await setupCompany();
    const t = c3.tenant;
    const o = c3.owner;
    await o.post('/api/v1/company/projects').set(h()).send({ name: 'Mazaná', customer: { name: 'Q' }, address: 'Q 1', status: 'active' });
    await admin.post(`/api/v1/admin/tenants/${t.tenantId}/payments`).set(h()).send({ amount: 990, dueDate: new Date(), status: 'paid' });
    await terminate(t.tenantId, 'Konec spolupráce', systemActor);
    // Před koncem retence se nic nemaže.
    expect(await purgeExpiredTenants()).toEqual([]);
    await col.tenants().updateOne({ _id: t.tenantId }, { $set: { retentionUntil: new Date(Date.now() - 1000) } });
    const r = await purgeExpiredTenants();
    expect(r).toHaveLength(1);
    expect(await getDb().collection('projects').countDocuments({ tenantId: t.tenantId })).toBe(0);
    expect(await getDb().collection('users').countDocuments({ tenantId: t.tenantId })).toBe(0);
    expect(await col.payments().countDocuments({ tenantId: t.tenantId })).toBe(1);
    expect(await col.subscriptions().countDocuments({ tenantId: t.tenantId })).toBe(1);
    const after = await col.tenants().findOne({ _id: t.tenantId });
    expect(after!.purgedAt).toBeInstanceOf(Date);
    expect(after!.email).toContain('@invalid.local');
    // Idempotence a ostatní firmy nedotčeny.
    expect(await purgeExpiredTenants()).toEqual([]);
    expect(await getDb().collection('projects').countDocuments({ tenantId })).toBeGreaterThan(0);
    expect((await admin.get('/api/v1/admin/retention')).status).toBe(200);
  });

  it('test aktualizace: opakované zakládání indexů a staré indexy nepoškodí data firem', async () => {
    const before = await getDb().collection('projects').countDocuments({ tenantId });
    // Simulace staršího schématu: starý index navíc + chybějící index.
    await getDb().collection('projects').createIndex({ tenantId: 1, name: 1 }, { name: 'legacy_tenant_name' }).catch(() => null);
    await getDb().collection('payments').dropIndex('variableSymbol_1').catch(() => null);
    await ensureIndexes();
    await ensureIndexes();
    const idx = await getDb().collection('payments').indexes();
    expect(idx.some((i) => i.name === 'variableSymbol_1' && i.unique)).toBe(true);
    expect(await getDb().collection('projects').countDocuments({ tenantId })).toBe(before);
    // Starší záznam platby bez nových polí se zobrazí i v novém rozhraní.
    await col.payments().insertOne({ tenantId, amount: 500, currency: 'CZK', dueDate: new Date(), status: 'paid', paidAt: new Date(), createdAt: new Date(), createdBy: 'migrace' });
    const b = await owner.get('/api/v1/company/subscription');
    expect(b.body.payments.some((p: { amount: number; kind: string }) => p.amount === 500 && p.kind === 'manual')).toBe(true);
    // Přihlášení firmy po „aktualizaci“ funguje.
    const me = await owner.get('/api/v1/company/me');
    expect(me.status).toBe(200);
    const fresh = agent();
    const email = (await col.users().findOne({ tenantId, role: 'owner' }))!.email!;
    expect((await fresh.post('/api/v1/auth/login').set(h()).send({ tenantId, email, password: PASSWORD })).status).toBe(200);
    void ObjectId;
  });
});
