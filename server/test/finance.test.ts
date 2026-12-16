import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { computeTotals } from '../src/modules/invoices.js';
import { addEmployee, h, setupCompany, setupDb, teardownDb, type Agent } from './helpers.js';

const day = (o: number) => new Date(Date.now() + o * 86_400_000).toISOString().slice(0, 10);
const at = (o: number, hh: number) => { const d = new Date(Date.now() + o * 86_400_000); d.setUTCHours(hh, 0, 0, 0); return d.toISOString(); };

describe('Etapa 5 – faktury, nákladovost, statistiky, exporty', () => {
  let owner: Agent;
  let worker: { agent: Agent; id: string };
  let manager: { agent: Agent; id: string };
  let project: string;
  let other: string;
  let invoice: string;

  beforeAll(async () => {
    await setupDb();
    owner = (await setupCompany()).owner;
    worker = await addEmployee(owner, { firstName: 'Petr', lastName: 'Zedník' });
    manager = await addEmployee(owner, { firstName: 'Marie', lastName: 'Vedoucí', role: 'site_manager' });
    project = (await owner.post('/api/v1/company/projects').set(h()).send({ name: 'Dům Lipová', customer: { name: 'Novák' }, address: 'Lipová 1', status: 'active', budget: 100000, managerId: manager.id, requiredMaterials: [{ name: 'Cihla', qty: 100, unit: 'ks' }] })).body.id;
    other = (await owner.post('/api/v1/company/projects').set(h()).send({ name: 'Jiná stavba', customer: { name: 'X' }, address: 'Jinde', status: 'active' })).body.id;
    await owner.post(`/api/v1/company/projects/${project}/assignments`).set(h()).send({ userId: worker.id, from: day(-10), to: day(5) });
    // Náklady: 2 × 8 h práce po 400 Kč, 50 cihel po 30 Kč (vráceno 10), schválený výdaj 1 000 Kč.
    await worker.agent.post('/api/v1/company/attendance').set(h()).send({ projectId: project, start: at(-3, 6), end: at(-3, 14), breakMinutes: 0, reason: 'Ruční zápis' });
    await worker.agent.post('/api/v1/company/attendance').set(h()).send({ projectId: project, start: at(-2, 6), end: at(-2, 14), breakMinutes: 0, reason: 'Ruční zápis' });
    const brick = (await owner.post('/api/v1/company/materials').set(h()).send({ name: 'Cihla', unit: 'ks', price: 30 })).body.id;
    await worker.agent.post('/api/v1/company/material-movements').set(h()).send({ materialId: brick, projectId: project, type: 'consumption', qty: 50 });
    await worker.agent.post('/api/v1/company/material-movements').set(h()).send({ materialId: brick, projectId: project, type: 'return', qty: 10 });
    const e = await worker.agent.post('/api/v1/company/expenses').set(h()).send({ projectId: project, date: day(-1), amount: 1000, category: 'tools', description: 'Kotouč', paymentMethod: 'own_money', submit: true });
    await owner.post(`/api/v1/company/expenses/${e.body.id}/decision`).set(h()).send({ decision: 'approved' });
    await owner.put('/api/v1/company/finance/rates').set(h()).send({ items: [{ userId: worker.id, hourlyCost: 400 }] });
  });
  afterAll(teardownDb);

  it('výpočet DPH po sazbách a neplátce DPH', () => {
    const t = computeTotals([{ text: 'Práce', qty: 10, unit: 'h', unitPrice: 500, vatRate: 21 }, { text: 'Materiál', qty: 3, unit: 'ks', unitPrice: 99.99, vatRate: 12 }], true);
    expect(t.base).toBe(5299.97);
    expect(t.byRate).toEqual([{ rate: 21, base: 5000, vat: 1050 }, { rate: 12, base: 299.97, vat: 36 }]);
    expect(t.total).toBe(6385.97);
    expect(computeTotals([{ text: 'Práce', qty: 1, unit: 'h', unitPrice: 100, vatRate: 21 }], false).total).toBe(100);
  });

  it('faktura: koncept → vystavení s číslem z řady → částečná a plná úhrada', async () => {
    expect((await owner.post('/api/v1/company/invoices').set(h()).send({ customer: { name: 'Novák' }, items: [{ text: 'Zdění', qty: 1, unitPrice: 20000, vatRate: 21 }], projectId: project })).status).toBe(201);
    const c = await owner.post('/api/v1/company/invoices').set(h()).send({ customer: { name: 'Jan Novák', ico: '27074358' }, projectId: project, items: [{ text: 'Zdění 1. NP', qty: 40, unit: 'h', unitPrice: 500, vatRate: 21 }, { text: 'Doprava', qty: 1, unitPrice: 1000, vatRate: 21 }] });
    invoice = c.body.id;
    expect(c.body.totals).toMatchObject({ base: 21000, vat: 4410, total: 25410 });
    expect(c.body.number).toBeNull();
    // Bez čísla účtu nelze vystavit.
    expect((await owner.post(`/api/v1/company/invoices/${invoice}/issue`).set(h())).body.error.code).toBe('BILLING');
    expect((await owner.put('/api/v1/company/billing').set(h()).send({ bankAccount: '123456789/0100', iban: 'CZ65 0800 0000 1920 0014 5399', vatPayer: true, dueDays: 14, numberPrefix: 'FV' })).status).toBe(200);
    const iss = await owner.post(`/api/v1/company/invoices/${invoice}/issue`).set(h());
    const year = new Date().getFullYear();
    expect(iss.body.number).toBe(`FV${year}0001`);
    expect(iss.body.supplier.bankAccount).toBe('123456789/0100');
    expect((await owner.patch(`/api/v1/company/invoices/${invoice}`).set(h()).send({ note: 'x' })).body.error.code).toBe('NOT_DRAFT');
    expect((await owner.post(`/api/v1/company/invoices/${invoice}/payments`).set(h()).send({ amount: 30000 })).body.error.code).toBe('OVERPAY');
    const p1 = await owner.post(`/api/v1/company/invoices/${invoice}/payments`).set(h()).send({ amount: 10000 });
    expect(p1.body).toMatchObject({ status: 'issued', paid: 10000, remaining: 15410 });
    const p2 = await owner.post(`/api/v1/company/invoices/${invoice}/payments`).set(h()).send({ amount: 15410 });
    expect(p2.body.status).toBe('paid');
    expect(p2.body.history.map((x: { action: string }) => x.action)).toEqual(['created', 'issued', 'payment', 'paid']);
    // Zaplacenou fakturu nelze stornovat; PDF jde stáhnout.
    expect((await owner.post(`/api/v1/company/invoices/${invoice}/cancel`).set(h()).send({ reason: 'chyba' })).status).toBe(400);
    const pdf = await owner.get(`/api/v1/company/invoices/${invoice}/pdf`).buffer(true).parse((res, cb) => { const ch: Buffer[] = []; res.on('data', (x: Buffer) => ch.push(x)); res.on('end', () => cb(null, Buffer.concat(ch))); });
    expect(pdf.status).toBe(200);
    expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
  });

  it('nákladovost stavby: práce × sazba, materiál (spotřeba − vrácení), výdaje, tržby bez DPH', async () => {
    const r = await owner.get('/api/v1/company/finance/projects');
    const p = r.body.items.find((x: { id: string }) => x.id === project);
    expect(p).toMatchObject({ labourHours: 16, labourCost: 6400, materialCost: 1200, expenses: 1000, costs: 8600, revenue: 21000, profit: 12400, budget: 100000, budgetUsed: 8.6 });
    expect(r.body.items.find((x: { id: string }) => x.id === other)).toMatchObject({ costs: 0, revenue: 0 });
    const d = await owner.get(`/api/v1/company/finance/projects/${project}`);
    expect(d.body.plan).toEqual([{ name: 'Cihla', unit: 'ks', planned: 100, actual: 40, diff: -60 }]);
    expect(d.body.people[0]).toMatchObject({ name: 'Petr Zedník', hours: 16, cost: 6400 });
  });

  it('přehled za období a filtry (zaměstnanec, kategorie)', async () => {
    const o = await owner.get(`/api/v1/company/finance/overview?from=${day(-30)}&to=${day(0)}`);
    expect(o.body.totals).toMatchObject({ revenue: 21000, received: 25410, costs: 8600, profit: 12400 });
    expect(o.body.receivables.outstanding).toBe(0);
    const byCat = await owner.get(`/api/v1/company/finance/overview?from=${day(-30)}&to=${day(0)}&category=fuel`);
    expect(byCat.body.totals.expenses).toBe(0);
    const byUser = await owner.get(`/api/v1/company/finance/overview?from=${day(-30)}&to=${day(0)}&userId=${manager.id}`);
    expect(byUser.body.totals.labourCost).toBe(0);
  });

  it('statistiky zaměstnanců a exporty CSV / Excel / PDF', async () => {
    const s = await owner.get(`/api/v1/company/statistics/employees?from=${day(-30)}&to=${day(0)}`);
    expect(s.body.items.find((x: { userId: string }) => x.userId === worker.id)).toMatchObject({ hours: 16, days: 2, materialEntries: 2, expenses: 1000, labourCost: 6400 });
    const c = await owner.get(`/api/v1/company/finance/export?report=projects&format=csv`);
    expect(c.status).toBe(200);
    expect(c.text).toContain('Dům Lipová');
    const bin = (url: string) => owner.get(url).buffer(true).parse((res, cb) => { const ch: Buffer[] = []; res.on('data', (x: Buffer) => ch.push(x)); res.on('end', () => cb(null, Buffer.concat(ch))); });
    const x = await bin(`/api/v1/company/finance/export?report=overview&format=xlsx&from=${day(-30)}&to=${day(0)}`);
    expect(x.status).toBe(200);
    expect((x.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    const p = await bin(`/api/v1/company/finance/export?report=employees&format=pdf&from=${day(-30)}&to=${day(0)}`);
    expect((p.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
  });

  it('oprávnění: zaměstnanec ani stavbyvedoucí bez oprávnění finance nevidí; stavbyvedoucí vidí statistiky bez nákladů', async () => {
    expect((await worker.agent.get('/api/v1/company/finance/overview')).status).toBe(403);
    expect((await worker.agent.get('/api/v1/company/invoices')).status).toBe(403);
    expect((await worker.agent.get(`/api/v1/company/invoices/${invoice}/pdf`)).status).toBe(403);
    expect((await manager.agent.get('/api/v1/company/finance/projects')).status).toBe(403);
    const s = await manager.agent.get(`/api/v1/company/statistics/employees?from=${day(-30)}&to=${day(0)}`);
    expect(s.status).toBe(200);
    expect(s.body.showCost).toBe(false);
    expect(s.body.items[0].labourCost).toBeUndefined();
    expect((await manager.agent.get('/api/v1/company/finance/export?report=overview&format=csv')).status).toBe(403);
  });
});
