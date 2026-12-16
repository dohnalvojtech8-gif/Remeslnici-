import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { col } from '../db.js';
import { audit } from '../lib/audit.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { findVariables, renderEmail } from '../lib/emailRender.js';
import { sendEmail } from '../lib/mailer.js';
import { TEMPLATE_DEFAULTS, TEMPLATE_META } from '../lib/templateDefaults.js';
import { parse, zColor, zEmail } from '../lib/validate.js';
import { oid, requireAdmin } from '../middleware/auth.js';
import { TEMPLATE_KEYS, type EmailTemplate, type TemplateKey } from '../types.js';

export const emailTemplatesRouter = Router();
emailTemplatesRouter.use(requireAdmin());

/** Ukázkové hodnoty pro náhled – jasně označené jako vzor, ne reálná data. */
function sampleVars(key: TemplateKey): Record<string, string> {
  const s: Record<string, string> = {
    companyName: '[Název firmy]',
    contactName: '[Kontaktní osoba]',
    tenantId: 'T-XXXXXXXX',
    email: '[e-mail]',
    planName: '[Tarif]',
    expiresAt: '[datum expirace]',
    appUrl: config.appUrl,
    employeeAppUrl: config.employeeAppUrl,
    activationKey: 'RMSL-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX',
    activationUrl: `${config.appUrl}/aktivace`,
    licenseId: 'LIC-XXXXXXXXXX',
    ownerName: '[Jméno majitele]',
    loginUrl: `${config.appUrl}/firma/prihlaseni`,
    daysLeft: '7',
    amount: '[částka]',
    dueDate: '[splatnost]',
    previousExpiresAt: '[předchozí expirace]',
    reason: '[důvod]',
    name: '[Jméno]',
    resetUrl: `${config.appUrl}/obnova-hesla`,
    validMinutes: '60',
    previousPlanName: '[Předchozí tarif]',
    code: '123456',
    message: '[Text zprávy]',
  };
  void key;
  return s;
}

const zTemplateBody = z.object({
  name: z.string().trim().min(2).max(120),
  subject: z.string().trim().min(2).max(200),
  body: z.string().min(1).max(20000),
  logoUrl: z.url().optional().or(z.literal('')),
  primaryColor: zColor,
});

function checkVars(key: TemplateKey, subject: string, body: string) {
  const allowed = TEMPLATE_META[key].variables;
  const unknown = findVariables(subject + '\n' + body).filter((v) => !allowed.includes(v));
  if (unknown.length) throw badRequest('UNKNOWN_VARIABLES', `Neznámé proměnné: ${unknown.join(', ')}`, { allowed });
}

emailTemplatesRouter.get('/', async (_req, res) => {
  const templates = await col.emailTemplates().find().sort({ key: 1, variant: 1 }).toArray();
  res.json({
    keys: TEMPLATE_KEYS.map((k) => ({ key: k, ...TEMPLATE_META[k] })),
    items: templates,
  });
});

emailTemplatesRouter.get('/:id', async (req, res) => {
  const t = await col.emailTemplates().findOne({ _id: oid(req.params.id as string) });
  if (!t) throw notFound();
  const versions = await col.emailTemplateVersions().find({ templateId: t._id }).sort({ version: -1 }).limit(50).toArray();
  res.json({ template: t, versions, meta: TEMPLATE_META[t.key] });
});

/** Nová varianta šablony. */
emailTemplatesRouter.post('/', async (req, res) => {
  const b = parse(zTemplateBody.extend({ key: z.enum(TEMPLATE_KEYS), variant: z.string().trim().min(1).max(40) }), req.body);
  checkVars(b.key, b.subject, b.body);
  if (await col.emailTemplates().findOne({ key: b.key, variant: b.variant })) throw conflict('VARIANT_EXISTS', 'Varianta s tímto názvem již existuje');
  const doc: EmailTemplate = { ...b, logoUrl: b.logoUrl || undefined, active: false, version: 1, updatedAt: new Date(), updatedBy: req.actor!.email! };
  const { insertedId } = await col.emailTemplates().insertOne(doc);
  await col.emailTemplateVersions().insertOne({ templateId: insertedId, version: 1, subject: b.subject, body: b.body, logoUrl: doc.logoUrl, primaryColor: b.primaryColor, savedAt: new Date(), savedBy: req.actor!.email! });
  await audit(req.actor!, 'email_template.created', { target: `${b.key}/${b.variant}`, ip: req.ip });
  res.status(201).json(await col.emailTemplates().findOne({ _id: insertedId }));
});

/** Uložení úpravy – každá verze se archivuje (historie úprav). */
emailTemplatesRouter.put('/:id', async (req, res) => {
  const id = oid(req.params.id as string);
  const t = await col.emailTemplates().findOne({ _id: id });
  if (!t) throw notFound();
  const b = parse(zTemplateBody, req.body);
  checkVars(t.key, b.subject, b.body);
  const version = t.version + 1;
  const now = new Date();
  await col.emailTemplates().updateOne({ _id: id }, { $set: { ...b, logoUrl: b.logoUrl || undefined, version, updatedAt: now, updatedBy: req.actor!.email! } });
  await col.emailTemplateVersions().insertOne({ templateId: id, version, subject: b.subject, body: b.body, logoUrl: b.logoUrl || undefined, primaryColor: b.primaryColor, savedAt: now, savedBy: req.actor!.email! });
  await audit(req.actor!, 'email_template.updated', { target: `${t.key}/${t.variant}`, ip: req.ip, detail: { version } });
  res.json(await col.emailTemplates().findOne({ _id: id }));
});

/** Nastaví variantu jako aktivní (používanou při automatickém odesílání). */
emailTemplatesRouter.post('/:id/activate', async (req, res) => {
  const id = oid(req.params.id as string);
  const t = await col.emailTemplates().findOne({ _id: id });
  if (!t) throw notFound();
  await col.emailTemplates().updateMany({ key: t.key, _id: { $ne: id } }, { $set: { active: false } });
  await col.emailTemplates().updateOne({ _id: id }, { $set: { active: true } });
  await audit(req.actor!, 'email_template.activated', { target: `${t.key}/${t.variant}`, ip: req.ip });
  res.json({ ok: true });
});

emailTemplatesRouter.post('/:id/restore-default', async (req, res) => {
  const id = oid(req.params.id as string);
  const t = await col.emailTemplates().findOne({ _id: id });
  if (!t) throw notFound();
  res.json({ ...TEMPLATE_DEFAULTS[t.key], primaryColor: '#B76B45' });
});

/** Náhled (neukládá) – vykreslí šablonu se vzorovými hodnotami. */
emailTemplatesRouter.post('/preview', async (req, res) => {
  const b = parse(zTemplateBody.partial({ name: true }).extend({ key: z.enum(TEMPLATE_KEYS) }), req.body);
  const out = renderEmail({ subject: b.subject, body: b.body, vars: sampleVars(b.key), primaryColor: b.primaryColor, logoUrl: b.logoUrl || undefined });
  res.json({ ...out, unknownVariables: findVariables(b.subject + '\n' + b.body).filter((v) => !TEMPLATE_META[b.key].variables.includes(v)) });
});

/** Odeslání testovacího e-mailu (vzorové hodnoty). */
emailTemplatesRouter.post('/:id/test', async (req, res) => {
  const { to } = parse(z.object({ to: zEmail }), req.body);
  const t = await col.emailTemplates().findOne({ _id: oid(req.params.id as string) });
  if (!t) throw notFound();
  const out = renderEmail({ subject: `[TEST] ${t.subject}`, body: t.body, vars: sampleVars(t.key), primaryColor: t.primaryColor, logoUrl: t.logoUrl });
  const r = await sendEmail({ to, ...out, templateKey: t.key, category: 'test' });
  await audit(req.actor!, 'email_template.test_sent', { target: `${t.key}/${t.variant}`, ip: req.ip, detail: { to, status: r.status } });
  res.json(r);
});
