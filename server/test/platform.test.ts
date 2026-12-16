import { ObjectId } from '../src/lib/docstore.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { col, getDb } from '../src/db.js';
import { runTenantAutomations } from '../src/modules/automations.js';
import { addEmployee, h, loggedInAdmin, setupCompany, setupDb, teardownDb, type Agent } from './helpers.js';

const day = (o: number) => new Date(Date.now() + o * 86_400_000).toISOString().slice(0, 10);

describe('Etapa 6 – přepínače, monitoring, podpora, nabídky, automatizace, zálohy', () => {
  let admin: Agent;
  let owner: Agent;
  let tenantId: string;
  let worker: { agent: Agent; id: string };
  let other: { owner: Agent; tenantId: string };

  beforeAll(async () => {
    await setupDb();
    const c = await setupCompany();
    admin = c.admin;
    owner = c.owner;
    tenantId = c.tenant.tenantId;
    worker = await addEmployee(owner, { firstName: 'Petr', lastName: 'Zedník' });
    const c2 = await setupCompany();
    other = { owner: c2.owner, tenantId: c2.tenant.tenantId };
  });
  afterAll(teardownDb);

  it('funkční přepínač: globální vypnutí blokuje i přímé API, výjimka pro firmu ho zapne', async () => {
    expect((await owner.get('/api/v1/company/finance/overview')).status).toBe(200);
    expect((await admin.put('/api/v1/admin/flags/finance').set(h()).send({ state: 'off' })).status).toBe(200);
    const blocked = await owner.get('/api/v1/company/finance/overview');
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('MODULE_DISABLED');
    expect((await admin.put('/api/v1/admin/flags/finance').set(h()).send({ state: 'off', overrides: { [tenantId]: true } })).status).toBe(200);
    expect((await owner.get('/api/v1/company/finance/overview')).status).toBe(200);
    expect((await other.owner.get('/api/v1/company/finance/overview')).status).toBe(403);
    // Postupné nasazení 0 % = nikdo (bez výjimky), 100 % = všichni.
    await admin.put('/api/v1/admin/flags/finance').set(h()).send({ state: 'rollout', rolloutPercent: 0 });
    expect((await owner.get('/api/v1/company/finance/overview')).status).toBe(403);
    await admin.put('/api/v1/admin/flags/finance').set(h()).send({ state: 'rollout', rolloutPercent: 100 });
    expect((await owner.get('/api/v1/company/finance/overview')).status).toBe(200);
    const list = await admin.get('/api/v1/admin/flags');
    expect(list.body.items.find((f: { module: string }) => f.module === 'finance')).toMatchObject({ state: 'rollout', rolloutPercent: 100 });
    expect((await col.auditLogs().countDocuments({ action: 'flag.updated' }))).toBe(4);
    await admin.put('/api/v1/admin/flags/finance').set(h()).send({ state: 'on' });
    // Firma nemá přístup k administraci přepínačů.
    expect((await owner.get('/api/v1/admin/flags')).status).toBe(401);
  });

  it('technický monitoring vrací skutečné hodnoty a limity', async () => {
    const r = await admin.get('/api/v1/admin/monitoring');
    expect(r.status).toBe(200);
    expect(r.body.checks.find((c: { id: string }) => c.id === 'db')).toMatchObject({ ok: true });
    expect(r.body.requests.count).toBeGreaterThan(0);
    expect(r.body.thresholds.errorRatePct).toBe(5);
    expect((await admin.put('/api/v1/admin/monitoring/thresholds').set(h()).send({ errorRatePct: 2, avgMs: 800, emailFailures24h: 5, failedLogins1h: 20, alertEmail: '' })).body.thresholds).toMatchObject({ errorRatePct: 2, alertEmail: null });
  });

  it('live podpora: zákazník vidí jen své požadavky, interní poznámky zůstávají skryté', async () => {
    const t = await worker.agent.post('/api/v1/company/support').set(h()).send({ subject: 'Nejde export', category: 'bug', body: 'Export do Excelu hlásí chybu.' });
    expect(t.status).toBe(201);
    const id = t.body.id;
    await other.owner.post('/api/v1/company/support').set(h()).send({ subject: 'Fakturace', category: 'billing', body: 'Dotaz' });
    // Druhá firma požadavek nevidí ani podle ID.
    expect((await other.owner.get(`/api/v1/company/support/${id}`)).status).toBe(404);
    expect((await other.owner.get('/api/v1/company/support')).body.items).toHaveLength(1);
    // Majitel vidí požadavky celé firmy.
    expect((await owner.get('/api/v1/company/support')).body.items.map((x: { id: string }) => x.id)).toContain(id);

    const list = await admin.get('/api/v1/admin/support?status=active');
    expect(list.body.items).toHaveLength(2);
    expect(list.body.unread).toBe(2);
    await admin.post(`/api/v1/admin/support/${id}/messages`).set(h()).send({ body: 'Interně: chyba v knihovně', internal: true });
    await admin.post(`/api/v1/admin/support/${id}/messages`).set(h()).send({ body: 'Opraveno, zkuste prosím znovu.' });
    const mine = await worker.agent.get(`/api/v1/company/support/${id}`);
    expect(mine.body.messages.map((m: { body: string }) => m.body)).toEqual(['Export do Excelu hlásí chybu.', 'Opraveno, zkuste prosím znovu.']);
    expect(mine.body.ticket.status).toBe('waiting_customer');
    const n = await getDb().collection('notifications').countDocuments({ tenantId, kind: 'support.reply' });
    expect(n).toBe(1);
    // Odpověď zákazníka požadavek znovu otevře; po uzavření už psát nelze.
    await worker.agent.post(`/api/v1/company/support/${id}/messages`).set(h()).send({ body: 'Funguje, děkuji.' });
    expect((await admin.get(`/api/v1/admin/support/${id}`)).body.ticket.status).toBe('open');
    await worker.agent.post(`/api/v1/company/support/${id}/close`).set(h());
    expect((await worker.agent.post(`/api/v1/company/support/${id}/messages`).set(h()).send({ body: 'ještě' })).body.error.code).toBe('CLOSED');
    expect(await col.auditLogs().countDocuments({ action: 'support.ticket_viewed', tenantId })).toBeGreaterThan(0);
  });

  it('nabídky partnerů: jen platné a aktivní, označené jako komerční, modul lze vypnout', async () => {
    const mk = (b: Record<string, unknown>) => admin.post('/api/v1/admin/offers').set(h()).send({ category: 'tools', supplier: 'Nářadí s.r.o.', ...b });
    const a = await mk({ title: 'Vrtačka akce', price: 5000, promoPrice: 3990, url: 'https://example.com/vrtacka', city: 'Liberec' });
    expect(a.status).toBe(201);
    await mk({ title: 'Prošlá akce', validTo: day(-2) });
    await mk({ title: 'Neaktivní', active: false });
    await mk({ title: 'Budoucí', validFrom: day(5) });
    const r = await owner.get('/api/v1/company/offers');
    expect(r.body.items.map((o: { title: string }) => o.title)).toEqual(['Vrtačka akce']);
    expect(r.body.items[0]).toMatchObject({ sponsored: true, isPromo: true, nearby: true });
    expect((await owner.get('/api/v1/company/offers?category=material')).body.items).toHaveLength(0);
    const o = await owner.post(`/api/v1/company/offers/${a.body.id}/open`).set(h());
    expect(o.body.url).toBe('https://example.com/vrtacka');
    expect((await admin.get('/api/v1/admin/offers')).body.items.find((x: { id: string }) => x.id === a.body.id).clicks).toBe(1);
    // Modul vypnutý přepínačem → API nabídek je zablokované.
    await admin.put('/api/v1/admin/flags/partner_offers').set(h()).send({ state: 'off' });
    expect((await owner.get('/api/v1/company/offers')).body.error.code).toBe('MODULE_DISABLED');
    await admin.put('/api/v1/admin/flags/partner_offers').set(h()).send({ state: 'on' });
  });

  it('automatizace: upozornění na termín stavby proběhne jednou (idempotence) a lze ji vypnout', async () => {
    const p = await owner.post('/api/v1/company/projects').set(h()).send({ name: 'Rychlá stavba', customer: { name: 'Z' }, address: 'Ulice 1', status: 'active', dueDate: day(3) });
    expect(p.status).toBe(201);
    const t = (await col.tenants().findOne({ _id: tenantId }))!;
    const first = await runTenantAutomations(t);
    expect(first.some((k: string) => k.startsWith('deadline:soon:'))).toBe(true);
    const second = await runTenantAutomations(t);
    expect(second.filter((k: string) => k.startsWith('deadline:'))).toHaveLength(0);
    expect(await getDb().collection('notifications').countDocuments({ tenantId, kind: 'automation.deadline' })).toBe(1);
    const s = (await owner.get('/api/v1/company/automations')).body;
    expect(s.recent[0].rule).toBe('deadlineWarning');
    expect((await owner.put('/api/v1/company/automations').set(h()).send({ ...s.settings, deadlineWarning: { enabled: false, days: 7 } })).status).toBe(200);
    expect((await worker.agent.put('/api/v1/company/automations').set(h()).send(s.settings)).status).toBe(403);
  });

  it('firemní přehled: widgety podle oprávnění, zaměstnanec nevidí finance ani cizí data', async () => {
    const o = await owner.get('/api/v1/company/dashboard');
    expect(o.status).toBe(200);
    expect(Object.keys(o.body.widgets).sort()).toEqual(['alerts', 'approvals', 'deadlines', 'expenses', 'materials', 'people', 'projects', 'revenue', 'tasks']);
    expect(o.body.widgets.deadlines.map((d: { name: string }) => d.name)).toContain('Rychlá stavba');
    expect(o.body.widgets.revenue.months).toHaveLength(6);
    const w = await worker.agent.get('/api/v1/company/dashboard');
    expect(w.body.widgets.revenue).toBeUndefined();
    expect(w.body.widgets.approvals).toBeUndefined();
    expect(w.body.widgets.projects?.recent ?? []).toHaveLength(0); // jen přiřazené stavby
    // Skrytý widget se nepočítá.
    const cfg = (await owner.get('/api/v1/company/config')).body.config;
    await owner.put('/api/v1/company/config').set(h()).send({ dashboard: cfg.dashboard.map((x: { id: string }) => (x.id === 'revenue' ? { ...x, hidden: true } : x)) });
    expect((await owner.get('/api/v1/company/dashboard')).body.widgets.revenue).toBeUndefined();
  });

  it('zálohy: vytvoření, ověření obnovou do dočasné DB a obnova dat jedné firmy (QA 13)', async () => {
    const plain = (await loggedInAdmin('admin')).agent;
    expect((await plain.post('/api/v1/admin/backups').set(h())).status).toBe(403);
    const c = await admin.post('/api/v1/admin/backups').set(h());
    expect(c.status).toBe(201);
    const id = c.body.id;
    const v = await admin.post(`/api/v1/admin/backups/${id}/verify`).set(h());
    expect(v.body).toEqual({ ok: true, mismatches: [] });
    expect((await getDb().admin().listDatabases()).databases.some((d) => d.name.startsWith('restore_check_'))).toBe(false);
    // Záloha je zašifrovaná – v úložišti nejsou čitelná data.
    const rec = await getDb().collection('backups').findOne({ _id: new ObjectId(id) });
    const { storage } = await import('../src/lib/storage.js');
    expect((await storage().get(rec!.key)).toString('latin1')).not.toContain('Rychlá stavba');

    // Ztráta dat firmy → obnova jen této firmy; druhá firma zůstane beze změny.
    const before = await getDb().collection('projects').countDocuments({ tenantId });
    expect(before).toBeGreaterThan(0);
    await getDb().collection('projects').deleteMany({ tenantId });
    await other.owner.post('/api/v1/company/projects').set(h()).send({ name: 'Nová po záloze', customer: { name: 'Y' }, address: 'A 1', status: 'active' });
    expect((await admin.post(`/api/v1/admin/backups/${id}/restore-tenant`).set(h()).send({ tenantId, confirm: 'špatně' })).body.error.code).toBe('CONFIRM');
    const r = await admin.post(`/api/v1/admin/backups/${id}/restore-tenant`).set(h()).send({ tenantId, confirm: tenantId });
    expect(r.status).toBe(200);
    expect(await getDb().collection('projects').countDocuments({ tenantId })).toBe(before);
    expect(await getDb().collection('projects').countDocuments({ tenantId: other.tenantId, name: 'Nová po záloze' })).toBe(1);
    const list = await admin.get('/api/v1/admin/backups');
    expect(list.body.items[0]).toMatchObject({ id, verifyResult: { ok: true } });
  });
});
