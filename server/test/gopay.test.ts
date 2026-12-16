import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { col } from '../src/db.js';
import { resetGopayToken } from '../src/services/gopay.js';
import { runAutoRenewal } from '../src/services/payments.js';
import { agent, h, setupCompany, setupDb, teardownDb, type Agent } from './helpers.js';

const GOID = '8123456789';

describe('GoPay adaptér', () => {
  let owner: Agent;
  let tenantId: string;
  const realFetch = globalThis.fetch;
  const gw = new Map<number, { state: string; amount: number; order_number: string; goid: number }>();
  const calls: { url: string; init?: RequestInit }[] = [];

  beforeAll(async () => {
    await setupDb();
    const c = await setupCompany();
    owner = c.owner;
    tenantId = c.tenant.tenantId;
    Object.assign(process.env, { PAYMENT_PROVIDER: 'gopay', GOPAY_GOID: GOID, GOPAY_CLIENT_ID: 'cid', GOPAY_CLIENT_SECRET: 'secret' });
    // Simulace API GoPay – ostatní požadavky (supertest) jdou na skutečný fetch.
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (!url.startsWith('https://gw.sandbox.gopay.com/api')) return realFetch(input, init);
      calls.push({ url, init });
      const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } });
      if (url.endsWith('/oauth2/token')) {
        return (init?.headers as Record<string, string>).Authorization === `Basic ${Buffer.from('cid:secret').toString('base64')}` ? json({ access_token: 'tok', expires_in: 1800 }) : json({}, 403);
      }
      if (url.endsWith('/payments/payment') && init?.method === 'POST') {
        const b = JSON.parse(String(init.body));
        const id = 3000000000 + gw.size;
        gw.set(id, { state: 'CREATED', amount: b.amount, order_number: b.order_number, goid: b.target.goid });
        return json({ id, order_number: b.order_number, state: 'CREATED', gw_url: `https://gw.sandbox.gopay.com/gw/v3/${id}` });
      }
      const m = /\/payments\/payment\/(\d+)$/.exec(url);
      if (m && gw.has(Number(m[1]))) { const p = gw.get(Number(m[1]))!; return json({ id: Number(m[1]), ...p, target: { type: 'ACCOUNT', goid: p.goid } }); }
      return json({ errors: [] }, 404);
    });
  });
  afterEach(() => resetGopayToken());
  afterAll(async () => {
    vi.unstubAllGlobals();
    for (const k of ['PAYMENT_PROVIDER', 'GOPAY_GOID', 'GOPAY_CLIENT_ID', 'GOPAY_CLIENT_SECRET']) delete process.env[k];
    await teardownDb();
  });

  it('obnova → přesměrování na GoPay → ověřená notifikace prodlouží předplatné', async () => {
    const sub = await col.subscriptions().findOne({ tenantId });
    await col.subscriptions().updateOne({ _id: sub!._id }, { $set: { expiresAt: new Date(Date.now() + 3 * 86_400_000), autoRenew: true } });
    expect(await runAutoRenewal()).toMatchObject({ created: 1 });
    const pay = await col.payments().findOne({ tenantId, kind: 'renewal' });
    expect(pay!.method).toBe('gopay');

    const co = await owner.post(`/api/v1/company/subscription/payments/${pay!._id}/checkout`).set(h());
    expect(co.status).toBe(200);
    expect(co.body.checkout).toMatchObject({ kind: 'redirect', provider: 'gopay' });
    const created = calls.find((c) => c.url.endsWith('/payments/payment'))!;
    const body = JSON.parse(String(created.init!.body));
    expect(body).toMatchObject({ amount: Math.round(pay!.amount * 100), currency: 'CZK', order_number: pay!._id.toHexString(), target: { type: 'ACCOUNT', goid: Number(GOID) } });
    expect(body.callback.notification_url).toMatch(/\/api\/v1\/payments\/webhook\/gopay$/);
    const gid = Number((await col.payments().findOne({ _id: pay!._id }))!.providerRef);

    // Notifikace před zaplacením nic nezmění; podvržené ID neprojde.
    expect((await agent().get(`/api/v1/payments/webhook/gopay?id=${gid}`)).status).toBe(200);
    expect((await col.payments().findOne({ _id: pay!._id }))!.status).toBe('unpaid');
    expect((await agent().get('/api/v1/payments/webhook/gopay?id=999')).status).toBe(401);
    expect((await agent().get('/api/v1/payments/webhook/gopay?id=abc')).status).toBe(401);

    gw.get(gid)!.state = 'PAID';
    expect((await agent().get(`/api/v1/payments/webhook/gopay?id=${gid}`)).status).toBe(200);
    expect((await agent().get(`/api/v1/payments/webhook/gopay?id=${gid}`)).status).toBe(200);
    expect((await col.payments().findOne({ _id: pay!._id }))).toMatchObject({ status: 'paid', providerRef: String(gid) });
    expect((await col.subscriptions().findOne({ tenantId }))!.expiresAt.getTime()).toBe(pay!.periodTo!.getTime());
    expect((await owner.post(`/api/v1/company/subscription/payments/${pay!._id}/refresh`).set(h())).body.status).toBe('paid');
  });

  it('platba cizího obchodníka nebo s jinou částkou se nezaúčtuje', async () => {
    const id = (await col.payments().insertOne({ tenantId, amount: 500, currency: 'CZK', dueDate: new Date(), status: 'unpaid', method: 'gopay', createdAt: new Date(), createdBy: 'test' })).insertedId;
    gw.set(4000000001, { state: 'PAID', amount: 50000, order_number: id.toHexString(), goid: 1111111111 });
    await agent().get('/api/v1/payments/webhook/gopay?id=4000000001');
    gw.set(4000000002, { state: 'PAID', amount: 100, order_number: id.toHexString(), goid: Number(GOID) });
    await agent().get('/api/v1/payments/webhook/gopay?id=4000000002');
    expect((await col.payments().findOne({ _id: id }))!.status).toBe('unpaid');
    gw.set(4000000003, { state: 'PAID', amount: 50000, order_number: id.toHexString(), goid: Number(GOID) });
    await agent().get('/api/v1/payments/webhook/gopay?id=4000000003');
    expect((await col.payments().findOne({ _id: id }))!.status).toBe('paid');
  });
});
