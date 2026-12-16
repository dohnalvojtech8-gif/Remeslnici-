import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { col } from '../src/db.js';
import { addEmployee, agent, h, PASSWORD, setupCompany, setupDb, teardownDb, type Agent } from './helpers.js';

describe('Etapa 2 – zaměstnanci, pozvánky, role a oprávnění (QA bod 5)', () => {
  let owner: Agent;
  let admin: Agent;
  let tenantId: string;
  beforeAll(async () => {
    await setupDb();
    const c = await setupCompany(['attendance', 'materials'], 5);
    owner = c.owner;
    admin = c.admin;
    tenantId = c.tenant.tenantId;
  });
  afterAll(teardownDb);

  it('majitel má výchozí role a všechna oprávnění', async () => {
    const r = await owner.get('/api/v1/company/roles');
    expect(r.body.items.map((x: { key: string }) => x.key)).toEqual(expect.arrayContaining(['owner', 'admin', 'site_manager', 'lead', 'employee']));
    const me = await owner.get('/api/v1/company/me');
    expect(me.body.permissions).toContain('employees:create');
    // Moduly mimo tarif nejsou dostupné ani majiteli.
    expect(me.body.permissions).not.toContain('finance:view');
    expect(me.body.nav.map((n: { id: string }) => n.id)).not.toContain('finance');
  });

  it('pozvánka kódem je jednorázová a zaměstnanec se přihlásí', async () => {
    const c = await owner.post('/api/v1/company/employees').set(h()).send({ firstName: 'Jan', lastName: 'Tesař', role: 'employee', email: 'tesar@test.cz', position: 'Tesař' });
    expect(c.status).toBe(201);
    expect(c.body.hasAccount).toBe(false);
    const inv = await owner.post(`/api/v1/company/employees/${c.body.id}/invite`).set(h()).send({ channel: 'code' });
    expect(inv.body.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(inv.body.qr).toMatch(/^data:image\/png/);
    const v = await agent().post('/api/v1/invitations/verify').set(h()).send({ code: inv.body.code });
    expect(v.body.firstName).toBe('Jan');
    const wrong = await agent().post('/api/v1/invitations/accept').set(h()).send({ code: inv.body.code, email: 'jiny@test.cz', password: PASSWORD });
    expect(wrong.body.error.code).toBe('EMAIL_MISMATCH');
    const ok = await agent().post('/api/v1/invitations/accept').set(h()).send({ code: inv.body.code, email: 'tesar@test.cz', password: PASSWORD });
    expect(ok.status).toBe(201);
    const again = await agent().post('/api/v1/invitations/accept').set(h()).send({ code: inv.body.code, email: 'tesar@test.cz', password: PASSWORD });
    expect(again.status).toBe(400);
    const login = await agent().post('/api/v1/auth/login').set(h()).send({ email: 'tesar@test.cz', password: PASSWORD });
    expect(login.status).toBe(200);
  });

  it('zaměstnanec nemá přístup ke správě – role omezují přístup na serveru', async () => {
    const e = await addEmployee(owner);
    const list = await e.agent.get('/api/v1/company/employees');
    expect(list.body.items).toHaveLength(1); // jen sám sebe
    expect((await e.agent.post('/api/v1/company/employees').set(h()).send({ firstName: 'X', lastName: 'Y', role: 'employee' })).status).toBe(403);
    expect((await e.agent.get('/api/v1/company/roles')).status).toBe(403);
    expect((await e.agent.put('/api/v1/company/roles/employee').set(h()).send({ name: 'x', permissions: [], projectScope: 'all' })).status).toBe(403);
    expect((await e.agent.put('/api/v1/company/config').set(h()).send({ defaultScreen: 'home' })).status).toBe(403);
  });

  it('úprava oprávnění role se projeví (relace jsou obnoveny)', async () => {
    const e = await addEmployee(owner);
    const roles = await owner.get('/api/v1/company/roles');
    const emp = roles.body.items.find((x: { key: string }) => x.key === 'employee');
    const r = await owner.put('/api/v1/company/roles/employee').set(h()).send({ name: emp.name, permissions: [...emp.permissions, 'employees:view'], projectScope: 'assigned' });
    expect(r.status).toBe(200);
    expect((await e.agent.get('/api/v1/company/employees')).status).toBe(401); // relace zneplatněna
    const a = agent();
    await a.post('/api/v1/auth/login').set(h()).send({ email: e.email, password: PASSWORD });
    expect((await a.get('/api/v1/company/employees')).body.items.length).toBeGreaterThan(1);
    expect((await owner.put('/api/v1/company/roles/owner').set(h()).send({ name: 'x', permissions: [], projectScope: 'all' })).status).toBe(403);
  });

  it('administrátor nesmí přidělit roli administrátora ani měnit majitele', async () => {
    const a = await addEmployee(owner, { role: 'admin' });
    const r = await a.agent.post('/api/v1/company/employees').set(h()).send({ firstName: 'A', lastName: 'B', role: 'admin' });
    expect(r.status).toBe(403);
    const ownerUser = await col.users().findOne({ tenantId, role: 'owner' });
    const r2 = await a.agent.patch(`/api/v1/company/employees/${ownerUser!._id!.toHexString()}`).set(h()).send({ active: false });
    expect(r2.status).toBe(403);
  });

  it('limit licencovaných zaměstnanců je vynucen', async () => {
    const n = await col.users().countDocuments({ tenantId, active: true });
    expect(n).toBe(5);
    const r = await owner.post('/api/v1/company/employees').set(h()).send({ firstName: 'Nad', lastName: 'Limit', role: 'employee' });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('SEAT_LIMIT');
  });

  it('deaktivace zaměstnance ukončí jeho relace', async () => {
    const users = await owner.get('/api/v1/company/employees');
    const emp = users.body.items.find((u: { role: string; hasAccount: boolean }) => u.role === 'employee' && u.hasAccount);
    const a = agent();
    await a.post('/api/v1/auth/login').set(h()).send({ email: emp.email, password: PASSWORD });
    expect((await a.get('/api/v1/company/me')).status).toBe(200);
    await owner.patch(`/api/v1/company/employees/${emp.id}`).set(h()).send({ active: false });
    expect((await a.get('/api/v1/company/me')).status).toBe(401);
    expect((await agent().post('/api/v1/auth/login').set(h()).send({ email: emp.email, password: PASSWORD })).status).toBe(401);
  });

  it('přizpůsobení menu nemůže odemknout nepovolený modul', async () => {
    const r = await owner.put('/api/v1/company/config').set(h()).send({ menu: [{ id: 'finance' }, { id: 'home' }, { id: 'employees', hidden: true }], defaultScreen: 'home' });
    expect(r.status).toBe(200);
    const me = await owner.get('/api/v1/company/me');
    const ids = me.body.nav.map((n: { id: string }) => n.id);
    expect(ids).not.toContain('finance');
    expect(ids).not.toContain('employees');
    expect(ids[0]).toBe('home');
    expect((await owner.put('/api/v1/company/config').set(h()).send({ menu: [{ id: 'home', hidden: true }] })).status).toBe(400);
  });

  it('zaměstnance jiné firmy nelze upravit ani pozvat', async () => {
    const other = await setupCompany();
    const e = await addEmployee(other.owner);
    expect((await owner.patch(`/api/v1/company/employees/${e.id}`).set(h()).send({ firstName: 'Hack' })).status).toBe(404);
    expect((await owner.post(`/api/v1/company/employees/${e.id}/invite`).set(h()).send({ channel: 'code' })).status).toBe(404);
    void admin;
  });
});
