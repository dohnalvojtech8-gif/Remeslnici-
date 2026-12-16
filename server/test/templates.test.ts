import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { col } from '../src/db.js';
import { renderEmail } from '../src/lib/emailRender.js';
import { agent, createPlan, createTenant, h, loggedInAdmin, setupDb, teardownDb, type Agent } from './helpers.js';

describe('E-mailové šablony, QR a instalační balíček', () => {
  let admin: Agent;
  beforeAll(async () => {
    await setupDb();
    admin = (await loggedInAdmin()).agent;
    await createPlan(admin);
  });
  afterAll(teardownDb);

  it('proměnné jsou escapované a nebezpečné odkazy se nevykreslí', () => {
    const out = renderEmail({ subject: 'Ahoj {{companyName}}', body: 'Firma {{companyName}}\n\n[klik](javascript:alert(1)) [[Tlačítko|https://ok.cz]]', vars: { companyName: '<script>x</script>' }, primaryColor: '#B76B45' });
    expect(out.html).not.toContain('<script>x');
    expect(out.html).toContain('&lt;script&gt;');
    expect(out.html).not.toContain('javascript:');
    expect(out.html).toContain('href="https://ok.cz"');
  });

  it('výchozí šablony existují a úprava vytváří verzi', async () => {
    const list = await admin.get('/api/v1/admin/email-templates');
    expect(list.body.items.length).toBeGreaterThanOrEqual(10);
    const t = list.body.items.find((x: { key: string }) => x.key === 'account_suspended');
    const bad = await admin.put(`/api/v1/admin/email-templates/${t._id}`).set(h()).send({ name: t.name, subject: t.subject, body: '{{neexistuje}}', primaryColor: '#B76B45' });
    expect(bad.body.error.code).toBe('UNKNOWN_VARIABLES');
    const ok = await admin.put(`/api/v1/admin/email-templates/${t._id}`).set(h()).send({ name: t.name, subject: 'Pozastaveno: {{companyName}}', body: t.body, primaryColor: '#557565' });
    expect(ok.body.version).toBe(2);
    const detail = await admin.get(`/api/v1/admin/email-templates/${t._id}`);
    expect(detail.body.versions).toHaveLength(1);
    const prev = await admin.post('/api/v1/admin/email-templates/preview').set(h()).send({ key: 'account_suspended', subject: 'X {{companyName}}', body: 'Y', primaryColor: '#557565' });
    expect(prev.body.subject).toBe('X [Název firmy]');
    const test = await admin.post(`/api/v1/admin/email-templates/${t._id}/test`).set(h()).send({ to: 'test@test.cz' });
    expect(test.body.status).toBe('logged');
  });

  it('nová varianta se po aktivaci použije pro odesílání', async () => {
    const r = await admin.post('/api/v1/admin/email-templates').set(h()).send({ key: 'account_restored', variant: 'krátká', name: 'Obnovení – krátká', subject: 'Zpět online: {{companyName}}', body: 'Hotovo.', primaryColor: '#B76B45' });
    expect(r.status).toBe(201);
    await admin.post(`/api/v1/admin/email-templates/${r.body._id}/activate`).set(h()).send({});
    const t = await createTenant(admin, { sendEmail: false });
    await admin.post(`/api/v1/admin/tenants/${t.tenantId}/suspend`).set(h()).send({ reason: 'x x x', notify: false });
    await admin.post(`/api/v1/admin/tenants/${t.tenantId}/restore`).set(h()).send({ notify: true });
    const mail = await col.emailLog().findOne({ tenantId: t.tenantId, templateKey: 'account_restored' });
    expect(mail!.subject).toMatch(/^Zpět online:/);
  });

  it('veřejný QR kód aplikace a instalační PDF', async () => {
    const qr = await agent().get('/api/v1/public/qr/employee-app.svg').buffer(true).parse((res, cb) => {
      let s = '';
      res.on('data', (c: Buffer) => (s += c.toString()));
      res.on('end', () => cb(null, s));
    });
    expect(qr.status).toBe(200);
    expect(qr.body as string).toContain('<svg');
    const png = await agent().get('/api/v1/public/qr/employee-app.png');
    expect(png.headers['content-type']).toBe('image/png');
    const t = await createTenant(admin);
    const q = await admin.post(`/api/v1/admin/tenants/${t.tenantId}/install-package/qr`).set(h()).send({ key: t.key });
    expect(q.body.activationQr).toMatch(/^data:image\/png/);
    expect(q.body.activationUrl).toContain('#klic=');
    const pdf = await admin
      .post(`/api/v1/admin/tenants/${t.tenantId}/install-package/pdf`)
      .set(h())
      .send({ key: t.key })
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(pdf.status).toBe(200);
    expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    const wrong = await admin.post(`/api/v1/admin/tenants/${t.tenantId}/install-package/pdf`).set(h()).send({ key: 'RMSL-AAAAA-AAAAA-AAAAA-AAAAA-AAAAA' });
    expect(wrong.status).toBe(400);
  });
});
