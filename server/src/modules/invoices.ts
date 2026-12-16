import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Router, type Request } from 'express';
import type { ObjectId } from '../lib/docstore.js';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { col, getDb } from '../db.js';
import { audit } from '../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { can, requirePerm } from '../lib/permissions.js';
import { dayEnd, dayStart, getAccessibleProject, oidParam, seesAllProjects, assignedProjectIds, userName } from '../lib/projectAccess.js';
import { parse, zDate } from '../lib/validate.js';
import type { BillingSettings, Invoice, InvoiceItem, InvoiceTotals, Project, Tenant, VatRate } from '../types.js';
import { csv } from './attendance.js';

/**
 * Etapa 5 – vydané faktury: koncept → vystavená (číslo z řady) → uhrazená,
 * případně stornovaná. Částky počítá vždy server.
 */
export const invoicesRouter = Router();

const require = createRequire(import.meta.url);
const FONT_DIR = path.join(path.dirname(require.resolve('dejavu-fonts-ttf/package.json')), 'ttf');

export const DEFAULT_BILLING: BillingSettings = { vatPayer: true, dueDays: 14, bankAccount: null, iban: null, numberPrefix: null, invoiceNote: null, defaultHourlyCost: null };
export const billingOf = (t: Tenant): BillingSettings => ({ ...DEFAULT_BILLING, ...(t.billing ?? {}) });

const r2 = (n: number) => Math.round(n * 100) / 100;

export function computeTotals(items: InvoiceItem[], vatPayer: boolean): InvoiceTotals {
  const by = new Map<VatRate, { base: number; vat: number }>();
  for (const it of items) {
    const rate: VatRate = vatPayer ? it.vatRate : 0;
    const base = r2(it.qty * it.unitPrice);
    const cur = by.get(rate) ?? { base: 0, vat: 0 };
    cur.base = r2(cur.base + base);
    by.set(rate, cur);
  }
  // DPH se počítá ze součtu základu za sazbu (zaokrouhlení na haléře).
  const byRate = [...by.entries()].sort((a, b) => b[0] - a[0]).map(([rate, v]) => ({ rate, base: v.base, vat: r2((v.base * rate) / 100) }));
  const base = r2(byRate.reduce((s, x) => s + x.base, 0));
  const vat = r2(byRate.reduce((s, x) => s + x.vat, 0));
  return { base, vat, total: r2(base + vat), byRate };
}

const zItem = z.object({
  text: z.string().trim().min(1).max(300),
  qty: z.number().positive().max(1_000_000),
  unit: z.string().trim().max(12).default('ks'),
  unitPrice: z.number().min(-10_000_000).max(10_000_000),
  vatRate: z.union([z.literal(0), z.literal(12), z.literal(21)]).default(21),
});
const zInvoice = z.object({
  customer: z.object({
    name: z.string().trim().min(2).max(160),
    ico: z.literal('').transform(() => null).or(z.string().transform((s) => s.replace(/\s/g, '')).pipe(z.string().regex(/^\d{8}$/, 'IČO má 8 číslic'))).nullable().optional(),
    dic: z.string().trim().max(14).nullable().optional(),
    address: z.string().trim().max(300).nullable().optional(),
    email: z.string().trim().max(160).nullable().optional(),
  }),
  projectId: z.string().length(24).nullable().optional(),
  issueDate: zDate.optional(),
  taxableDate: zDate.optional(),
  dueDate: zDate.optional(),
  items: z.array(zItem).min(1).max(200),
  note: z.string().trim().max(1000).nullable().optional(),
});

/** Faktury vidí jen ten, kdo vidí všechny stavby, nebo jen faktury svých staveb. */
export async function invoiceScope(req: Request): Promise<Record<string, unknown>> {
  if (seesAllProjects(req)) return {};
  return { projectId: { $in: await assignedProjectIds(req) } };
}

export function invoiceState(i: Pick<Invoice, 'status' | 'dueDate'>, now = new Date()) {
  if (i.status === 'issued' && i.dueDate < dayStart(now)) return 'overdue';
  return i.status;
}

const STATE_LABEL: Record<string, string> = { draft: 'Koncept', issued: 'Vystavená', overdue: 'Po splatnosti', paid: 'Uhrazená', cancelled: 'Stornovaná' };

function publicInvoice(i: Invoice, projects: Map<string, string>) {
  const state = invoiceState(i);
  return {
    id: i._id!.toHexString(),
    number: i.number,
    variableSymbol: i.variableSymbol,
    status: i.status,
    state,
    stateLabel: STATE_LABEL[state],
    customer: i.customer,
    projectId: i.projectId?.toHexString() ?? null,
    projectName: i.projectId ? (projects.get(i.projectId.toHexString()) ?? null) : null,
    issueDate: i.issueDate,
    taxableDate: i.taxableDate,
    dueDate: i.dueDate,
    items: i.items,
    vatPayer: i.vatPayer,
    totals: i.totals,
    payments: i.payments.map((p) => ({ ...p })),
    paid: i.paid,
    remaining: r2(i.totals.total - i.paid),
    paidAt: i.paidAt ?? null,
    note: i.note ?? null,
    supplier: i.supplier ?? null,
    cancelReason: i.cancelReason ?? null,
    history: i.history,
    createdAt: i.createdAt,
  };
}

async function projectNames(req: Request, ids: (ObjectId | null | undefined)[]) {
  const list = ids.filter((x): x is ObjectId => !!x);
  if (!list.length) return new Map<string, string>();
  const ps = await req.scope!.find<Project>('projects', { _id: { $in: list } }).project<{ _id: ObjectId; name: string }>({ name: 1 }).toArray();
  return new Map(ps.map((p) => [p._id.toHexString(), p.name]));
}

export async function loadInvoice(req: Request) {
  const i = await req.scope!.findOne<Invoice>('invoices', { _id: oidParam(req.params.id), ...(await invoiceScope(req)) });
  if (!i) throw notFound('Faktura nenalezena');
  return i;
}

const hist = (req: Request, action: string, note?: string | null) => ({ at: new Date(), by: req.user!._id.toHexString(), byName: userName(req.user!), action, note: note ?? null });

// ---------------------------------------------------------------- fakturační údaje

invoicesRouter.get('/billing', async (req, res) => {
  if (!can(req, 'invoices:view') && !can(req, 'finance:view')) throw forbidden('PERMISSION', 'Nemáte oprávnění');
  const t = req.tenant!;
  res.json({ billing: billingOf(t), company: { name: t.companyName, ico: t.ico, dic: t.dic ?? null, address: t.address }, canEdit: can(req, 'invoices:update') || can(req, 'finance:manage') });
});

const zBilling = z.object({
  bankAccount: z.string().transform((s) => s.replace(/\s/g, '')).pipe(z.string().regex(/^(\d{1,6}-)?\d{2,10}\/\d{4}$/, 'Číslo účtu ve tvaru 123456789/0100')).nullable().optional().or(z.literal('').transform(() => null)),
  iban: z.string().transform((x) => x.replace(/\s/g, '').toUpperCase()).pipe(z.string().regex(/^([A-Z]{2}\d{2}[A-Z0-9]{10,30})?$/, 'Neplatný IBAN')).transform((x) => x || null).nullable().optional(),
  vatPayer: z.boolean(),
  dueDays: z.number().int().min(0).max(120),
  numberPrefix: z.string().transform((s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 6)).nullable().optional(),
  invoiceNote: z.string().trim().max(500).nullable().optional(),
  defaultHourlyCost: z.number().min(0).max(100_000).nullable().optional(),
});

invoicesRouter.put('/billing', async (req, res) => {
  if (!can(req, 'invoices:update') && !can(req, 'finance:manage')) throw forbidden('PERMISSION', 'Nemáte oprávnění');
  const b = parse(zBilling, req.body);
  await col.tenants().updateOne({ _id: req.tenant!._id }, { $set: { billing: b, updatedAt: new Date() } });
  await audit(req.actor!, 'billing.updated', { tenantId: req.tenant!._id, ip: req.ip, detail: b });
  res.json({ billing: { ...DEFAULT_BILLING, ...b } });
});

// ---------------------------------------------------------------- faktury

invoicesRouter.get('/invoices', requirePerm('invoices:view'), async (req, res) => {
  const q = parse(z.object({
    state: z.enum(['draft', 'issued', 'overdue', 'paid', 'cancelled', 'unpaid']).optional(),
    projectId: z.string().length(24).optional(),
    from: zDate.optional(),
    to: zDate.optional(),
    search: z.string().trim().max(80).optional(),
  }), req.query);
  const f: Record<string, unknown> = { ...(await invoiceScope(req)) };
  const today = dayStart(new Date());
  if (q.state === 'overdue') Object.assign(f, { status: 'issued', dueDate: { $lt: today } });
  else if (q.state === 'unpaid') f.status = 'issued';
  else if (q.state === 'issued') Object.assign(f, { status: 'issued', dueDate: { $gte: today } });
  else if (q.state) f.status = q.state;
  if (q.projectId) f.projectId = oidParam(q.projectId);
  if (q.from || q.to) f.issueDate = { ...(q.from ? { $gte: dayStart(q.from) } : {}), ...(q.to ? { $lte: dayEnd(q.to) } : {}) };
  if (q.search) {
    const rx = new RegExp(q.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    f.$or = [{ number: rx }, { 'customer.name': rx }, { 'customer.ico': rx }];
  }
  const list = await req.scope!.find<Invoice>('invoices', f).sort({ issueDate: -1, createdAt: -1 }).limit(2000).toArray();
  const pn = await projectNames(req, list.map((i) => i.projectId));
  const items = list.map((i) => publicInvoice(i, pn));
  const live = items.filter((i) => i.status !== 'cancelled' && i.status !== 'draft');
  res.json({
    items,
    summary: {
      invoiced: r2(live.reduce((s, i) => s + i.totals.total, 0)),
      paid: r2(live.reduce((s, i) => s + i.paid, 0)),
      outstanding: r2(live.filter((i) => i.status === 'issued').reduce((s, i) => s + i.remaining, 0)),
      overdue: r2(live.filter((i) => i.state === 'overdue').reduce((s, i) => s + i.remaining, 0)),
    },
    can: { create: can(req, 'invoices:create'), update: can(req, 'invoices:update'), export: can(req, 'invoices:export') },
  });
});

invoicesRouter.get('/invoices/:id', requirePerm('invoices:view'), async (req, res) => {
  const i = await loadInvoice(req);
  res.json(publicInvoice(i, await projectNames(req, [i.projectId])));
});

function dates(b: { issueDate?: Date; taxableDate?: Date; dueDate?: Date }, billing: BillingSettings, prev?: Invoice) {
  const issueDate = dayStart(b.issueDate ?? prev?.issueDate ?? new Date());
  const taxableDate = dayStart(b.taxableDate ?? prev?.taxableDate ?? issueDate);
  const dueDate = dayStart(b.dueDate ?? prev?.dueDate ?? new Date(issueDate.getTime() + billing.dueDays * 86_400_000));
  if (dueDate < issueDate) throw badRequest('DUE_DATE', 'Splatnost nemůže být před datem vystavení');
  return { issueDate, taxableDate, dueDate };
}

invoicesRouter.post('/invoices', requirePerm('invoices:create'), async (req, res) => {
  const b = parse(zInvoice, req.body);
  const billing = billingOf(req.tenant!);
  const projectId = b.projectId ? (await getAccessibleProject(req, b.projectId))._id : null;
  if (!projectId && !seesAllProjects(req)) throw badRequest('PROJECT_REQUIRED', 'Fakturu je nutné přiřadit ke stavbě');
  const now = new Date();
  const items = b.items as InvoiceItem[];
  const totals = computeTotals(items, billing.vatPayer);
  if (totals.total <= 0) throw badRequest('TOTAL', 'Celková částka faktury musí být kladná');
  const doc: Invoice = {
    tenantId: req.tenant!._id, number: null, variableSymbol: null, status: 'draft', customer: { ...b.customer, ico: b.customer.ico ?? null }, projectId,
    ...dates(b, billing), items, vatPayer: billing.vatPayer, totals, payments: [], paid: 0, note: b.note ?? billing.invoiceNote ?? null,
    history: [hist(req, 'created')], createdBy: req.user!._id.toHexString(), createdAt: now, updatedAt: now,
  };
  const r = await req.scope!.insertOne<Invoice>('invoices', doc);
  await audit(req.actor!, 'invoice.created', { tenantId: req.tenant!._id, target: r.insertedId.toHexString(), ip: req.ip, detail: { total: totals.total, customer: doc.customer.name } });
  res.status(201).json(publicInvoice({ ...doc, _id: r.insertedId }, await projectNames(req, [projectId])));
});

invoicesRouter.patch('/invoices/:id', requirePerm('invoices:update'), async (req, res) => {
  const i = await loadInvoice(req);
  if (i.status !== 'draft') throw badRequest('NOT_DRAFT', 'Vystavenou fakturu nelze upravit – vystavte opravný doklad nebo ji stornujte');
  const b = parse(zInvoice.partial(), req.body);
  const billing = billingOf(req.tenant!);
  const set: Partial<Invoice> = { updatedAt: new Date() };
  if (b.customer) set.customer = { ...b.customer, ico: b.customer.ico ?? null };
  if (b.projectId !== undefined) set.projectId = b.projectId ? (await getAccessibleProject(req, b.projectId))._id : null;
  if (b.items) {
    set.items = b.items as InvoiceItem[];
    set.totals = computeTotals(set.items, billing.vatPayer);
    set.vatPayer = billing.vatPayer;
    if (set.totals.total <= 0) throw badRequest('TOTAL', 'Celková částka faktury musí být kladná');
  }
  if (b.note !== undefined) set.note = b.note;
  Object.assign(set, dates(b, billing, i));
  await req.scope!.updateOne<Invoice>('invoices', { _id: i._id, status: 'draft' }, { $set: set, $push: { history: hist(req, 'updated') } });
  const n = (await req.scope!.findOne<Invoice>('invoices', { _id: i._id }))!;
  res.json(publicInvoice(n, await projectNames(req, [n.projectId])));
});

/** Další číslo z řady (rok + pořadí). Počítadlo je atomické a oddělené pro každou firmu. */
async function nextNumber(tenantId: string, prefix: string, year: number) {
  const c = await getDb().collection<{ _id: string; tenantId: string; seq: number }>('counters').findOneAndUpdate(
    { _id: `${tenantId}:invoice:${year}` },
    { $inc: { seq: 1 }, $setOnInsert: { tenantId } },
    { upsert: true, returnDocument: 'after' },
  );
  const seq = c!.seq;
  return { number: `${prefix}${year}${String(seq).padStart(4, '0')}`, vs: `${year}${String(seq).padStart(4, '0')}` };
}

invoicesRouter.post('/invoices/:id/issue', requirePerm('invoices:update'), async (req, res) => {
  const i = await loadInvoice(req);
  if (i.status !== 'draft') throw conflict('NOT_DRAFT', 'Faktura už je vystavená');
  const t = req.tenant!;
  const billing = billingOf(t);
  if (!billing.bankAccount && !billing.iban) throw badRequest('BILLING', 'Nejdřív vyplňte číslo účtu ve fakturačních údajích');
  const { number, vs } = await nextNumber(t._id, billing.numberPrefix ?? '', i.issueDate.getFullYear());
  const supplier = { name: t.companyName, ico: t.ico, dic: t.dic ?? null, address: `${t.address.street}, ${t.address.zip} ${t.address.city}`, bankAccount: billing.bankAccount ?? null, iban: billing.iban ?? null };
  const r = await req.scope!.updateOne<Invoice>('invoices', { _id: i._id, status: 'draft' }, { $set: { status: 'issued', number, variableSymbol: vs, supplier, updatedAt: new Date() }, $push: { history: hist(req, 'issued', number) } });
  if (!r.modifiedCount) throw conflict('STATE_CHANGED', 'Stav faktury se mezitím změnil');
  await audit(req.actor!, 'invoice.issued', { tenantId: t._id, target: i._id!.toHexString(), ip: req.ip, detail: { number, total: i.totals.total } });
  const n = (await req.scope!.findOne<Invoice>('invoices', { _id: i._id }))!;
  res.json(publicInvoice(n, await projectNames(req, [n.projectId])));
});

invoicesRouter.post('/invoices/:id/payments', requirePerm('invoices:update'), async (req, res) => {
  const b = parse(z.object({ amount: z.number().positive().max(100_000_000), at: zDate.optional(), method: z.enum(['transfer', 'cash', 'card']).default('transfer'), note: z.string().trim().max(300).nullable().optional() }), req.body);
  const i = await loadInvoice(req);
  if (i.status !== 'issued') throw badRequest('NOT_ISSUED', 'Platbu lze zapsat jen k vystavené neuhrazené faktuře');
  const remaining = r2(i.totals.total - i.paid);
  if (b.amount > remaining + 0.001) throw badRequest('OVERPAY', `Platba převyšuje zbývající částku ${remaining.toLocaleString('cs-CZ')} Kč`);
  const at = b.at ?? new Date();
  const payment = { id: randomUUID(), at, amount: r2(b.amount), method: b.method, note: b.note ?? null, by: req.user!._id.toHexString(), byName: userName(req.user!) };
  const paid = r2(i.paid + payment.amount);
  const full = paid >= i.totals.total - 0.001;
  // Podmínka na původní uhrazenou částku chrání před souběžným zápisem dvou plateb.
  const r = await req.scope!.updateOne<Invoice>('invoices', { _id: i._id, status: 'issued', paid: i.paid }, {
    $set: { paid, ...(full ? { status: 'paid', paidAt: at } : {}), updatedAt: new Date() },
    $push: { payments: payment, history: hist(req, full ? 'paid' : 'payment', `${payment.amount.toLocaleString('cs-CZ')} Kč`) },
  });
  if (!r.modifiedCount) throw conflict('STATE_CHANGED', 'Faktura se mezitím změnila, obnovte stránku');
  await audit(req.actor!, 'invoice.payment', { tenantId: req.tenant!._id, target: i._id!.toHexString(), ip: req.ip, detail: { amount: payment.amount, full } });
  const n = (await req.scope!.findOne<Invoice>('invoices', { _id: i._id }))!;
  res.json(publicInvoice(n, await projectNames(req, [n.projectId])));
});

invoicesRouter.post('/invoices/:id/cancel', requirePerm('invoices:update'), async (req, res) => {
  const { reason } = parse(z.object({ reason: z.string().trim().min(3).max(300) }), req.body);
  const i = await loadInvoice(req);
  if (i.status !== 'issued') throw badRequest('NOT_ISSUED', 'Stornovat lze jen vystavenou fakturu');
  if (i.paid > 0) throw badRequest('HAS_PAYMENTS', 'Faktura má zapsané platby – nelze ji stornovat');
  await req.scope!.updateOne<Invoice>('invoices', { _id: i._id, status: 'issued', paid: 0 }, { $set: { status: 'cancelled', cancelReason: reason, updatedAt: new Date() }, $push: { history: hist(req, 'cancelled', reason) } });
  await audit(req.actor!, 'invoice.cancelled', { tenantId: req.tenant!._id, target: i._id!.toHexString(), ip: req.ip, detail: { number: i.number, reason } });
  const n = (await req.scope!.findOne<Invoice>('invoices', { _id: i._id }))!;
  res.json(publicInvoice(n, await projectNames(req, [n.projectId])));
});

invoicesRouter.delete('/invoices/:id', requirePerm('invoices:update'), async (req, res) => {
  const i = await loadInvoice(req);
  if (i.status !== 'draft') throw badRequest('NOT_DRAFT', 'Smazat lze jen koncept; vystavenou fakturu stornujte');
  await req.scope!.deleteOne<Invoice>('invoices', { _id: i._id, status: 'draft' });
  await audit(req.actor!, 'invoice.deleted', { tenantId: req.tenant!._id, target: i._id!.toHexString(), ip: req.ip });
  res.status(204).end();
});

invoicesRouter.get('/invoices-export', requirePerm('invoices:export'), async (req, res) => {
  const q = parse(z.object({ from: zDate, to: zDate }), req.query);
  const list = await req.scope!.find<Invoice>('invoices', { ...(await invoiceScope(req)), status: { $ne: 'draft' }, issueDate: { $gte: dayStart(q.from), $lte: dayEnd(q.to) } }).sort({ number: 1 }).toArray();
  const pn = await projectNames(req, list.map((i) => i.projectId));
  const d = (x?: Date | null) => (x ? x.toLocaleDateString('cs-CZ') : '');
  const rows = [['Číslo', 'Var. symbol', 'Odběratel', 'IČO', 'Stavba', 'Vystaveno', 'DUZP', 'Splatnost', 'Základ', 'DPH', 'Celkem', 'Uhrazeno', 'Stav', 'Datum úhrady']];
  for (const i of list) rows.push([i.number ?? '', i.variableSymbol ?? '', i.customer.name, i.customer.ico ?? '', i.projectId ? (pn.get(i.projectId.toHexString()) ?? '') : '', d(i.issueDate), d(i.taxableDate), d(i.dueDate), String(i.totals.base).replace('.', ','), String(i.totals.vat).replace('.', ','), String(i.totals.total).replace('.', ','), String(i.paid).replace('.', ','), STATE_LABEL[invoiceState(i)], d(i.paidAt)]);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="faktury-${q.from.toISOString().slice(0, 10)}.csv"`);
  res.send(csv(rows));
});

// ---------------------------------------------------------------- PDF faktury

const money = (n: number) => `${n.toLocaleString('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Kč`;

/** QR Platba (SPAYD) – zákazník zaplatí naskenováním v bankovní aplikaci. */
export function spayd(i: Pick<Invoice, 'totals' | 'paid' | 'variableSymbol' | 'number'>, iban: string) {
  const amt = r2(i.totals.total - i.paid).toFixed(2);
  return `SPD*1.0*ACC:${iban}*AM:${amt}*CC:CZK*X-VS:${i.variableSymbol ?? ''}*MSG:FAKTURA ${i.number ?? ''}`;
}

invoicesRouter.get('/invoices/:id/pdf', requirePerm('invoices:view'), async (req, res) => {
  const i = await loadInvoice(req);
  if (i.status === 'draft') throw badRequest('DRAFT', 'PDF je dostupné po vystavení faktury');
  const s = i.supplier!;
  const ink = '#18232E';
  const grey = '#6B7177';
  const copper = '#B76B45';
  const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `Faktura ${i.number}` } });
  doc.registerFont('regular', path.join(FONT_DIR, 'DejaVuSans.ttf'));
  doc.registerFont('bold', path.join(FONT_DIR, 'DejaVuSans-Bold.ttf'));
  doc.registerFont('mono', path.join(FONT_DIR, 'DejaVuSansMono.ttf'));
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="faktura-${i.number}.pdf"`);
  doc.pipe(res);
  doc.rect(48, 40, 499, 3).fill(copper);
  doc.fillColor(ink).font('bold').fontSize(22).text(`Faktura ${i.number}`, 48, 58);
  doc.font('regular').fontSize(9).fillColor(grey).text(i.vatPayer ? 'Daňový doklad' : 'Nejsem plátce DPH', 48, 86);
  if (i.status === 'cancelled') doc.font('bold').fontSize(12).fillColor('#B64F4B').text('STORNOVÁNO', 400, 62, { width: 147, align: 'right' });
  const col2 = 310;
  const block = (x: number, title: string, lines: (string | null | undefined)[]) => {
    doc.font('mono').fontSize(8).fillColor(copper).text(title, x, 112, { characterSpacing: 1 });
    doc.font('bold').fontSize(11).fillColor(ink).text(lines[0] ?? '', x, 126, { width: 230 });
    doc.font('regular').fontSize(9).fillColor(ink);
    for (const l of lines.slice(1)) if (l) doc.text(l, { width: 230 });
  };
  block(48, 'DODAVATEL', [s.name, s.address, `IČO ${s.ico}${s.dic ? ` · DIČ ${s.dic}` : ''}`]);
  block(col2, 'ODBĚRATEL', [i.customer.name, i.customer.address, i.customer.ico ? `IČO ${i.customer.ico}${i.customer.dic ? ` · DIČ ${i.customer.dic}` : ''}` : null]);
  const d = (x: Date) => x.toLocaleDateString('cs-CZ');
  let y = 210;
  doc.moveTo(48, y).lineTo(547, y).lineWidth(0.5).strokeColor('#DCDDD8').stroke();
  y += 10;
  const facts: [string, string][] = [['Datum vystavení', d(i.issueDate)], ['DUZP', d(i.taxableDate)], ['Splatnost', d(i.dueDate)], ['Variabilní symbol', i.variableSymbol ?? ''], ['Účet', s.bankAccount ?? s.iban ?? '']];
  facts.forEach(([k, v], idx) => {
    const x = 48 + idx * 100;
    doc.font('regular').fontSize(7.5).fillColor(grey).text(k.toUpperCase(), x, y, { width: 96 });
    doc.font('bold').fontSize(9.5).fillColor(ink).text(v, x, y + 11, { width: 98 });
  });
  y += 44;
  doc.rect(48, y, 499, 18).fill(ink);
  const head = (t: string, x: number, w: number, align: 'left' | 'right' = 'left') => doc.font('bold').fontSize(8).fillColor('#F5F3EE').text(t, x, y + 5, { width: w, align });
  head('Položka', 54, 220); head('Množství', 270, 70, 'right'); head('Cena/j.', 340, 70, 'right'); if (i.vatPayer) head('DPH', 410, 35, 'right'); head('Celkem bez DPH', 445, 96, 'right');
  y += 22;
  doc.fillColor(ink).font('regular').fontSize(9);
  for (const it of i.items) {
    const h = Math.max(14, doc.heightOfString(it.text, { width: 210 }) + 4);
    if (y + h > 720) { doc.addPage(); y = 48; }
    doc.text(it.text, 54, y, { width: 210 });
    doc.text(`${it.qty.toLocaleString('cs-CZ')} ${it.unit}`, 270, y, { width: 70, align: 'right' });
    doc.text(it.unitPrice.toLocaleString('cs-CZ', { minimumFractionDigits: 2 }), 340, y, { width: 70, align: 'right' });
    if (i.vatPayer) doc.text(`${it.vatRate} %`, 410, y, { width: 35, align: 'right' });
    doc.text(r2(it.qty * it.unitPrice).toLocaleString('cs-CZ', { minimumFractionDigits: 2 }), 445, y, { width: 96, align: 'right' });
    y += h;
    doc.moveTo(54, y).lineTo(541, y).lineWidth(0.3).strokeColor('#DCDDD8').stroke();
    y += 4;
  }
  y += 8;
  const sumLine = (k: string, v: string, bold = false) => {
    doc.font(bold ? 'bold' : 'regular').fontSize(bold ? 13 : 9).fillColor(ink).text(k, 300, y, { width: 140, align: 'right' }).text(v, 440, y, { width: 101, align: 'right' });
    y += bold ? 20 : 14;
  };
  if (i.vatPayer) for (const r of i.totals.byRate) sumLine(`Základ ${r.rate} % / DPH`, `${money(r.base)} / ${money(r.vat)}`);
  sumLine('Celkem k úhradě', money(i.totals.total), true);
  if (i.paid > 0) sumLine('Uhrazeno', money(i.paid));
  if (s.iban && i.status === 'issued') {
    try {
      const { default: QRCode } = await import('qrcode');
      const png = await QRCode.toBuffer(spayd(i, s.iban), { margin: 1, width: 220 });
      doc.image(png, 48, y - 10, { width: 96 });
      doc.font('regular').fontSize(7.5).fillColor(grey).text('QR Platba', 48, y + 88, { width: 96, align: 'center' });
    } catch { /* QR je doplněk */ }
  }
  if (i.note) doc.font('regular').fontSize(9).fillColor(ink).text(i.note, 160, y + 10, { width: 380 });
  doc.font('regular').fontSize(7.5).fillColor(grey).text(`${s.name} · IČO ${s.ico}`, 48, 790, { width: 499, align: 'center' });
  doc.end();
});
