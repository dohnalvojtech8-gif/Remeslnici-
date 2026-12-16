import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addEmployee, h, setupCompany, setupDb, teardownDb, type Agent } from './helpers.js';

const day = (o: number) => new Date(Date.now() + o * 86_400_000).toISOString().slice(0, 10);

describe('Zaměstnanecká aplikace – můj plán a offline fronta', () => {
  let owner: Agent;
  let worker: { agent: Agent; id: string };
  let worker2: { agent: Agent; id: string };
  let project: string;

  beforeAll(async () => {
    await setupDb();
    owner = (await setupCompany(undefined, 20)).owner;
    worker = await addEmployee(owner, { firstName: 'Petr', lastName: 'Zedník' });
    worker2 = await addEmployee(owner, { firstName: 'Josef', lastName: 'Tesař' });
    project = (await owner.post('/api/v1/company/projects').set(h()).send({ name: 'Dům Lipová', customer: { name: 'Novák' }, address: 'Lipová 1', status: 'active', gps: { lat: 50.1, lng: 15.2 } })).body.id;
    await owner.post(`/api/v1/company/projects/${project}/assignments`).set(h()).send({ userId: worker.id, from: day(-1), to: day(3), note: 'Zdění 1. NP' });
    await owner.post('/api/v1/company/leaves').set(h()).send({ userId: worker.id, type: 'vacation', from: day(5), to: day(6) });
  });
  afterAll(teardownDb);

  it('můj plán vrací jen vlastní přiřazení a nepřítomnosti', async () => {
    const r = await worker.agent.get(`/api/v1/company/schedule/mine?from=${day(0)}&to=${day(7)}`);
    expect(r.status).toBe(200);
    expect(r.body.assignments).toHaveLength(1);
    expect(r.body.assignments[0].project).toMatchObject({ name: 'Dům Lipová', address: 'Lipová 1', gps: { lat: 50.1, lng: 15.2 } });
    expect(r.body.assignments[0].note).toBe('Zdění 1. NP');
    expect(r.body.leaves).toHaveLength(1);
    const other = await worker2.agent.get(`/api/v1/company/schedule/mine?from=${day(0)}&to=${day(7)}`);
    expect(other.body.assignments).toHaveLength(0);
    expect(other.body.leaves).toHaveLength(0);
    expect((await worker.agent.get(`/api/v1/company/schedule/mine?from=${day(0)}&to=${day(90)}`)).status).toBe(400);
  });

  it('přehraná offline fronta (příchod → přestávka → odchod) se nezapíše dvakrát a drží původní časy', async () => {
    const a = worker.agent;
    const t0 = new Date(Date.now() - 3 * 3600_000);
    const t1 = new Date(t0.getTime() + 60 * 60_000);
    const t2 = new Date(t1.getTime() + 30 * 60_000);
    const t3 = new Date(t2.getTime() + 60 * 60_000);
    const queue = [
      ['/clock-in', { projectId: project, at: t0.toISOString(), clientId: 'app-q-in-0001' }],
      ['/break', { action: 'start', at: t1.toISOString(), clientId: 'app-q-bs-0001' }],
      ['/break', { action: 'end', at: t2.toISOString(), clientId: 'app-q-be-0001' }],
      ['/clock-out', { at: t3.toISOString(), clientId: 'app-q-out-0001' }],
    ] as const;
    for (const [path, body] of queue) expect((await a.post(`/api/v1/company/attendance${path}`).set(h()).send(body)).status).toBeLessThan(300);
    // Druhé přehrání celé fronty (např. ztracená odpověď) – vše jsou duplicity.
    for (const [path, body] of queue) {
      const r = await a.post(`/api/v1/company/attendance${path}`).set(h()).send(body);
      expect(r.status).toBe(200);
      expect(r.body.duplicate).toBe(true);
    }
    const list = await a.get(`/api/v1/company/attendance?from=${day(-1)}&to=${day(0)}`);
    expect(list.body.items).toHaveLength(1);
    const rec = list.body.items[0];
    expect(new Date(rec.start).getTime()).toBe(t0.getTime());
    expect(new Date(rec.end).getTime()).toBe(t3.getTime());
    expect(rec.breaks).toEqual([{ start: t1.toISOString(), end: t2.toISOString() }]);
    expect(rec.workedMinutes).toBe(120);
  });
});
