import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { extractWithRules } from '../src/lib/voiceAi.js';
import { addEmployee, h, setupCompany, setupDb, teardownDb, type Agent } from './helpers.js';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
const day = (o: number) => new Date(Date.now() + o * 86_400_000).toISOString().slice(0, 10);
const at = (o: number, hh: number, mm = 0) => {
  const d = new Date(Date.now() + o * 86_400_000);
  d.setUTCHours(hh, mm, 0, 0);
  return d.toISOString();
};

describe('Etapa 4 – docházka, materiál, výdaje, zápisy, hlasový asistent', () => {
  let owner: Agent;
  let worker: { agent: Agent; id: string };
  let worker2: { agent: Agent; id: string };
  let manager: { agent: Agent; id: string };
  let lead: { agent: Agent; id: string };
  let project: string;
  let other: string;
  let brick: string;

  beforeAll(async () => {
    await setupDb();
    owner = (await setupCompany(undefined, 20)).owner;
    worker = await addEmployee(owner, { firstName: 'Petr', lastName: 'Zedník' });
    worker2 = await addEmployee(owner, { firstName: 'Josef', lastName: 'Tesař' });
    manager = await addEmployee(owner, { firstName: 'Marie', lastName: 'Vedoucí', role: 'site_manager' });
    lead = await addEmployee(owner, { firstName: 'Karel', lastName: 'Parťák', role: 'lead' });
    project = (await owner.post('/api/v1/company/projects').set(h()).send({ name: 'Dům Lipová', customer: { name: 'Novák' }, address: 'Lipová 1', managerId: manager.id, status: 'active', requiredMaterials: [{ name: 'Cihla', qty: 1000, unit: 'ks' }] })).body.id;
    other = (await owner.post('/api/v1/company/projects').set(h()).send({ name: 'Cizí stavba', customer: { name: 'X' }, address: 'Jinde 2' })).body.id;
    await owner.post(`/api/v1/company/projects/${project}/assignments`).set(h()).send({ userId: worker.id, from: day(-10), to: day(10) });
    await owner.post(`/api/v1/company/projects/${project}/assignments`).set(h()).send({ userId: lead.id, from: day(-10), to: day(10) });
    brick = (await owner.post('/api/v1/company/materials').set(h()).send({ name: 'Cihla', unit: 'ks', price: 30, minStock: 100 })).body.id;
  });
  afterAll(teardownDb);

  it('píchačky: příchod, přestávka, odchod; offline duplicita se nezapíše dvakrát', async () => {
    const a = worker.agent;
    const in1 = await a.post('/api/v1/company/attendance/clock-in').set(h()).send({ projectId: project, clientId: 'att-in-000001', gps: { lat: 50.1, lng: 15.1 } });
    expect(in1.status).toBe(201);
    expect(in1.body.record.gpsStart).toEqual({ lat: 50.1, lng: 15.1 });
    const dup = await a.post('/api/v1/company/attendance/clock-in').set(h()).send({ projectId: project, clientId: 'att-in-000001' });
    expect(dup.body.duplicate).toBe(true);
    expect((await a.post('/api/v1/company/attendance/clock-in').set(h()).send({})).body.error.code).toBe('ALREADY_IN');
    expect((await a.post('/api/v1/company/attendance/clock-in').set(h()).send({ projectId: other })).status).toBe(409);
    await a.post('/api/v1/company/attendance/break').set(h()).send({ action: 'start' });
    expect((await a.get('/api/v1/company/attendance/current')).body.record.onBreak).toBe(true);
    await a.post('/api/v1/company/attendance/break').set(h()).send({ action: 'end' });
    const out = await a.post('/api/v1/company/attendance/clock-out').set(h()).send({});
    expect(out.body.record.status).toBe('submitted');
    expect((await a.get('/api/v1/company/attendance/current')).body.record).toBeNull();
  });

  it('nelze píchnout na stavbu, kam zaměstnanec nemá přístup', async () => {
    const r = await worker2.agent.post('/api/v1/company/attendance/clock-in').set(h()).send({ projectId: project });
    expect(r.status).toBe(404);
  });

  it('ruční zápis, překryv, oprava s historií, schválení jen určenou osobou', async () => {
    const m = await worker.agent.post('/api/v1/company/attendance').set(h()).send({ projectId: project, start: at(-2, 6), end: at(-2, 17), breakMinutes: 30, reason: 'Zapomněl jsem píchnout' });
    expect(m.status).toBe(201);
    expect(m.body.record.workedMinutes).toBe(630);
    const ov = await worker.agent.post('/api/v1/company/attendance').set(h()).send({ start: at(-2, 10), end: at(-2, 12), reason: 'Duplicitní' });
    expect(ov.body.error.code).toBe('OVERLAP');
    const fix = await worker.agent.patch(`/api/v1/company/attendance/${m.body.record.id}`).set(h()).send({ end: at(-2, 16), reason: 'Odešel jsem dřív' });
    expect(fix.status).toBe(200);
    expect(fix.body.record.corrections).toHaveLength(2);
    expect(fix.body.record.corrections[1].reason).toBe('Odešel jsem dřív');
    // Zaměstnanec neschvaluje, vedoucí ano; vlastní záznam vedoucí neschválí.
    expect((await worker.agent.post('/api/v1/company/attendance/decision').set(h()).send({ ids: [m.body.record.id], decision: 'approved' })).status).toBe(403);
    const ok = await lead.agent.post('/api/v1/company/attendance/decision').set(h()).send({ ids: [m.body.record.id], decision: 'approved' });
    expect(ok.body.updated).toBe(1);
    const own = await lead.agent.post('/api/v1/company/attendance').set(h()).send({ start: at(-3, 7), end: at(-3, 15), reason: 'Ruční zápis' });
    const self = await lead.agent.post('/api/v1/company/attendance/decision').set(h()).send({ ids: [own.body.record.id], decision: 'approved' });
    expect(self.body.skipped).toEqual([own.body.record.id]);
    // Schválený záznam už zaměstnanec neopraví.
    expect((await worker.agent.patch(`/api/v1/company/attendance/${m.body.record.id}`).set(h()).send({ end: at(-2, 18), reason: 'Zkouším' })).status).toBe(403);
  });

  it('souhrn s přesčasy, viditelnost a export CSV', async () => {
    const s = await owner.get(`/api/v1/company/attendance/summary?from=${day(-7)}&to=${day(0)}`);
    const w = s.body.items.find((x: { userId: string }) => x.userId === worker.id);
    expect(w.minutes).toBeGreaterThanOrEqual(570);
    expect(w.overtimeMinutes).toBe(570 - 480);
    // Zaměstnanec vidí jen svou docházku
    const mine = await worker2.agent.get(`/api/v1/company/attendance?from=${day(-7)}&to=${day(0)}`);
    expect(mine.body.items).toHaveLength(0);
    const csv = await owner.get(`/api/v1/company/attendance/export?from=${day(-7)}&to=${day(0)}`);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text).toContain('Petr Zedník');
    expect((await worker.agent.get(`/api/v1/company/attendance/export?from=${day(-7)}&to=${day(0)}`)).status).toBe(403);
  });

  it('QA 7: pohyb materiálu se stejným clientId se nezapočítá dvakrát (i při souběhu)', async () => {
    const body = { materialId: brick, projectId: project, type: 'consumption', qty: 120, clientId: 'mat-offline-0001' };
    const [a, b, c] = await Promise.all([1, 2, 3].map(() => worker.agent.post('/api/v1/company/material-movements').set(h()).send(body)));
    expect([a, b, c].filter((r) => r.status === 201)).toHaveLength(1);
    expect(new Set([a.body.id, b.body.id, c.body.id]).size).toBe(1);
    await owner.post('/api/v1/company/material-movements').set(h()).send({ materialId: brick, projectId: project, type: 'delivery', qty: 500 });
    const sum = await owner.get(`/api/v1/company/materials/project/${project}`);
    const cihla = sum.body.items.find((x: { name: string }) => x.name === 'Cihla');
    expect(cihla.consumed).toBe(120);
    expect(cihla.delivered).toBe(500);
    expect(cihla.balance).toBe(380);
    expect(cihla.required).toBe(1000);
    expect(cihla.cost).toBe(3600);
  });

  it('oprava a storno pohybu s historií; zaměstnanec vidí jen své pohyby', async () => {
    const mv = await worker.agent.post('/api/v1/company/material-movements').set(h()).send({ materialId: brick, projectId: project, type: 'consumption', qty: 10 });
    const fix = await worker.agent.patch(`/api/v1/company/material-movements/${mv.body.id}`).set(h()).send({ qty: 12, reason: 'Překlep' });
    expect(fix.body.qty).toBe(12);
    expect(fix.body.corrections[0].before).toEqual({ qty: 10 });
    expect((await worker2.agent.post(`/api/v1/company/material-movements/${mv.body.id}/void`).set(h()).send({ reason: 'Chyba' })).status).toBe(404);
    expect((await owner.post(`/api/v1/company/material-movements/${mv.body.id}/void`).set(h()).send({ reason: 'Chybný zápis' })).status).toBe(200);
    const sum = await owner.get(`/api/v1/company/materials/project/${project}`);
    expect(sum.body.items[0].consumed).toBe(120);
    const list = await worker2.agent.get('/api/v1/company/material-movements');
    expect(list.body.items).toHaveLength(0);
    // Sklad
    await owner.post('/api/v1/company/material-movements').set(h()).send({ materialId: brick, type: 'purchase', qty: 50 });
    const stock = await owner.get('/api/v1/company/materials/stock');
    expect(stock.body.items[0]).toMatchObject({ stock: -450, low: true });
    expect((await worker.agent.post('/api/v1/company/material-movements').set(h()).send({ materialId: brick, type: 'purchase', qty: 5 })).status).toBe(403);
  });

  it('výdaje: stavy, limit schvalování, vlastní výdaj, vrácení k doplnění, proplacení, účtenka', async () => {
    const e = await worker.agent.post('/api/v1/company/expenses').set(h()).send({ projectId: project, date: day(0), amount: 8500, category: 'material', description: 'Malta a lepidlo', paymentMethod: 'own_money' });
    expect(e.body.status).toBe('new');
    const rc = await worker.agent.post(`/api/v1/company/files?kind=expense&id=${e.body.id}&name=uctenka.png`).set(h()).set('Content-Type', 'image/png').send(PNG);
    expect(rc.status).toBe(201);
    // Nový (neodeslaný) výdaj ostatní nevidí
    expect((await owner.get('/api/v1/company/expenses')).body.items.some((x: { id: string }) => x.id === e.body.id)).toBe(false);
    await worker.agent.post(`/api/v1/company/expenses/${e.body.id}/submit`).set(h()).send({});
    // Vedoucí má limit 5 000 Kč
    const lim = await lead.agent.post(`/api/v1/company/expenses/${e.body.id}/decision`).set(h()).send({ decision: 'approved' });
    expect(lim.body.error.code).toBe('APPROVAL_LIMIT');
    const ret = await manager.agent.post(`/api/v1/company/expenses/${e.body.id}/decision`).set(h()).send({ decision: 'returned' });
    expect(ret.body.error.code).toBe('NOTE_REQUIRED');
    expect((await manager.agent.post(`/api/v1/company/expenses/${e.body.id}/decision`).set(h()).send({ decision: 'returned', note: 'Doplňte dodavatele' })).status).toBe(200);
    expect((await worker.agent.patch(`/api/v1/company/expenses/${e.body.id}`).set(h()).send({ supplier: 'Stavebniny Liberec' })).body.supplier).toBe('Stavebniny Liberec');
    await worker.agent.post(`/api/v1/company/expenses/${e.body.id}/submit`).set(h()).send({});
    expect((await manager.agent.post(`/api/v1/company/expenses/${e.body.id}/decision`).set(h()).send({ decision: 'approved' })).status).toBe(200);
    // Po schválení už nelze upravit ani měnit účtenky
    expect((await worker.agent.patch(`/api/v1/company/expenses/${e.body.id}`).set(h()).send({ amount: 1 })).status).toBe(403);
    expect((await worker.agent.delete(`/api/v1/company/files/${rc.body.id}`).set(h())).status).toBe(403);
    expect((await manager.agent.post(`/api/v1/company/expenses/${e.body.id}/pay`).set(h()).send({})).status).toBe(403);
    expect((await owner.post(`/api/v1/company/expenses/${e.body.id}/pay`).set(h()).send({})).status).toBe(200);
    const d = await worker.agent.get(`/api/v1/company/expenses/${e.body.id}`);
    expect(d.body.history.map((x: { to: string }) => x.to)).toEqual(['new', 'pending', 'returned', 'pending', 'approved', 'paid']);
    expect(d.body.receipts).toBe(1);
    // Vlastní výdaj stavbyvedoucí neschválí
    const own = await manager.agent.post('/api/v1/company/expenses').set(h()).send({ date: day(0), amount: 100, category: 'fuel', description: 'Nafta', paymentMethod: 'company_card', submit: true });
    expect((await manager.agent.post(`/api/v1/company/expenses/${own.body.id}/decision`).set(h()).send({ decision: 'approved' })).body.error.code).toBe('OWN_EXPENSE');
    // Cizí výdaj zaměstnanec nevidí
    expect((await worker2.agent.get(`/api/v1/company/expenses/${e.body.id}`)).status).toBe(404);
  });

  it('pracovní zápis a hlasový zápis: rozbor bez AI, potvrzení vytvoří zápis a spotřebu jen jednou', async () => {
    const wl = await worker.agent.post('/api/v1/company/worklogs').set(h()).send({ projectId: project, date: day(0), hours: 8, text: 'Zdění příček v 1. NP' });
    expect(wl.status).toBe(201);
    expect((await worker2.agent.get(`/api/v1/company/worklogs/`)).body.items).toHaveLength(0);
    const v = await worker.agent.post('/api/v1/company/voice').set(h()).send({ projectId: project, transcript: 'Dneska jsme zdili příčky osm hodin, spotřebovali jsme 40 ks cihla. Chybí nám překlady.' });
    expect(v.status).toBe(201);
    const p = await worker.agent.post(`/api/v1/company/voice/${v.body.id}/process`).set(h()).send({});
    expect(p.body.processor).toBe('rules');
    expect(p.body.extracted.hours).toBe(8);
    expect(p.body.materials[0]).toMatchObject({ name: 'Cihla', qty: 40, unit: 'ks', materialId: brick });
    expect(p.body.extracted.issues).toContain('Chybí');
    const body = { projectId: project, text: p.body.extracted.summary, hours: 8, materials: [{ materialId: brick, qty: 40 }] };
    const c1 = await worker.agent.post(`/api/v1/company/voice/${v.body.id}/confirm`).set(h()).send(body);
    expect(c1.status).toBe(201);
    expect(c1.body.movements).toBe(1);
    const c2 = await worker.agent.post(`/api/v1/company/voice/${v.body.id}/confirm`).set(h()).send(body);
    expect(c2.body.duplicate).toBe(true);
    const sum = await owner.get(`/api/v1/company/materials/project/${project}`);
    expect(sum.body.items[0].consumed).toBe(160);
    // Cizí hlasový zápis není dostupný
    expect((await worker2.agent.post(`/api/v1/company/voice/${v.body.id}/process`).set(h()).send({})).status).toBe(404);
  });

  it('pravidlový rozbor hlasu rozumí slovním číslovkám a jednotkám', () => {
    const r = extractWithRules('Pracoval jsem šest hodin a použil dva pytle malty, 3,5 metru lišty.', [{ name: 'Malta', unit: 'pytel' }]);
    expect(r.hours).toBe(6);
    expect(r.materials).toEqual([{ name: 'Malta', qty: 2, unit: 'pytel' }, { name: 'lišty', qty: 3.5, unit: 'm' }]);
  });

  it('vypnutý modul docházky vrací 403 i pro přímé volání API', async () => {
    const c = await setupCompany(['materials'], 5);
    expect((await c.owner.post('/api/v1/company/attendance/clock-in').set(h()).send({})).body.error.code).toBe('MODULE_DISABLED');
    expect((await c.owner.post('/api/v1/company/voice').set(h()).send({})).body.error.code).toBe('MODULE_DISABLED');
  });
});
