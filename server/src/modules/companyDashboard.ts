import { Router } from 'express';
import type { ObjectId } from '../lib/docstore.js';
import { can } from '../lib/permissions.js';
import { assignedProjectIds, dayEnd, dayStart, deadlineState, recordScope, seesAllProjects, userName } from '../lib/projectAccess.js';
import type { AttendanceRecord, Expense, Leave, Material, MaterialMovement, Notification, Project, Task, TenantUser } from '../types.js';
import { companyConfig } from './companyTeam.js';
import { overview } from './finance.js';
import { stockLevels } from './materials.js';

/**
 * Firemní přehled (sekce 6.2): data pro widgety domovské obrazovky.
 * Každý widget se počítá jen tehdy, když ho firma zobrazuje a uživatel na něj má oprávnění;
 * rozsah staveb (vše / přiřazené) se vynucuje stejně jako v ostatních modulech.
 */
export const companyDashboardRouter = Router();

const r2 = (n: number) => Math.round(n * 100) / 100;

companyDashboardRouter.get('/dashboard', async (req, res) => {
  const scope = req.scope!;
  const now = new Date();
  const today = dayStart(now);
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const visible = companyConfig(req).dashboard.filter((w) => !w.hidden).map((w) => w.id);
  const want = (id: string) => visible.includes(id as never);
  const all = seesAllProjects(req);
  const pids = all ? null : await assignedProjectIds(req);
  const projF = pids ? { _id: { $in: pids } } : {};
  const onProjects = pids ? { projectId: { $in: pids } } : {};
  const out: Record<string, unknown> = {};
  const users = new Map<string, string>();
  const nameOf = async (ids: ObjectId[]) => {
    const missing = ids.filter((i) => !users.has(i.toHexString()));
    if (missing.length) for (const u of await scope.find<TenantUser>('users', { _id: { $in: missing } }).project<TenantUser>({ firstName: 1, lastName: 1 }).toArray()) users.set(u._id!.toHexString(), userName(u));
    return (id: ObjectId) => users.get(id.toHexString()) ?? '—';
  };
  const projNames = new Map((await scope.find<Project>('projects', projF).project<Project>({ name: 1 }).toArray()).map((p) => [p._id!.toHexString(), p.name]));
  const pName = (id?: ObjectId | null) => (id ? (projNames.get(id.toHexString()) ?? '—') : 'Bez stavby');

  if (want('projects') && can(req, 'projects:view')) {
    const rows = await scope.aggregate<{ _id: string; n: number }>('projects', [{ $match: projF }, { $group: { _id: '$status', n: { $sum: 1 } } }]).toArray();
    const by = Object.fromEntries(rows.map((r) => [r._id, r.n]));
    const recent = await scope.find<Project>('projects', { ...projF, status: 'active' }).sort({ updatedAt: -1 }).limit(5).toArray();
    out.projects = { active: by.active ?? 0, planned: by.planned ?? 0, completed: by.completed ?? 0, recent: recent.map((p) => ({ id: p._id!.toHexString(), name: p.name, address: p.address, dueDate: p.dueDate ?? null, deadline: deadlineState(p).state })) };
  }

  if (want('deadlines') && can(req, 'projects:view')) {
    const soon = new Date(today.getTime() + 14 * 86_400_000);
    const list = await scope.find<Project>('projects', { ...projF, status: { $in: ['planned', 'active'] as Project['status'][] }, dueDate: { $ne: null, $lte: dayEnd(soon) } }).sort({ dueDate: 1 }).limit(8).toArray();
    out.deadlines = list.map((p) => ({ id: p._id!.toHexString(), name: p.name, dueDate: p.dueDate, ...deadlineState(p) }));
  }

  if (want('people') && (can(req, 'attendance:view') || can(req, 'planning:view'))) {
    const f = await recordScope(req, 'attendance:view');
    const open = await scope.find<AttendanceRecord>('attendance', { ...f, end: null, start: { $gte: new Date(now.getTime() - 24 * 3_600_000) } }).sort({ start: 1 }).toArray();
    const [leaves, staff] = await Promise.all([
      scope.find<Leave>('leaves', { status: 'approved', from: { $lte: dayEnd(today) }, to: { $gte: today } }).toArray(),
      scope.count<TenantUser>('users', { active: true }),
    ]);
    const nm = await nameOf([...open.map((r) => r.userId), ...leaves.map((l) => l.userId)]);
    out.people = {
      working: open.map((r) => ({ name: nm(r.userId), project: pName(r.projectId), since: r.start, onBreak: r.breaks.some((b) => !b.end) })),
      onLeave: leaves.map((l) => ({ name: nm(l.userId), type: l.type })),
      staff,
    };
  }

  if (want('tasks') && can(req, 'tasks:view')) {
    const base = { ...onProjects, status: { $in: ['open', 'in_progress'] as Task['status'][] } };
    const [open, overdue, mine, list] = await Promise.all([
      scope.count<Task>('tasks', base),
      scope.count<Task>('tasks', { ...base, dueDate: { $ne: null, $lt: today } }),
      scope.count<Task>('tasks', { ...base, assigneeId: req.user!._id }),
      scope.find<Task>('tasks', base).sort({ dueDate: 1, priority: -1 }).limit(6).toArray(),
    ]);
    const nm = await nameOf(list.flatMap((t) => (t.assigneeId ? [t.assigneeId] : [])));
    out.tasks = { open, overdue, mine, items: list.map((t) => ({ id: t._id!.toHexString(), title: t.title, project: pName(t.projectId), projectId: t.projectId.toHexString(), assignee: t.assigneeId ? nm(t.assigneeId) : null, dueDate: t.dueDate ?? null, overdue: !!t.dueDate && t.dueDate < today, priority: t.priority })) };
  }

  if (want('materials') && can(req, 'materials:view')) {
    const movs = await scope.find<MaterialMovement>('materialMovements', { ...onProjects, voidedAt: null, type: { $in: ['consumption', 'return'] }, date: { $gte: monthStart } }).toArray();
    const mats = new Map((await scope.find<Material>('materials', {}).toArray()).map((m) => [m._id!.toHexString(), m]));
    const agg = new Map<string, { qty: number; value: number }>();
    for (const m of movs) {
      const k = m.materialId.toHexString();
      const sign = m.type === 'return' ? -1 : 1;
      const price = m.unitPrice ?? mats.get(k)?.price ?? 0;
      const a = agg.get(k) ?? { qty: 0, value: 0 };
      a.qty += sign * m.qty; a.value += sign * m.qty * price; agg.set(k, a);
    }
    const stock = all ? await stockLevels(scope) : null;
    const low = stock ? [...mats.values()].filter((m) => m.active && m.minStock != null && (stock.get(m._id!.toHexString()) ?? 0) < m.minStock).map((m) => ({ name: m.name, stock: stock.get(m._id!.toHexString()) ?? 0, min: m.minStock, unit: m.unit })) : [];
    out.materials = {
      monthValue: r2([...agg.values()].reduce((s, a) => s + a.value, 0)),
      top: [...agg.entries()].map(([k, a]) => ({ name: mats.get(k)?.name ?? '—', unit: mats.get(k)?.unit ?? '', qty: r2(a.qty), value: r2(a.value) })).filter((x) => x.qty > 0).sort((a, b) => b.value - a.value).slice(0, 5),
      low,
    };
  }

  if (want('expenses') && (can(req, 'expenses:view') || can(req, 'expenses:create'))) {
    const f = await recordScope(req, 'expenses:view');
    const list = await scope.find<Expense>('expenses', { ...f, date: { $gte: monthStart } }).toArray();
    const sum = (s: string[]) => r2(list.filter((e) => s.includes(e.status)).reduce((x, e) => x + e.amount, 0));
    out.expenses = { approved: sum(['approved', 'paid']), pending: sum(['pending']), pendingCount: list.filter((e) => e.status === 'pending').length, toReimburse: r2(list.filter((e) => e.status === 'approved' && e.paymentMethod === 'own_money').reduce((x, e) => x + e.amount, 0)) };
  }

  if (want('revenue') && can(req, 'finance:view')) {
    const o = await overview(req, {} as never);
    out.revenue = { months: o.months.map((m) => ({ month: m.month, revenue: m.revenue, costs: m.costs, profit: m.profit })), totals: { revenue: o.totals.revenue, costs: o.totals.costs, profit: o.totals.profit }, receivables: o.receivables };
  }

  if (want('approvals')) {
    const items: { kind: string; label: string; count: number; link: string }[] = [];
    if (can(req, 'attendance:approve')) items.push({ kind: 'attendance', label: 'Docházka', count: await scope.count<AttendanceRecord>('attendance', { ...(all ? {} : onProjects), status: 'submitted' }), link: '/firma/dochazka' });
    if (can(req, 'expenses:approve')) items.push({ kind: 'expenses', label: 'Výdaje', count: await scope.count<Expense>('expenses', { ...(all ? {} : onProjects), status: 'pending' }), link: '/firma/vydaje' });
    if (can(req, 'worklogs:approve')) items.push({ kind: 'worklogs', label: 'Zápisy práce', count: await scope.count('workLogs', { ...(all ? {} : onProjects), status: 'submitted' }), link: '/firma/stavby' });
    if (can(req, 'planning:update') || can(req, 'attendance:approve')) items.push({ kind: 'leaves', label: 'Žádosti o volno', count: await scope.count<Leave>('leaves', { status: 'requested' }), link: '/firma/planovani' });
    if (items.length) out.approvals = items;
  }

  if (want('alerts')) {
    const list = await scope.find<Notification>('notifications', { userId: req.user!._id, readAt: null }).sort({ createdAt: -1 }).limit(6).toArray();
    out.alerts = list.map((n) => ({ id: n._id!.toHexString(), title: n.title, message: n.message, link: n.link ?? null, at: n.createdAt }));
  }

  res.json({ widgets: out, generatedAt: now });
});
