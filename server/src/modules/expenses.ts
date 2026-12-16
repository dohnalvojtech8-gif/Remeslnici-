import express, { Router, type Request } from 'express';
import type { ObjectId } from '../lib/docstore.js';
import { z } from 'zod';
import { audit } from '../lib/audit.js';
import { badRequest, conflict, forbidden, HttpError, notFound } from '../lib/errors.js';
import { notify } from '../lib/notify.js';
import { can, requirePerm } from '../lib/permissions.js';
import { canSeeRecord, dayEnd, dayStart, getAccessibleProject, oidParam, recordScope, userName } from '../lib/projectAccess.js';
import { parse, zDate } from '../lib/validate.js';
import type { Expense, ExpenseStatus, Project, Role, StoredFile, TenantUser } from '../types.js';
import { csv } from './attendance.js';
import { registerFileAccess } from './files.js';
import { extractReceipt, RECEIPT_TYPES, receiptAiAvailable } from '../lib/receiptAi.js';

/**
 * Výdaje a účtenky. Stavy: Nový → Čeká na schválení → Schválený / Zamítnutý /
 * Vrácený k doplnění → Proplacený. Schvalování je omezeno limitem role.
 */
export const expensesRouter = Router();

export const EXPENSE_STATUS: Record<ExpenseStatus, string> = { new: 'Nový', pending: 'Čeká na schválení', approved: 'Schválený', rejected: 'Zamítnutý', returned: 'Vrácený k doplnění', paid: 'Proplacený' };
export const EXPENSE_CATEGORIES = ['material', 'fuel', 'tools', 'transport', 'food', 'accommodation', 'services', 'other'] as const;
export const PAYMENT_LABEL = { company_card: 'Firemní karta', own_money: 'Vlastní peníze', cash: 'Hotovost z pokladny', invoice: 'Na fakturu' } as const;

const zExpense = z.object({
  projectId: z.string().length(24).nullable().optional(),
  date: zDate,
  amount: z.number().positive().max(10_000_000),
  vatRate: z.union([z.literal(0), z.literal(12), z.literal(21)]).nullable().optional(),
  category: z.enum(EXPENSE_CATEGORIES),
  supplier: z.string().trim().max(160).nullable().optional(),
  description: z.string().trim().min(2).max(1000),
  paymentMethod: z.enum(['company_card', 'own_money', 'cash', 'invoice']),
  clientId: z.string().regex(/^[A-Za-z0-9:_-]{8,80}$/).optional(),
  submit: z.boolean().optional(),
});

async function ctx(req: Request, list: Expense[]) {
  const [users, projects, receipts] = await Promise.all([
    req.scope!.find<TenantUser>('users', { _id: { $in: list.map((e) => e.userId) } }).project<{ _id: ObjectId; firstName: string; lastName: string }>({ firstName: 1, lastName: 1 }).toArray(),
    req.scope!.find<Project>('projects', { _id: { $in: list.map((e) => e.projectId).filter(Boolean) as ObjectId[] } }).project<{ _id: ObjectId; name: string }>({ name: 1 }).toArray(),
    req.scope!.aggregate<{ _id: ObjectId; n: number }>('files', [{ $match: { 'link.kind': 'expense', 'link.id': { $in: list.map((e) => e._id!) }, deletedAt: null } }, { $group: { _id: '$link.id', n: { $sum: 1 } } }]).toArray(),
  ]);
  return { users: new Map(users.map((u) => [u._id.toHexString(), userName(u)])), projects: new Map(projects.map((p) => [p._id.toHexString(), p.name])), receipts: new Map(receipts.map((r) => [r._id.toHexString(), r.n])) };
}

function publicExpense(e: Expense, c: Awaited<ReturnType<typeof ctx>>, req: Request, limit?: number | null) {
  const own = e.userId.equals(req.user!._id);
  return {
    id: e._id!.toHexString(),
    userId: e.userId.toHexString(),
    userName: c.users.get(e.userId.toHexString()) ?? null,
    projectId: e.projectId?.toHexString() ?? null,
    projectName: e.projectId ? (c.projects.get(e.projectId.toHexString()) ?? null) : null,
    date: e.date,
    amount: e.amount,
    vatRate: e.vatRate ?? null,
    category: e.category,
    supplier: e.supplier ?? null,
    description: e.description,
    paymentMethod: e.paymentMethod,
    status: e.status,
    statusLabel: EXPENSE_STATUS[e.status],
    receipts: c.receipts.get(e._id!.toHexString()) ?? 0,
    history: e.history,
    createdAt: e.createdAt,
    can: {
      edit: own && ['new', 'returned'].includes(e.status),
      submit: own && ['new', 'returned'].includes(e.status),
      decide: e.status === 'pending' && can(req, 'expenses:approve') && (!own || req.user!.role === 'owner') && (limit == null || e.amount <= limit),
      pay: e.status === 'approved' && can(req, 'expenses:pay'),
      delete: own && e.status === 'new',
    },
  };
}

/** Limit schvalování role (null = bez limitu; majitel vždy bez limitu). */
async function approvalLimit(req: Request): Promise<number | null> {
  if (req.user!.role === 'owner') return null;
  const role = await req.scope!.findOne<Role>('roles', { key: req.user!.role });
  return role?.approvalLimit ?? null;
}

async function loadExpense(req: Request) {
  const e = await req.scope!.findOne<Expense>('expenses', { _id: oidParam(req.params.id) });
  if (!e || !(await canSeeRecord(req, 'expenses:view', e))) throw notFound('Výdaj nenalezen');
  return e;
}

async function transition(req: Request, e: Expense, to: ExpenseStatus, note?: string | null, from: ExpenseStatus[] = [e.status]) {
  const entry = { at: new Date(), by: req.user!._id.toHexString(), byName: userName(req.user!), from: e.status, to, note: note ?? null };
  // Podmíněná změna stavu chrání před souběžným schválením / proplacením.
  const r = await req.scope!.updateOne<Expense>('expenses', { _id: e._id, status: { $in: from } }, { $set: { status: to, updatedAt: new Date() }, $push: { history: entry } });
  if (!r.modifiedCount) throw conflict('STATE_CHANGED', 'Stav výdaje se mezitím změnil, obnovte stránku');
  await audit(req.actor!, `expense.${to}`, { tenantId: req.tenant!._id, target: e._id!.toHexString(), ip: req.ip, detail: { amount: e.amount, from: e.status, note, projectId: e.projectId?.toHexString() ?? null } });
}

async function approvers(req: Request, amount: number): Promise<ObjectId[]> {
  const roles = await req.scope!.find<Role>('roles', { permissions: 'expenses:approve' }).toArray();
  const keys = ['owner', ...roles.filter((r) => r.approvalLimit == null || r.approvalLimit >= amount).map((r) => r.key)];
  const users = await req.scope!.find<TenantUser>('users', { role: { $in: keys }, active: true }).project<{ _id: ObjectId }>({ _id: 1 }).toArray();
  return users.map((u) => u._id);
}

expensesRouter.get('/expenses', async (req, res) => {
  const q = parse(z.object({ status: z.enum(['new', 'pending', 'approved', 'rejected', 'returned', 'paid', 'to_decide']).optional(), userId: z.string().length(24).optional(), projectId: z.string().length(24).optional(), from: zDate.optional(), to: zDate.optional(), mine: z.enum(['true']).optional() }), req.query);
  const f: Record<string, unknown> = { ...(await recordScope(req, 'expenses:view')) };
  if (q.mine) f.userId = req.user!._id;
  if (q.status === 'to_decide') f.status = 'pending';
  else if (q.status) f.status = q.status;
  // Cizí rozpracované (nové) výdaje nejsou vidět.
  if (!q.mine) f.$and = [{ $or: [{ status: { $ne: 'new' } }, { userId: req.user!._id }] }];
  if (q.userId) f.userId = oidParam(q.userId);
  if (q.projectId) f.projectId = oidParam(q.projectId);
  if (q.from || q.to) f.date = { ...(q.from ? { $gte: dayStart(q.from) } : {}), ...(q.to ? { $lte: dayEnd(q.to) } : {}) };
  const list = await req.scope!.find<Expense>('expenses', f).sort({ date: -1, createdAt: -1 }).limit(2000).toArray();
  const [c, limit] = await Promise.all([ctx(req, list), approvalLimit(req)]);
  let items = list.map((e) => publicExpense(e, c, req, limit));
  if (q.status === 'to_decide') items = items.filter((e) => e.can.decide);
  res.json({ items, approvalLimit: limit, canApprove: can(req, 'expenses:approve'), canPay: can(req, 'expenses:pay') });
});

expensesRouter.get('/expenses/:id', async (req, res) => {
  const e = await loadExpense(req);
  res.json(publicExpense(e, await ctx(req, [e]), req, await approvalLimit(req)));
});

expensesRouter.post('/expenses', requirePerm('expenses:create'), async (req, res) => {
  const b = parse(zExpense, req.body);
  if (b.clientId) {
    const dup = await req.scope!.findOne<Expense>('expenses', { clientId: b.clientId, userId: req.user!._id });
    if (dup) return res.json({ ...publicExpense(dup, await ctx(req, [dup]), req), duplicate: true });
  }
  if (b.date > new Date(Date.now() + 86_400_000)) throw badRequest('DATE', 'Datum výdaje nemůže být v budoucnosti');
  const projectId = b.projectId ? (await getAccessibleProject(req, b.projectId))._id : null;
  const now = new Date();
  const status: ExpenseStatus = b.submit ? 'pending' : 'new';
  const doc: Expense = {
    tenantId: req.tenant!._id, userId: req.user!._id, projectId, date: b.date, amount: Math.round(b.amount * 100) / 100, vatRate: b.vatRate ?? null, category: b.category,
    supplier: b.supplier ?? null, description: b.description, paymentMethod: b.paymentMethod, status,
    history: [{ at: now, by: req.user!._id.toHexString(), byName: userName(req.user!), from: null, to: status, note: null }],
    clientId: b.clientId ?? null, createdAt: now, updatedAt: now,
  };
  const r = await req.scope!.insertOne<Expense>('expenses', doc);
  await audit(req.actor!, 'expense.created', { tenantId: req.tenant!._id, target: r.insertedId.toHexString(), ip: req.ip, detail: { amount: doc.amount, projectId: projectId?.toHexString() ?? null } });
  if (status === 'pending') await notify(req.tenant!._id, await approvers(req, doc.amount), { kind: 'expense.pending', title: 'Výdaj ke schválení', message: `${userName(req.user!)}: ${doc.description} (${doc.amount.toLocaleString('cs-CZ')} Kč)`, link: '/firma/vydaje' }, { exclude: req.user!._id });
  res.status(201).json(publicExpense({ ...doc, _id: r.insertedId }, await ctx(req, [{ ...doc, _id: r.insertedId }]), req));
});

expensesRouter.patch('/expenses/:id', async (req, res) => {
  const e = await loadExpense(req);
  if (!e.userId.equals(req.user!._id) || !['new', 'returned'].includes(e.status)) throw forbidden('LOCKED', 'Výdaj lze upravit jen autorem ve stavu Nový nebo Vrácený k doplnění');
  const b = parse(zExpense.omit({ clientId: true, submit: true }).partial(), req.body);
  const set: Record<string, unknown> = { ...b, updatedAt: new Date() };
  if (b.projectId !== undefined) set.projectId = b.projectId ? (await getAccessibleProject(req, b.projectId))._id : null;
  await req.scope!.updateOne<Expense>('expenses', { _id: e._id, status: e.status }, { $set: set });
  const u = (await req.scope!.findOne<Expense>('expenses', { _id: e._id }))!;
  res.json(publicExpense(u, await ctx(req, [u]), req));
});

expensesRouter.post('/expenses/:id/submit', async (req, res) => {
  const e = await loadExpense(req);
  if (!e.userId.equals(req.user!._id)) throw forbidden('PERMISSION', 'Ke schválení odesílá autor výdaje');
  if (!['new', 'returned'].includes(e.status)) throw badRequest('STATE', 'Výdaj už byl odeslán');
  await transition(req, e, 'pending', null, ['new', 'returned']);
  await notify(req.tenant!._id, await approvers(req, e.amount), { kind: 'expense.pending', title: 'Výdaj ke schválení', message: `${userName(req.user!)}: ${e.description} (${e.amount.toLocaleString('cs-CZ')} Kč)`, link: '/firma/vydaje' }, { exclude: req.user!._id });
  res.json({ ok: true, status: 'pending' });
});

expensesRouter.post('/expenses/:id/decision', requirePerm('expenses:approve'), async (req, res) => {
  const b = parse(z.object({ decision: z.enum(['approved', 'rejected', 'returned']), note: z.string().trim().max(500).optional() }), req.body);
  const e = await loadExpense(req);
  if (e.status !== 'pending') throw badRequest('STATE', 'Výdaj nečeká na schválení');
  if (e.userId.equals(req.user!._id) && req.user!.role !== 'owner') throw forbidden('OWN_EXPENSE', 'Vlastní výdaj nemůžete schválit');
  const limit = await approvalLimit(req);
  if (limit != null && e.amount > limit) throw forbidden('APPROVAL_LIMIT', `Částka překračuje váš limit pro schvalování (${limit.toLocaleString('cs-CZ')} Kč)`);
  if (b.decision !== 'approved' && !b.note) throw badRequest('NOTE_REQUIRED', b.decision === 'returned' ? 'Napište, co je potřeba doplnit' : 'Uveďte důvod zamítnutí');
  await transition(req, e, b.decision, b.note, ['pending']);
  const title = b.decision === 'approved' ? 'Výdaj schválen' : b.decision === 'rejected' ? 'Výdaj zamítnut' : 'Výdaj vrácen k doplnění';
  await notify(req.tenant!._id, [e.userId], { kind: `expense.${b.decision}`, title, message: `${e.description} (${e.amount.toLocaleString('cs-CZ')} Kč)${b.note ? ` – ${b.note}` : ''}`, link: '/firma/vydaje' });
  res.json({ ok: true, status: b.decision });
});

expensesRouter.post('/expenses/:id/pay', requirePerm('expenses:pay'), async (req, res) => {
  const e = await loadExpense(req);
  if (e.status !== 'approved') throw badRequest('STATE', 'Proplatit lze jen schválený výdaj');
  const { note } = parse(z.object({ note: z.string().trim().max(300).optional() }), req.body);
  await transition(req, e, 'paid', note, ['approved']);
  await notify(req.tenant!._id, [e.userId], { kind: 'expense.paid', title: 'Výdaj proplacen', message: `${e.description} (${e.amount.toLocaleString('cs-CZ')} Kč)`, link: '/firma/vydaje' });
  res.json({ ok: true, status: 'paid' });
});

expensesRouter.delete('/expenses/:id', async (req, res) => {
  const e = await loadExpense(req);
  if (!e.userId.equals(req.user!._id) || e.status !== 'new') throw forbidden('LOCKED', 'Smazat lze jen vlastní neodeslaný výdaj');
  await req.scope!.deleteOne<Expense>('expenses', { _id: e._id, status: 'new' });
  await audit(req.actor!, 'expense.deleted', { tenantId: req.tenant!._id, target: e._id!.toHexString(), ip: req.ip, detail: { amount: e.amount } });
  res.status(204).end();
});

expensesRouter.get('/expenses-export', requirePerm('expenses:export'), async (req, res) => {
  const q = parse(z.object({ from: zDate, to: zDate, status: z.string().optional() }), req.query);
  const f: Record<string, unknown> = { ...(await recordScope(req, 'expenses:view')), date: { $gte: dayStart(q.from), $lte: dayEnd(q.to) }, status: { $ne: 'new' } };
  const list = await req.scope!.find<Expense>('expenses', f).sort({ date: 1 }).toArray();
  const c = await ctx(req, list);
  const rows: (string | number | null)[][] = [['Datum', 'Zaměstnanec', 'Stavba', 'Kategorie', 'Dodavatel', 'Popis', 'Částka', 'DPH %', 'Platba', 'Stav', 'Účtenky']];
  for (const e of list) rows.push([e.date.toLocaleDateString('cs-CZ'), c.users.get(e.userId.toHexString()) ?? '', e.projectId ? (c.projects.get(e.projectId.toHexString()) ?? '') : '', e.category, e.supplier ?? '', e.description, String(e.amount).replace('.', ','), e.vatRate ?? '', PAYMENT_LABEL[e.paymentMethod], EXPENSE_STATUS[e.status], c.receipts.get(e._id!.toHexString()) ?? 0]);
  await audit(req.actor!, 'expense.exported', { tenantId: req.tenant!._id, ip: req.ip, detail: { rows: list.length } });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="vydaje-${q.from.toISOString().slice(0, 10)}.csv"`);
  res.send(csv(rows));
});

// Účtenky: nahrává autor (dokud výdaj není uzavřen), vidí každý, kdo vidí výdaj.
registerFileAccess('expense', async (req, id, action, { file }) => {
  const e = await req.scope!.findOne<Expense>('expenses', { _id: id });
  if (!e || !(await canSeeRecord(req, 'expenses:view', e))) throw notFound('Výdaj nenalezen');
  if (action === 'read') return;
  const own = e.userId.equals(req.user!._id);
  if (!own) throw forbidden('PERMISSION', 'Účtenky spravuje autor výdaje');
  if (!['new', 'returned', 'pending'].includes(e.status)) throw forbidden('LOCKED', 'Ke zpracovanému výdaji nelze měnit účtenky');
  if (action === 'delete' && file && !(file as StoredFile).uploadedBy.equals(req.user!._id)) throw forbidden('PERMISSION', 'Účtenku může smazat jen autor');
});

// ---------------------------------------------------------------- vytěžení účtenky (návrh pro formulář)

expensesRouter.get('/receipts/extract', (_req, res) => {
  res.json({ available: receiptAiAvailable() });
});

/** Tělo požadavku = fotka nebo PDF účtenky. Nic se neukládá, vrací se jen návrh hodnot. */
expensesRouter.post('/receipts/extract', requirePerm('expenses:create'), express.raw({ type: () => true, limit: '10mb' }), async (req, res) => {
  if (!receiptAiAvailable()) throw new HttpError(501, 'AI_UNAVAILABLE', 'Automatické čtení účtenek není na tomto serveru zapnuté – vyplňte údaje ručně.');
  const type = (req.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (!(RECEIPT_TYPES as readonly string[]).includes(type)) throw badRequest('FILE_TYPE', 'Podporované jsou fotky (JPG, PNG, WEBP) a PDF');
  const body = req.body as Buffer;
  if (!Buffer.isBuffer(body) || body.length < 100) throw badRequest('EMPTY', 'Soubor je prázdný');
  let r;
  try {
    r = await extractReceipt(body, type as (typeof RECEIPT_TYPES)[number]);
  } catch (e) {
    throw new HttpError(502, 'AI_FAILED', `Účtenku se nepodařilo přečíst (${e instanceof Error ? e.message : 'chyba'}). Vyplňte údaje ručně.`);
  }
  if (!r) throw badRequest('NOT_RECEIPT', 'Na obrázku se nepodařilo najít účtenku');
  await audit(req.actor!, 'expense.receipt_extracted', { tenantId: req.tenant!._id, ip: req.ip, detail: { supplier: r.supplier, total: r.total } });
  res.json({ suggestion: r });
});
