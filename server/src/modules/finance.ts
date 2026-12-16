import { createRequire } from 'node:module';
import path from 'node:path';
import { Router, type Request, type Response } from 'express';
import ExcelJS from 'exceljs';
import { ObjectId } from '../lib/docstore.js';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { audit } from '../lib/audit.js';
import { badRequest, forbidden } from '../lib/errors.js';
import { can, requirePerm } from '../lib/permissions.js';
import { assignedProjectIds, dayEnd, dayStart, getAccessibleProject, oidParam, seesAllProjects, userName } from '../lib/projectAccess.js';
import { parse, zDate } from '../lib/validate.js';
import type { AttendanceRecord, Expense, Invoice, Material, MaterialMovement, Project, TenantUser } from '../types.js';
import { csv, workedMinutes } from './attendance.js';
import { billingOf, invoiceState } from './invoices.js';

/**
 * Etapa 5 – finance a statistiky: tržby, výdaje, nákladovost staveb
 * (práce + materiál + výdaje), ziskovost, výkonnost zaměstnanců a exporty.
 * Vše se počítá z reálných záznamů; nic se neodhaduje.
 */
export const financeRouter = Router();

const require = createRequire(import.meta.url);
const FONT_DIR = path.join(path.dirname(require.resolve('dejavu-fonts-ttf/package.json')), 'ttf');
const r2 = (n: number) => Math.round(n * 100) / 100;
const monthKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

export const EXPENSE_CATEGORY_LABEL: Record<string, string> = { material: 'Materiál', fuel: 'Pohonné hmoty', tools: 'Nářadí', transport: 'Doprava', accommodation: 'Ubytování', food: 'Stravné', services: 'Služby', other: 'Ostatní' };

const zFilter = z.object({
  from: zDate.optional(),
  to: zDate.optional(),
  projectId: z.string().length(24).optional(),
  managerId: z.string().length(24).optional(),
  userId: z.string().length(24).optional(),
  materialId: z.string().length(24).optional(),
  category: z.string().max(40).optional(),
  supplier: z.string().trim().max(80).optional(),
});
type Filter = z.infer<typeof zFilter>;

interface Range { from: Date; to: Date }
function range(q: Filter): Range {
  const now = new Date();
  const from = dayStart(q.from ?? new Date(now.getFullYear(), now.getMonth() - 5, 1));
  const to = dayEnd(q.to ?? now);
  if (to < from) throw badRequest('RANGE', 'Datum „do“ je před „od“');
  if (to.getTime() - from.getTime() > 3 * 366 * 86_400_000) throw badRequest('RANGE', 'Maximální rozsah jsou 3 roky');
  return { from, to };
}

/** Stavby, které uživatel smí ve financích vidět (null = všechny i režie bez stavby). */
async function visibleProjects(req: Request, q: Filter): Promise<ObjectId[] | null> {
  let ids: ObjectId[] | null = seesAllProjects(req) ? null : await assignedProjectIds(req);
  if (q.managerId) {
    const managed = await req.scope!.find<Project>('projects', { managerId: oidParam(q.managerId) }).project<{ _id: ObjectId }>({ _id: 1 }).toArray();
    const m = managed.map((p) => p._id);
    ids = ids ? ids.filter((x) => m.some((y) => y.equals(x))) : m;
  }
  if (q.projectId) {
    const p = (await getAccessibleProject(req, q.projectId))._id;
    ids = ids ? ids.filter((x) => x.equals(p)) : [p];
  }
  return ids;
}

const pf = (ids: ObjectId[] | null) => (ids ? { projectId: { $in: ids } } : {});

interface Data {
  range: Range;
  attendance: AttendanceRecord[];
  movements: (MaterialMovement & { price: number; materialName: string })[];
  expenses: Expense[];
  invoices: Invoice[];
  users: Map<string, TenantUser>;
  rate: (userId: string) => number;
  projects: Map<string, Project>;
}

async function loadData(req: Request, q: Filter, opts: { allTime?: boolean } = {}): Promise<Data> {
  const rg = opts.allTime && !q.from && !q.to ? { from: new Date(2000, 0, 1), to: dayEnd(new Date()) } : range(q);
  const ids = await visibleProjects(req, q);
  const user = q.userId ? { userId: oidParam(q.userId) } : {};
  const [attendance, movementsRaw, expenses, invoices, users, materials] = await Promise.all([
    req.scope!.find<AttendanceRecord>('attendance', { ...pf(ids), ...user, status: { $ne: 'rejected' }, end: { $ne: null }, start: { $gte: rg.from, $lte: rg.to } }).toArray(),
    req.scope!.find<MaterialMovement>('materialMovements', { ...pf(ids), ...user, ...(q.materialId ? { materialId: oidParam(q.materialId) } : {}), type: { $in: ['consumption', 'return'] }, voidedAt: null, date: { $gte: rg.from, $lte: rg.to } }).toArray(),
    req.scope!.find<Expense>('expenses', {
      ...pf(ids), ...user, status: { $in: ['approved', 'paid'] }, date: { $gte: rg.from, $lte: rg.to },
      ...(q.category ? { category: q.category } : {}),
      ...(q.supplier ? { supplier: new RegExp(q.supplier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') } : {}),
    }).toArray(),
    q.userId ? Promise.resolve([] as Invoice[]) : req.scope!.find<Invoice>('invoices', { ...pf(ids), status: { $in: ['issued', 'paid'] } }).toArray(),
    req.scope!.find<TenantUser>('users', {}).project<TenantUser>({ firstName: 1, lastName: 1, hourlyCost: 1, role: 1, active: 1 }).toArray(),
    req.scope!.find<Material>('materials', {}).project<Material>({ name: 1, price: 1, unit: 1 }).toArray(),
  ]);
  const mats = new Map(materials.map((m) => [m._id!.toHexString(), m]));
  const movements = movementsRaw.map((m) => {
    const mat = mats.get(m.materialId.toHexString());
    return { ...m, price: m.unitPrice ?? mat?.price ?? 0, materialName: mat?.name ?? '?' };
  });
  const um = new Map(users.map((u) => [u._id!.toHexString(), u]));
  const def = billingOf(req.tenant!).defaultHourlyCost ?? 0;
  const pids = new Set<string>();
  for (const x of [...attendance, ...movements, ...expenses, ...invoices]) if (x.projectId) pids.add(x.projectId.toHexString());
  const projects = pids.size ? await req.scope!.find<Project>('projects', { _id: { $in: [...pids].map((i) => new ObjectId(i)) } }).toArray() : [];
  return { range: rg, attendance, movements, expenses, invoices, users: um, rate: (id) => um.get(id)?.hourlyCost ?? def, projects: new Map(projects.map((p) => [p._id!.toHexString(), p])) };
}

const inRange = (d: Date | null | undefined, rg: Range) => !!d && d >= rg.from && d <= rg.to;
const signedQty = (m: MaterialMovement) => (m.type === 'return' ? -m.qty : m.qty);

interface Acc { revenue: number; received: number; labourMinutes: number; labourCost: number; materialCost: number; expenses: number }
const acc = (): Acc => ({ revenue: 0, received: 0, labourMinutes: 0, labourCost: 0, materialCost: 0, expenses: 0 });
const finish = (a: Acc) => {
  const costs = r2(a.labourCost + a.materialCost + a.expenses);
  const profit = r2(a.revenue - costs);
  return { revenue: r2(a.revenue), received: r2(a.received), labourHours: r2(a.labourMinutes / 60), labourCost: r2(a.labourCost), materialCost: r2(a.materialCost), expenses: r2(a.expenses), costs, profit, margin: a.revenue > 0 ? Math.round((profit / a.revenue) * 1000) / 10 : null };
};

/** Rozpočítá data do skupin (např. podle stavby nebo měsíce). Tržba = základ bez DPH podle data vystavení. */
function group(d: Data, key: { att: (r: AttendanceRecord) => string | null; mov: (m: MaterialMovement) => string | null; exp: (e: Expense) => string | null; inv: (i: Invoice) => string | null; pay: (i: Invoice, at: Date) => string | null }) {
  const out = new Map<string, Acc>();
  const get = (k: string) => { let a = out.get(k); if (!a) { a = acc(); out.set(k, a); } return a; };
  for (const r of d.attendance) {
    const k = key.att(r); if (k == null) continue;
    const m = workedMinutes(r);
    const a = get(k); a.labourMinutes += m; a.labourCost += (m / 60) * d.rate(r.userId.toHexString());
  }
  for (const m of d.movements) { const k = key.mov(m); if (k != null) get(k).materialCost += signedQty(m) * m.price; }
  for (const e of d.expenses) { const k = key.exp(e); if (k != null) get(k).expenses += e.amount; }
  for (const i of d.invoices) {
    if (inRange(i.issueDate, d.range)) { const k = key.inv(i); if (k != null) get(k).revenue += i.totals.base; }
    for (const p of i.payments) if (inRange(p.at, d.range)) { const k = key.pay(i, p.at); if (k != null) get(k).received += p.amount; }
  }
  return out;
}

function months(rg: Range) {
  const list: string[] = [];
  const d = new Date(rg.from.getFullYear(), rg.from.getMonth(), 1);
  while (d <= rg.to && list.length < 40) { list.push(monthKey(d)); d.setMonth(d.getMonth() + 1); }
  return list;
}

function requireFinance(req: Request) {
  if (!can(req, 'finance:view')) throw forbidden('PERMISSION', 'Nemáte oprávnění k financím');
}

// ---------------------------------------------------------------- přehled

export async function overview(req: Request, q: Filter) {
  const d = await loadData(req, q);
  const total = group(d, { att: () => 'all', mov: () => 'all', exp: () => 'all', inv: () => 'all', pay: () => 'all' }).get('all') ?? acc();
  const byMonth = group(d, { att: (r) => monthKey(r.start), mov: (m) => monthKey(m.date), exp: (e) => monthKey(e.date), inv: (i) => monthKey(i.issueDate), pay: (_i, at) => monthKey(at) });
  const cats = new Map<string, number>();
  for (const e of d.expenses) cats.set(e.category, (cats.get(e.category) ?? 0) + e.amount);
  // Pohledávky jsou stav k dnešku (nezávisle na období).
  const open = d.invoices.filter((i) => i.status === 'issued');
  return {
    range: d.range,
    totals: finish(total),
    receivables: {
      outstanding: r2(open.reduce((s, i) => s + i.totals.total - i.paid, 0)),
      overdue: r2(open.filter((i) => invoiceState(i) === 'overdue').reduce((s, i) => s + i.totals.total - i.paid, 0)),
      overdueCount: open.filter((i) => invoiceState(i) === 'overdue').length,
    },
    months: months(d.range).map((m) => ({ month: m, ...finish(byMonth.get(m) ?? acc()) })),
    expensesByCategory: [...cats.entries()].map(([k, v]) => ({ category: k, label: EXPENSE_CATEGORY_LABEL[k] ?? k, amount: r2(v) })).sort((a, b) => b.amount - a.amount),
    ratesMissing: [...new Set(d.attendance.map((r) => r.userId.toHexString()))].filter((id) => !d.rate(id)).map((id) => { const u = d.users.get(id); return u ? userName(u) : id; }),
  };
}

financeRouter.get('/finance/overview', requirePerm('finance:view'), async (req, res) => {
  res.json(await overview(req, parse(zFilter, req.query)));
});

// ---------------------------------------------------------------- nákladovost staveb

async function projectsCosting(req: Request, q: Filter) {
  const d = await loadData(req, q, { allTime: true });
  const by = group(d, {
    att: (r) => r.projectId?.toHexString() ?? null, mov: (m) => m.projectId?.toHexString() ?? null, exp: (e) => e.projectId?.toHexString() ?? null,
    inv: (i) => i.projectId?.toHexString() ?? null, pay: (i) => i.projectId?.toHexString() ?? null,
  });
  // Zahrneme i stavby bez nákladů (aby bylo vidět, že na nich zatím nic není).
  const ids = await visibleProjects(req, q);
  const all = await req.scope!.find<Project>('projects', { ...(ids ? { _id: { $in: ids } } : {}), status: { $ne: 'cancelled' } }).toArray();
  const managers = new Map([...d.users.entries()].map(([k, u]) => [k, userName(u)]));
  const overhead = group(d, { att: (r) => (r.projectId ? null : 'x'), mov: (m) => (m.projectId ? null : 'x'), exp: (e) => (e.projectId ? null : 'x'), inv: () => null, pay: () => null }).get('x');
  return {
    range: d.range,
    items: all.map((p) => {
      const f = finish(by.get(p._id!.toHexString()) ?? acc());
      return { id: p._id!.toHexString(), name: p.name, status: p.status, managerName: p.managerId ? (managers.get(p.managerId.toHexString()) ?? null) : null, budget: p.budget ?? null, budgetUsed: p.budget ? Math.round((f.costs / p.budget) * 1000) / 10 : null, ...f };
    }).sort((a, b) => b.costs - a.costs),
    overhead: overhead ? finish(overhead) : null,
  };
}

financeRouter.get('/finance/projects', requirePerm('finance:view'), async (req, res) => {
  res.json(await projectsCosting(req, parse(zFilter, req.query)));
});

/** Detail nákladovosti stavby: plán vs. skutečnost materiálu, práce po lidech, výdaje, faktury. */
financeRouter.get('/finance/projects/:id', requirePerm('finance:view'), async (req, res) => {
  const p = await getAccessibleProject(req, req.params.id);
  const q = { ...parse(zFilter, req.query), projectId: p._id.toHexString() };
  const d = await loadData(req, q, { allTime: true });
  const total = group(d, { att: () => 'a', mov: () => 'a', exp: () => 'a', inv: () => 'a', pay: () => 'a' }).get('a') ?? acc();
  const people = new Map<string, { minutes: number; cost: number }>();
  for (const r of d.attendance) {
    const k = r.userId.toHexString(); const m = workedMinutes(r);
    const x = people.get(k) ?? { minutes: 0, cost: 0 }; x.minutes += m; x.cost += (m / 60) * d.rate(k); people.set(k, x);
  }
  const mats = new Map<string, { name: string; qty: number; cost: number }>();
  for (const m of d.movements) {
    const x = mats.get(m.materialName) ?? { name: m.materialName, qty: 0, cost: 0 };
    x.qty += signedQty(m); x.cost += signedQty(m) * m.price; mats.set(m.materialName, x);
  }
  const norm = (s: string) => s.trim().toLowerCase();
  const plan = (p.requiredMaterials ?? []).map((rm) => {
    const actual = [...mats.values()].find((m) => norm(m.name) === norm(rm.name));
    return { name: rm.name, unit: rm.unit, planned: rm.qty, actual: actual ? r2(actual.qty) : 0, diff: r2((actual?.qty ?? 0) - rm.qty) };
  });
  const cats = new Map<string, number>();
  for (const e of d.expenses) cats.set(e.category, (cats.get(e.category) ?? 0) + e.amount);
  res.json({
    project: { id: p._id.toHexString(), name: p.name, budget: p.budget ?? null, status: p.status },
    totals: finish(total),
    people: [...people.entries()].map(([id, x]) => ({ userId: id, name: d.users.get(id) ? userName(d.users.get(id)!) : '?', hours: r2(x.minutes / 60), cost: r2(x.cost), rate: d.rate(id) })).sort((a, b) => b.hours - a.hours),
    materials: [...mats.values()].map((m) => ({ ...m, qty: r2(m.qty), cost: r2(m.cost) })).sort((a, b) => b.cost - a.cost),
    plan,
    expensesByCategory: [...cats.entries()].map(([k, v]) => ({ category: k, label: EXPENSE_CATEGORY_LABEL[k] ?? k, amount: r2(v) })),
    invoices: d.invoices.map((i) => ({ id: i._id!.toHexString(), number: i.number, issueDate: i.issueDate, total: i.totals.total, base: i.totals.base, paid: i.paid, state: invoiceState(i) })),
  });
});

// ---------------------------------------------------------------- zaměstnanci (statistiky)

async function employeeStats(req: Request, q: Filter) {
  const rg = range(q);
  const ids = await visibleProjects(req, q);
  const restrict = ids ? { projectId: { $in: ids } } : {};
  const user = q.userId ? { userId: oidParam(q.userId) } : {};
  const [att, logs, movs, exps, users] = await Promise.all([
    req.scope!.find<AttendanceRecord>('attendance', { ...restrict, ...user, status: { $ne: 'rejected' }, end: { $ne: null }, start: { $gte: rg.from, $lte: rg.to } }).toArray(),
    req.scope!.aggregate<{ _id: ObjectId; n: number; hours: number }>('workLogs', [{ $match: { ...restrict, ...user, date: { $gte: rg.from, $lte: rg.to } } }, { $group: { _id: '$userId', n: { $sum: 1 }, hours: { $sum: { $ifNull: ['$hours', 0] } } } }]).toArray(),
    req.scope!.aggregate<{ _id: ObjectId; n: number }>('materialMovements', [{ $match: { ...restrict, ...user, voidedAt: null, date: { $gte: rg.from, $lte: rg.to } } }, { $group: { _id: '$userId', n: { $sum: 1 } } }]).toArray(),
    req.scope!.aggregate<{ _id: ObjectId; amount: number; n: number }>('expenses', [{ $match: { ...restrict, ...user, status: { $in: ['approved', 'paid', 'pending'] }, date: { $gte: rg.from, $lte: rg.to } } }, { $group: { _id: '$userId', amount: { $sum: '$amount' }, n: { $sum: 1 } } }]).toArray(),
    req.scope!.find<TenantUser>('users', {}).project<TenantUser>({ firstName: 1, lastName: 1, hourlyCost: 1, position: 1, active: 1 }).toArray(),
  ]);
  const workday = (req.tenant!.companyConfig?.workdayHours ?? 8) * 60;
  const def = billingOf(req.tenant!).defaultHourlyCost ?? 0;
  const showCost = can(req, 'finance:view');
  const per = new Map<string, { minutes: number; days: Map<string, number>; projects: Set<string> }>();
  for (const r of att) {
    const k = r.userId.toHexString();
    const x = per.get(k) ?? { minutes: 0, days: new Map(), projects: new Set() };
    const m = workedMinutes(r);
    x.minutes += m;
    const day = r.start.toISOString().slice(0, 10);
    x.days.set(day, (x.days.get(day) ?? 0) + m);
    if (r.projectId) x.projects.add(r.projectId.toHexString());
    per.set(k, x);
  }
  const lm = new Map(logs.map((l) => [l._id.toHexString(), l]));
  const mm = new Map(movs.map((l) => [l._id.toHexString(), l.n]));
  const em = new Map(exps.map((l) => [l._id.toHexString(), l]));
  const items = users
    .filter((u) => per.has(u._id!.toHexString()) || lm.has(u._id!.toHexString()) || em.has(u._id!.toHexString()) || (u.active && !q.userId && !ids))
    .filter((u) => !q.userId || u._id!.toHexString() === q.userId)
    .map((u) => {
      const k = u._id!.toHexString();
      const x = per.get(k);
      const minutes = x?.minutes ?? 0;
      const overtime = x ? [...x.days.values()].reduce((s, m) => s + Math.max(0, m - workday), 0) : 0;
      return {
        userId: k, name: userName(u), position: u.position ?? null,
        hours: r2(minutes / 60), days: x?.days.size ?? 0, overtimeHours: r2(overtime / 60), projects: x?.projects.size ?? 0,
        worklogs: lm.get(k)?.n ?? 0, worklogHours: r2(lm.get(k)?.hours ?? 0), materialEntries: mm.get(k) ?? 0,
        expenses: r2(em.get(k)?.amount ?? 0), expenseCount: em.get(k)?.n ?? 0,
        ...(showCost ? { labourCost: r2((minutes / 60) * (u.hourlyCost ?? def)) } : {}),
      };
    })
    .sort((a, b) => b.hours - a.hours);
  return { range: rg, items, showCost };
}

financeRouter.get('/statistics/employees', requirePerm('statistics:view'), async (req, res) => {
  res.json(await employeeStats(req, parse(zFilter, req.query)));
});

// ---------------------------------------------------------------- nákladové sazby

financeRouter.get('/finance/rates', requirePerm('finance:manage'), async (req, res) => {
  const users = await req.scope!.find<TenantUser>('users', { active: true }).project<TenantUser>({ firstName: 1, lastName: 1, position: 1, hourlyCost: 1 }).sort({ lastName: 1 }).toArray();
  res.json({ items: users.map((u) => ({ userId: u._id!.toHexString(), name: userName(u), position: u.position ?? null, hourlyCost: u.hourlyCost ?? null })), defaultHourlyCost: billingOf(req.tenant!).defaultHourlyCost ?? null });
});

financeRouter.put('/finance/rates', requirePerm('finance:manage'), async (req, res) => {
  const b = parse(z.object({ items: z.array(z.object({ userId: z.string().length(24), hourlyCost: z.number().min(0).max(100_000).nullable() })).max(1000) }), req.body);
  let n = 0;
  for (const it of b.items) {
    const r = await req.scope!.updateOne<TenantUser>('users', { _id: oidParam(it.userId) }, { $set: { hourlyCost: it.hourlyCost } });
    n += r.modifiedCount;
  }
  await audit(req.actor!, 'finance.rates_updated', { tenantId: req.tenant!._id, ip: req.ip, detail: { count: n } });
  res.json({ updated: n });
});

// ---------------------------------------------------------------- exporty CSV / Excel / PDF

interface Table { title: string; subtitle: string; columns: { label: string; money?: boolean; num?: boolean }[]; rows: (string | number | null)[][] }

async function buildReport(req: Request, report: string, q: Filter): Promise<Table> {
  const d = (x: Date) => x.toLocaleDateString('cs-CZ');
  if (report === 'overview') {
    requireFinance(req);
    const o = await overview(req, q);
    return {
      title: 'Finanční přehled', subtitle: `${d(o.range.from)} – ${d(o.range.to)}`,
      columns: [{ label: 'Měsíc' }, { label: 'Tržby (bez DPH)', money: true }, { label: 'Přijaté platby', money: true }, { label: 'Práce', money: true }, { label: 'Materiál', money: true }, { label: 'Výdaje', money: true }, { label: 'Náklady celkem', money: true }, { label: 'Zisk', money: true }],
      rows: [...o.months.map((m) => [m.month, m.revenue, m.received, m.labourCost, m.materialCost, m.expenses, m.costs, m.profit]), ['Celkem', o.totals.revenue, o.totals.received, o.totals.labourCost, o.totals.materialCost, o.totals.expenses, o.totals.costs, o.totals.profit]],
    };
  }
  if (report === 'projects') {
    requireFinance(req);
    const o = await projectsCosting(req, q);
    return {
      title: 'Nákladovost staveb', subtitle: q.from || q.to ? `${d(o.range.from)} – ${d(o.range.to)}` : 'Celá doba',
      columns: [{ label: 'Stavba' }, { label: 'Stavbyvedoucí' }, { label: 'Rozpočet', money: true }, { label: 'Tržby', money: true }, { label: 'Hodiny', num: true }, { label: 'Práce', money: true }, { label: 'Materiál', money: true }, { label: 'Výdaje', money: true }, { label: 'Náklady', money: true }, { label: 'Zisk', money: true }, { label: 'Marže %', num: true }],
      rows: o.items.map((p) => [p.name, p.managerName, p.budget, p.revenue, p.labourHours, p.labourCost, p.materialCost, p.expenses, p.costs, p.profit, p.margin]),
    };
  }
  if (report === 'employees') {
    if (!can(req, 'statistics:view')) throw forbidden('PERMISSION', 'Nemáte oprávnění');
    const o = await employeeStats(req, q);
    return {
      title: 'Výkonnost zaměstnanců', subtitle: `${d(o.range.from)} – ${d(o.range.to)}`,
      columns: [{ label: 'Zaměstnanec' }, { label: 'Odpracováno h', num: true }, { label: 'Dní', num: true }, { label: 'Přesčasy h', num: true }, { label: 'Staveb', num: true }, { label: 'Zápisů', num: true }, { label: 'Pohybů materiálu', num: true }, { label: 'Výdaje', money: true }, ...(o.showCost ? [{ label: 'Náklad práce', money: true }] : [])],
      rows: o.items.map((e) => [e.name, e.hours, e.days, e.overtimeHours, e.projects, e.worklogs, e.materialEntries, e.expenses, ...(o.showCost ? [e.labourCost ?? 0] : [])]),
    };
  }
  throw badRequest('REPORT', 'Neznámý přehled');
}

async function sendTable(res: Response, t: Table, format: string, filename: string) {
  if (format === 'csv') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}.csv"`);
    const fmt = (v: string | number | null) => (typeof v === 'number' ? String(v).replace('.', ',') : v);
    return res.send(csv([[t.title, t.subtitle], t.columns.map((c) => c.label), ...t.rows.map((r) => r.map(fmt))]));
  }
  if (format === 'xlsx') {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Řemeslníci';
    const ws = wb.addWorksheet(t.title.slice(0, 31));
    ws.addRow([t.title]).font = { bold: true, size: 14 };
    ws.addRow([t.subtitle]);
    ws.addRow([]);
    const head = ws.addRow(t.columns.map((c) => c.label));
    head.font = { bold: true, color: { argb: 'FFF5F3EE' } };
    head.eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF18232E' } }; });
    for (const r of t.rows) {
      // Text začínající znakem vzorce se uloží jako prostý text (ochrana proti formula injection).
      ws.addRow(r.map((v) => (typeof v === 'string' && /^[=+\-@]/.test(v) ? `'${v}` : v)));
    }
    t.columns.forEach((c, i) => {
      const column = ws.getColumn(i + 1);
      column.width = i === 0 ? 34 : 16;
      if (c.money) column.numFmt = '#,##0.00 "Kč"';
      else if (c.num) column.numFmt = '#,##0.0';
    });
    ws.views = [{ state: 'frozen', ySplit: 4 }];
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}.xlsx"`);
    await wb.xlsx.write(res);
    return res.end();
  }
  if (format === 'pdf') {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 36, info: { Title: t.title } });
    doc.registerFont('regular', path.join(FONT_DIR, 'DejaVuSans.ttf'));
    doc.registerFont('bold', path.join(FONT_DIR, 'DejaVuSans-Bold.ttf'));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}.pdf"`);
    doc.pipe(res);
    doc.rect(36, 30, 770, 3).fill('#B76B45');
    doc.fillColor('#18232E').font('bold').fontSize(18).text(t.title, 36, 44);
    doc.font('regular').fontSize(9).fillColor('#6B7177').text(t.subtitle);
    const widths = t.columns.map((_, i) => (i === 0 ? 170 : Math.floor(600 / Math.max(1, t.columns.length - 1))));
    let y = 96;
    const drawRow = (cells: (string | number | null)[], bold: boolean, fill?: string) => {
      if (y > 540) { doc.addPage(); y = 40; }
      if (fill) doc.rect(36, y - 3, 770, 16).fill(fill);
      let x = 36;
      cells.forEach((v, i) => {
        const c = t.columns[i];
        const s = v == null ? '—' : typeof v === 'number' ? (c?.money ? `${v.toLocaleString('cs-CZ', { maximumFractionDigits: 0 })} Kč` : v.toLocaleString('cs-CZ')) : String(v);
        doc.font(bold ? 'bold' : 'regular').fontSize(7.5).fillColor(fill === '#18232E' ? '#F5F3EE' : '#18232E').text(s, x + 3, y, { width: widths[i] - 6, align: i === 0 ? 'left' : 'right', lineBreak: false, ellipsis: true });
        x += widths[i];
      });
      y += 16;
    };
    drawRow(t.columns.map((c) => c.label), true, '#18232E');
    t.rows.forEach((r, i) => drawRow(r, false, i % 2 ? '#F5F3EE' : undefined));
    doc.font('regular').fontSize(7).fillColor('#6B7177').text(`Vygenerováno ${new Date().toLocaleString('cs-CZ')} · Řemeslníci`, 36, 560);
    doc.end();
    return;
  }
  throw badRequest('FORMAT', 'Neznámý formát');
}

financeRouter.get('/finance/export', async (req, res) => {
  const q = parse(zFilter.extend({ report: z.enum(['overview', 'projects', 'employees']), format: z.enum(['csv', 'xlsx', 'pdf']) }), req.query);
  if (q.report === 'employees' ? !can(req, 'statistics:export') : !can(req, 'finance:export')) throw forbidden('PERMISSION', 'Nemáte oprávnění k exportu');
  const t = await buildReport(req, q.report, q);
  await audit(req.actor!, 'finance.exported', { tenantId: req.tenant!._id, ip: req.ip, detail: { report: q.report, format: q.format } });
  await sendTable(res, t, q.format, `${q.report}-${new Date().toISOString().slice(0, 10)}`);
});
