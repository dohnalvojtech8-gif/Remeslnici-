import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { col } from '../src/db.js';
import { deadlineState } from '../src/lib/projectAccess.js';
import { addEmployee, h, setupCompany, setupDb, teardownDb, type Agent } from './helpers.js';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

describe('Etapa 3 – stavby, přiřazení, úkoly, plánování, soubory', () => {
  let owner: Agent;
  let worker: { agent: Agent; id: string };
  let worker2: { agent: Agent; id: string };
  let manager: { agent: Agent; id: string };
  let other: Agent;
  let projectA: string;
  let projectB: string;

  beforeAll(async () => {
    await setupDb();
    const c = await setupCompany(undefined, 20);
    owner = c.owner;
    worker = await addEmployee(owner, { firstName: 'Petr', lastName: 'Zedník' });
    worker2 = await addEmployee(owner, { firstName: 'Josef', lastName: 'Tesař' });
    manager = await addEmployee(owner, { firstName: 'Marie', lastName: 'Vedoucí', role: 'site_manager' });
    other = (await setupCompany(undefined, 5)).owner;
  });
  afterAll(teardownDb);

  it('založení stavby a validace', async () => {
    const bad = await owner.post('/api/v1/company/projects').set(h()).send({ name: 'X' });
    expect(bad.status).toBe(400);
    const a = await owner.post('/api/v1/company/projects').set(h()).send({
      name: 'Rodinný dům Novák',
      customer: { name: 'Jan Novák', phone: '+420 777 111 222', email: 'novak@test.cz' },
      address: 'Lipová 12, Liberec',
      gps: { lat: 50.77, lng: 15.05 },
      startDate: day(-5),
      dueDate: day(3),
      budget: 1_250_000,
      requiredMaterials: [{ name: 'Cihla', qty: 2000, unit: 'ks' }],
      managerId: manager.id,
      status: 'active',
    });
    expect(a.status).toBe(201);
    expect(a.body.deadline).toBe('warning');
    expect(a.body.managerName).toBe('Marie Vedoucí');
    projectA = a.body.id;
    const b = await owner.post('/api/v1/company/projects').set(h()).send({ name: 'Rekonstrukce koupelny', customer: { name: 'Eva Malá' }, address: 'Husova 5, Jablonec', dueDate: day(-1) });
    expect(b.body.deadline).toBe('overdue');
    projectB = b.body.id;
    // Termín po uplynutí stavbu neuzavře – zůstává otevřená.
    const list = await owner.get('/api/v1/company/projects');
    expect(list.body.items.map((p: { id: string }) => p.id)).toEqual(expect.arrayContaining([projectA, projectB]));
    expect(list.body.items.find((p: { id: string }) => p.id === projectB).status).toBe('planned');
  });

  it('barevné stavy termínu', () => {
    const now = new Date('2026-06-10T10:00:00Z');
    expect(deadlineState({ status: 'active', dueDate: new Date('2026-06-30') }, 7, now).state).toBe('neutral');
    expect(deadlineState({ status: 'active', dueDate: new Date('2026-06-15') }, 7, now).state).toBe('warning');
    expect(deadlineState({ status: 'active', dueDate: new Date('2026-06-10') }, 7, now).state).toBe('warning');
    expect(deadlineState({ status: 'active', dueDate: new Date('2026-06-09') }, 7, now).state).toBe('overdue');
    expect(deadlineState({ status: 'completed', dueDate: new Date('2026-06-09') }, 7, now).state).toBe('done');
    expect(deadlineState({ status: 'active', dueDate: null }, 7, now).state).toBe('neutral');
  });

  it('QA 6: zaměstnanec vidí jen stavby, na které je přiřazen', async () => {
    let r = await worker.agent.get('/api/v1/company/projects');
    expect(r.body.items).toHaveLength(0);
    const asg = await owner.post(`/api/v1/company/projects/${projectA}/assignments`).set(h()).send({ userId: worker.id, from: day(0), to: day(4) });
    expect(asg.status).toBe(201);
    r = await worker.agent.get('/api/v1/company/projects');
    expect(r.body.items.map((p: { id: string }) => p.id)).toEqual([projectA]);
    expect((await worker.agent.get(`/api/v1/company/projects/${projectB}`)).status).toBe(404);
    expect((await worker.agent.get(`/api/v1/company/projects/${projectB}/tasks`)).status).toBe(404);
    // Zaměstnanec nesmí stavbu upravit ani přiřazovat.
    expect((await worker.agent.patch(`/api/v1/company/projects/${projectA}`).set(h()).send({ name: 'Hack' })).status).toBe(403);
    expect((await worker.agent.post(`/api/v1/company/projects/${projectA}/assignments`).set(h()).send({ userId: worker.id, from: day(10), to: day(11) })).status).toBe(403);
    // Upozornění o přiřazení
    const n = await worker.agent.get('/api/v1/company/notifications');
    expect(n.body.unread).toBeGreaterThan(0);
    expect(n.body.items[0].kind).toBe('plan.assigned');
    const me = await worker.agent.get('/api/v1/company/me');
    expect(me.body.unreadNotifications).toBe(n.body.unread);
    await worker.agent.post('/api/v1/company/notifications/read').set(h()).send({});
    expect((await worker.agent.get('/api/v1/company/notifications')).body.unread).toBe(0);
  });

  it('stavbyvedoucí vidí jen své stavby', async () => {
    const r = await manager.agent.get('/api/v1/company/projects');
    expect(r.body.items.map((p: { id: string }) => p.id)).toEqual([projectA]);
    expect((await manager.agent.get(`/api/v1/company/projects/${projectB}`)).status).toBe(404);
    const own = await manager.agent.post('/api/v1/company/projects').set(h()).send({ name: 'Garáž Svoboda', customer: { name: 'Svoboda' }, address: 'Krátká 1, Turnov' });
    expect(own.status).toBe(201);
    expect(own.body.managerId).toBe(manager.id);
  });

  it('kolize přiřazení vyžadují potvrzení a plán je ukazuje', async () => {
    const c = await owner.post(`/api/v1/company/projects/${projectB}/assignments`).set(h()).send({ userId: worker.id, from: day(2), to: day(6) });
    expect(c.status).toBe(409);
    expect(c.body.error.code).toBe('COLLISION');
    expect(c.body.error.details[0].projectName).toBe('Rodinný dům Novák');
    const ok = await owner.post(`/api/v1/company/projects/${projectB}/assignments`).set(h()).send({ userId: worker.id, from: day(2), to: day(6), confirm: true });
    expect(ok.status).toBe(201);
    const plan = await owner.get(`/api/v1/company/planning?from=${day(0)}&to=${day(6)}`);
    expect(plan.status).toBe(200);
    expect(plan.body.days).toHaveLength(7);
    expect(plan.body.collisions.some((x: { userId: string }) => x.userId === worker.id)).toBe(true);
    // Přesun v plánu jinému zaměstnanci
    const mv = await owner.post('/api/v1/company/planning/move').set(h()).send({ assignmentId: ok.body.id, userId: worker2.id });
    expect(mv.body).toMatchObject({ ok: true });
    const plan2 = await owner.get(`/api/v1/company/planning?from=${day(0)}&to=${day(6)}`);
    expect(plan2.body.collisions.some((x: { userId: string }) => x.userId === worker.id)).toBe(false);
    const n = await worker2.agent.get('/api/v1/company/notifications');
    expect(n.body.items[0].kind).toBe('plan.changed');
  });

  it('nepřítomnosti: žádost zaměstnance, schválení, kolize s plánem', async () => {
    const own = await worker.agent.post('/api/v1/company/leaves').set(h()).send({ type: 'vacation', from: day(3), to: day(4) });
    expect(own.status).toBe(201);
    expect(own.body.status).toBe('requested');
    expect(own.body.clashes).toBe(1);
    const forOther = await worker.agent.post('/api/v1/company/leaves').set(h()).send({ userId: worker2.id, type: 'sick', from: day(1), to: day(1) });
    expect(forOther.status).toBe(403);
    expect((await worker.agent.post(`/api/v1/company/leaves/${own.body.id}/decision`).set(h()).send({ decision: 'approved' })).status).toBe(403);
    const ok = await owner.post(`/api/v1/company/leaves/${own.body.id}/decision`).set(h()).send({ decision: 'approved' });
    expect(ok.status).toBe(200);
    const plan = await owner.get(`/api/v1/company/planning?from=${day(0)}&to=${day(6)}`);
    expect(plan.body.leaves).toHaveLength(1);
    expect(plan.body.collisions.some((x: { reason: string }) => x.reason.includes('nepřítomnosti'))).toBe(true);
    // Zaměstnanec vidí jen své nepřítomnosti
    const mine = await worker2.agent.get('/api/v1/company/leaves');
    expect(mine.body.items).toHaveLength(0);
  });

  it('úkoly: řešitel smí měnit jen stav', async () => {
    const t = await owner.post(`/api/v1/company/projects/${projectA}/tasks`).set(h()).send({ title: 'Vyzdít příčky', assigneeId: worker.id, priority: 'high', dueDate: day(2) });
    expect(t.status).toBe(201);
    expect(t.body.assigneeName).toBe('Petr Zedník');
    expect((await worker.agent.patch(`/api/v1/company/tasks/${t.body.id}`).set(h()).send({ title: 'Jiný' })).status).toBe(403);
    const done = await worker.agent.patch(`/api/v1/company/tasks/${t.body.id}`).set(h()).send({ status: 'done' });
    expect(done.status).toBe(200);
    expect(done.body.doneAt).toBeTruthy();
    const mine = await worker.agent.get('/api/v1/company/tasks/mine');
    expect(mine.body.items).toHaveLength(0);
    // Smazání úkolu jen s oprávněním
    expect((await worker.agent.delete(`/api/v1/company/tasks/${t.body.id}`).set(h())).status).toBe(403);
  });

  it('soubory: fotka ze stavby, dokument jen správce, kontrola obsahu a izolace', async () => {
    const up = await worker.agent.post(`/api/v1/company/files?kind=project&id=${projectA}&name=foto.png`).set(h()).set('Content-Type', 'image/png').send(PNG);
    expect(up.status).toBe(201);
    expect(up.body.category).toBe('photo');
    // Podvržený obsah
    const fake = await worker.agent.post(`/api/v1/company/files?kind=project&id=${projectA}`).set(h()).set('Content-Type', 'image/png').send(Buffer.from('<script>alert(1)</script>'));
    expect(fake.body.error.code).toBe('FILE_CONTENT');
    // Zaměstnanec nesmí nahrát dokument
    const doc = await worker.agent.post(`/api/v1/company/files?kind=project&id=${projectA}&category=document`).set(h()).set('Content-Type', 'application/pdf').send(Buffer.from('%PDF-1.4 test'));
    expect(doc.status).toBe(403);
    const doc2 = await owner.post(`/api/v1/company/files?kind=project&id=${projectA}&category=document&name=smlouva.pdf`).set(h()).set('Content-Type', 'application/pdf').send(Buffer.from('%PDF-1.4 test'));
    expect(doc2.status).toBe(201);
    // Stažení
    const dl = await owner.get(up.body.url).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(dl.status).toBe(200);
    expect(Buffer.compare(dl.body, PNG)).toBe(0);
    // Zaměstnanec bez přístupu ke stavbě B nevidí její soubory; cizí firma nic.
    expect((await worker2.agent.get(up.body.url)).status).toBe(404);
    expect((await other.get(up.body.url)).status).toBe(404);
    expect((await other.get(`/api/v1/company/files?kind=project&id=${projectA}`)).status).toBe(404);
    const list = await owner.get(`/api/v1/company/files?kind=project&id=${projectA}`);
    expect(list.body.items).toHaveLength(2);
    // Mazání: autor ano, jiný zaměstnanec ne
    expect((await worker.agent.delete(`/api/v1/company/files/${doc2.body.id}`).set(h())).status).toBe(403);
    expect((await worker.agent.delete(`/api/v1/company/files/${up.body.id}`).set(h())).status).toBe(204);
    expect((await owner.get(up.body.url)).status).toBe(404);
  });

  it('uzavření stavby jen ručně, historie a ochrana před smazáním', async () => {
    expect((await worker.agent.post(`/api/v1/company/projects/${projectA}/status`).set(h()).send({ status: 'completed' })).status).toBe(403);
    const done = await manager.agent.post(`/api/v1/company/projects/${projectA}/status`).set(h()).send({ status: 'completed' });
    expect(done.status).toBe(200);
    const p = await owner.get(`/api/v1/company/projects/${projectA}`);
    expect(p.body.deadline).toBe('done');
    expect((await owner.patch(`/api/v1/company/projects/${projectA}`).set(h()).send({ name: 'Nový' })).body.error.code).toBe('CLOSED');
    const hist = await owner.get(`/api/v1/company/projects/${projectA}/history`);
    const actions = hist.body.items.map((x: { action: string }) => x.action);
    expect(actions).toEqual(expect.arrayContaining(['project.created', 'project.assigned', 'project.completed', 'task.created', 'file.uploaded']));
    const del = await owner.delete(`/api/v1/company/projects/${projectA}`).set(h());
    expect(del.status).toBe(409);
    // Cizí firma stavbu nevidí ani nezmění
    expect((await other.get(`/api/v1/company/projects/${projectA}`)).status).toBe(404);
    expect((await other.patch(`/api/v1/company/projects/${projectA}`).set(h()).send({ name: 'X' })).status).toBe(404);
    expect(await col.projects().countDocuments({ name: 'X' })).toBe(0);
  });

  it('modul plánování lze vypnout – API vrací 403', async () => {
    const c = await setupCompany(['attendance'], 5);
    const r = await c.owner.get(`/api/v1/company/planning?from=${day(0)}&to=${day(6)}`);
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('MODULE_DISABLED');
  });
});
