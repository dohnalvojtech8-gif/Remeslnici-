import { Router, type Request } from 'express';
import type { ObjectId } from '../lib/docstore.js';
import { z } from 'zod';
import { col } from '../db.js';
import { audit } from '../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { notify } from '../lib/notify.js';
import { can, requirePerm } from '../lib/permissions.js';
import { dayEnd, dayStart, deadlineState, getAccessibleProject, oidParam, projectFilter, seesAllProjects } from '../lib/projectAccess.js';
import { escapeRegex, parse, zDate, zEmail } from '../lib/validate.js';
import type { Leave, Project, ProjectAssignment, StoredFile, Task, TenantUser } from '../types.js';
import { registerFileAccess } from './files.js';

/** Montováno pod /company za requireTenantUser. */
export const projectsRouter = Router();

const nullableText = (max: number) => z.string().trim().max(max).nullable().optional().or(z.literal('').transform(() => null));

const zProject = z.object({
  name: z.string().trim().min(2).max(160),
  code: nullableText(40),
  customer: z.object({
    name: z.string().trim().min(1).max(160),
    contact: nullableText(120),
    phone: z.string().trim().regex(/^\+?[\d\s]{9,20}$/, 'Neplatný telefon').nullable().optional().or(z.literal('').transform(() => null)),
    email: zEmail.nullable().optional().or(z.literal('').transform(() => null)),
  }),
  address: z.string().trim().min(3).max(300),
  gps: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).nullable().optional(),
  startDate: zDate.nullable().optional(),
  dueDate: zDate.nullable().optional(),
  description: nullableText(5000),
  budget: z.number().min(0).max(1_000_000_000).nullable().optional(),
  conditions: nullableText(5000),
  requirements: nullableText(5000),
  requiredMaterials: z.array(z.object({ name: z.string().trim().min(1).max(120), qty: z.number().min(0).max(1_000_000), unit: z.string().trim().min(1).max(20) })).max(200).optional(),
  managerId: z.string().length(24).nullable().optional(),
  status: z.enum(['planned', 'active']).optional(),
});

const WARN_DAYS = 7;

async function userNames(req: Request, ids: (ObjectId | null | undefined)[]) {
  const list = ids.filter(Boolean) as ObjectId[];
  if (!list.length) return new Map<string, string>();
  const users = await req.scope!.find<TenantUser>('users', { _id: { $in: list } }).project<{ _id: ObjectId; firstName: string; lastName: string }>({ firstName: 1, lastName: 1 }).toArray();
  return new Map(users.map((u) => [u._id.toHexString(), `${u.firstName} ${u.lastName}`]));
}

function publicProject(p: Project, names: Map<string, string>, extra: Record<string, unknown> = {}) {
  const dl = deadlineState(p, WARN_DAYS);
  return {
    id: p._id!.toHexString(),
    name: p.name,
    code: p.code ?? null,
    customer: p.customer,
    address: p.address,
    gps: p.gps ?? null,
    startDate: p.startDate ?? null,
    dueDate: p.dueDate ?? null,
    description: p.description ?? null,
    budget: p.budget ?? null,
    conditions: p.conditions ?? null,
    requirements: p.requirements ?? null,
    requiredMaterials: p.requiredMaterials ?? [],
    managerId: p.managerId?.toHexString() ?? null,
    managerName: p.managerId ? (names.get(p.managerId.toHexString()) ?? null) : null,
    status: p.status,
    deadline: dl.state,
    daysLeft: dl.daysLeft,
    completedAt: p.completedAt ?? null,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    ...extra,
  };
}

async function validateManager(req: Request, managerId: string | null | undefined) {
  if (!managerId) return null;
  const id = oidParam(managerId);
  const u = await req.scope!.findOne<TenantUser>('users', { _id: id, active: true });
  if (!u) throw badRequest('MANAGER_NOT_FOUND', 'Stavbyvedoucí nebyl nalezen');
  return id;
}

/** Úprava stavby: oprávnění projects:update + přístup ke stavbě (stavbyvedoucí jen své). */
async function editableProject(req: Request, id: unknown) {
  const p = await getAccessibleProject(req, id);
  if (!can(req, 'projects:update')) throw forbidden('PERMISSION', 'Nemáte oprávnění upravovat stavbu');
  return p;
}

// ---------------------------------------------------------------- stavby

projectsRouter.get('/projects', requirePerm('projects:view'), async (req, res) => {
  const q = parse(
    z.object({
      status: z.enum(['planned', 'active', 'completed', 'cancelled', 'open', 'all']).optional(),
      search: z.string().trim().max(80).optional(),
      deadline: z.enum(['neutral', 'warning', 'overdue', 'done']).optional(),
      managerId: z.string().length(24).optional(),
    }),
    req.query,
  );
  const f: Record<string, unknown> = { ...(await projectFilter(req)) };
  const status = q.status ?? 'open';
  if (status === 'open') f.status = { $in: ['planned', 'active'] };
  else if (status !== 'all') f.status = status;
  if (q.managerId) f.managerId = oidParam(q.managerId);
  if (q.search) {
    const rx = new RegExp(escapeRegex(q.search), 'i');
    f.$or = [{ name: rx }, { code: rx }, { address: rx }, { 'customer.name': rx }];
  }
  const projects = await req.scope!.find<Project>('projects', f).sort({ dueDate: 1, name: 1 }).limit(1000).toArray();
  const ids = projects.map((p) => p._id!);
  const today = dayStart(new Date());
  const [names, counts, taskCounts] = await Promise.all([
    userNames(req, projects.map((p) => p.managerId)),
    req.scope!
      .aggregate<{ _id: ObjectId; n: number }>('projectAssignments', [{ $match: { projectId: { $in: ids }, to: { $gte: today } } }, { $group: { _id: '$projectId', users: { $addToSet: '$userId' } } }, { $project: { n: { $size: '$users' } } }])
      .toArray(),
    req.scope!.aggregate<{ _id: ObjectId; open: number }>('tasks', [{ $match: { projectId: { $in: ids }, status: { $ne: 'done' } } }, { $group: { _id: '$projectId', open: { $sum: 1 } } }]).toArray(),
  ]);
  const people = new Map(counts.map((c) => [c._id.toHexString(), c.n]));
  const tasks = new Map(taskCounts.map((c) => [c._id.toHexString(), c.open]));
  let items = projects.map((p) => publicProject(p, names, { people: people.get(p._id!.toHexString()) ?? 0, openTasks: tasks.get(p._id!.toHexString()) ?? 0 }));
  if (q.deadline) items = items.filter((p) => p.deadline === q.deadline);
  res.json({ items });
});

projectsRouter.post('/projects', requirePerm('projects:create'), async (req, res) => {
  const b = parse(zProject, req.body);
  if (b.startDate && b.dueDate && b.dueDate < b.startDate) throw badRequest('DATES', 'Termín dokončení nesmí být před zahájením');
  const open = await req.scope!.count<Project>('projects', { status: { $in: ['planned', 'active'] } });
  if (open >= req.tenant!.limits.projects) throw forbidden('PROJECT_LIMIT', `Dosažen limit otevřených staveb tarifu (${req.tenant!.limits.projects})`);
  const now = new Date();
  // Stavbyvedoucí s rozsahem „assigned“ zakládá stavby pro sebe (jinak by je neviděl).
  let managerId = await validateManager(req, b.managerId);
  if (!managerId && !seesAllProjects(req)) managerId = req.user!._id;
  const doc: Project = {
    tenantId: req.tenant!._id,
    ...b,
    managerId,
    requiredMaterials: b.requiredMaterials ?? [],
    status: b.status ?? 'planned',
    completedAt: null,
    completedBy: null,
    createdBy: req.user!._id.toHexString(),
    createdAt: now,
    updatedAt: now,
  };
  const r = await req.scope!.insertOne<Project>('projects', doc);
  await audit(req.actor!, 'project.created', { tenantId: req.tenant!._id, target: r.insertedId.toHexString(), ip: req.ip, detail: { name: b.name } });
  if (managerId && !managerId.equals(req.user!._id)) {
    await notify(req.tenant!._id, [managerId], { kind: 'project.manager', title: 'Byli jste určeni stavbyvedoucím', message: `Stavba: ${b.name}`, link: `/firma/stavby/${r.insertedId.toHexString()}` });
  }
  res.status(201).json(publicProject({ ...doc, _id: r.insertedId }, await userNames(req, [managerId])));
});

projectsRouter.get('/projects/:id', requirePerm('projects:view'), async (req, res) => {
  const p = await getAccessibleProject(req, req.params.id);
  const [names, assignments, tasks, files] = await Promise.all([
    userNames(req, [p.managerId]),
    req.scope!.find<ProjectAssignment>('projectAssignments', { projectId: p._id }).sort({ from: 1 }).toArray(),
    req.scope!.aggregate<{ _id: string; n: number }>('tasks', [{ $match: { projectId: p._id } }, { $group: { _id: '$status', n: { $sum: 1 } } }]).toArray(),
    req.scope!.aggregate<{ _id: string; n: number }>('files', [{ $match: { 'link.kind': 'project', 'link.id': p._id, deletedAt: null } }, { $group: { _id: '$category', n: { $sum: 1 } } }]).toArray(),
  ]);
  const people = await userNames(req, assignments.map((a) => a.userId));
  res.json(
    publicProject(p, names, {
      assignments: assignments.map((a) => publicAssignment(a, people)),
      taskCounts: Object.fromEntries(tasks.map((t) => [t._id, t.n])),
      fileCounts: Object.fromEntries(files.map((t) => [t._id, t.n])),
      canEdit: can(req, 'projects:update'),
      canAssign: can(req, 'projects:assign'),
      canManageDocuments: can(req, 'documents:manage'),
    }),
  );
});

projectsRouter.patch('/projects/:id', async (req, res) => {
  const p = await editableProject(req, req.params.id);
  const b = parse(zProject.partial(), req.body);
  if (p.status === 'completed' || p.status === 'cancelled') throw badRequest('CLOSED', 'Uzavřenou stavbu nelze upravovat. Nejprve ji znovu otevřete.');
  const start = b.startDate !== undefined ? b.startDate : p.startDate;
  const due = b.dueDate !== undefined ? b.dueDate : p.dueDate;
  if (start && due && due < start) throw badRequest('DATES', 'Termín dokončení nesmí být před zahájením');
  const set: Record<string, unknown> = { ...b, updatedAt: new Date() };
  if (b.managerId !== undefined) {
    if (!seesAllProjects(req) && b.managerId !== req.user!._id.toHexString()) throw forbidden('PERMISSION', 'Stavbyvedoucího může změnit jen vedení firmy');
    set.managerId = await validateManager(req, b.managerId);
  }
  await req.scope!.updateOne<Project>('projects', { _id: p._id }, { $set: set });
  const changed = Object.keys(b);
  await audit(req.actor!, 'project.updated', { tenantId: req.tenant!._id, target: p._id.toHexString(), ip: req.ip, detail: { fields: changed } });
  if (set.managerId && !(set.managerId as ObjectId).equals(p.managerId ?? req.user!._id) && !(set.managerId as ObjectId).equals(req.user!._id)) {
    await notify(req.tenant!._id, [set.managerId as ObjectId], { kind: 'project.manager', title: 'Byli jste určeni stavbyvedoucím', message: `Stavba: ${p.name}`, link: `/firma/stavby/${p._id.toHexString()}` });
  }
  if (b.dueDate !== undefined && String(b.dueDate) !== String(p.dueDate)) {
    const team = await req.scope!.find<ProjectAssignment>('projectAssignments', { projectId: p._id, to: { $gte: dayStart(new Date()) } }).toArray();
    await notify(req.tenant!._id, team.map((a) => a.userId), { kind: 'project.deadline', title: 'Změna termínu stavby', message: `${p.name}: nový termín ${b.dueDate ? new Date(b.dueDate).toLocaleDateString('cs-CZ') : 'bez termínu'}`, link: `/firma/stavby/${p._id.toHexString()}` }, { exclude: req.user!._id });
  }
  const updated = (await req.scope!.findOne<Project>('projects', { _id: p._id }))!;
  res.json(publicProject(updated, await userNames(req, [updated.managerId])));
});

/** Uzavření stavby – pouze ručně oprávněnou osobou (termín stavbu nikdy neuzavírá automaticky). */
projectsRouter.post('/projects/:id/status', async (req, res) => {
  const p = await editableProject(req, req.params.id);
  const { status, note } = parse(z.object({ status: z.enum(['planned', 'active', 'completed', 'cancelled']), note: nullableText(500) }), req.body);
  if (status === p.status) return res.json({ ok: true });
  if ((status === 'completed' || status === 'cancelled') && !seesAllProjects(req) && !p.managerId?.equals(req.user!._id)) {
    throw forbidden('PERMISSION', 'Stavbu může uzavřít jen vedení firmy nebo její stavbyvedoucí');
  }
  if ((p.status === 'completed' || p.status === 'cancelled') && ['planned', 'active'].includes(status)) {
    const open = await req.scope!.count<Project>('projects', { status: { $in: ['planned', 'active'] } });
    if (open >= req.tenant!.limits.projects) throw forbidden('PROJECT_LIMIT', `Dosažen limit otevřených staveb tarifu (${req.tenant!.limits.projects})`);
  }
  const now = new Date();
  await req.scope!.updateOne<Project>('projects', { _id: p._id }, {
    $set: { status, updatedAt: now, completedAt: status === 'completed' ? now : null, completedBy: status === 'completed' ? req.user!._id.toHexString() : null },
  });
  await audit(req.actor!, `project.${status === 'completed' ? 'completed' : status === 'cancelled' ? 'cancelled' : 'reopened'}`, { tenantId: req.tenant!._id, target: p._id.toHexString(), ip: req.ip, detail: { from: p.status, to: status, note } });
  res.json({ ok: true, status });
});

projectsRouter.delete('/projects/:id', requirePerm('projects:delete'), async (req, res) => {
  const p = await getAccessibleProject(req, req.params.id);
  const linked = await Promise.all(
    (['projectAssignments', 'tasks', 'attendance', 'workLogs', 'materialMovements', 'expenses', 'invoices'] as const).map((c) => req.scope!.count(c, { projectId: p._id })),
  );
  const files = await req.scope!.count<StoredFile>('files', { 'link.kind': 'project', 'link.id': p._id, deletedAt: null });
  if (linked.some((n) => n > 0) || files > 0) throw conflict('HAS_DATA', 'Stavba obsahuje navázaná data (přiřazení, úkoly, docházku, soubory…). Místo smazání ji zrušte.');
  await req.scope!.deleteOne<Project>('projects', { _id: p._id });
  await audit(req.actor!, 'project.deleted', { tenantId: req.tenant!._id, target: p._id.toHexString(), ip: req.ip, detail: { name: p.name } });
  res.status(204).end();
});

projectsRouter.get('/projects/:id/history', requirePerm('projects:view'), async (req, res) => {
  const p = await getAccessibleProject(req, req.params.id);
  const [asg, tasks, files] = await Promise.all([
    req.scope!.find<ProjectAssignment>('projectAssignments', { projectId: p._id }).project<{ _id: ObjectId }>({ _id: 1 }).toArray(),
    req.scope!.find<Task>('tasks', { projectId: p._id }).project<{ _id: ObjectId }>({ _id: 1 }).toArray(),
    req.scope!.find<StoredFile>('files', { 'link.kind': 'project', 'link.id': p._id }).project<{ _id: ObjectId }>({ _id: 1 }).toArray(),
  ]);
  const targets = [p._id, ...asg.map((x) => x._id), ...tasks.map((x) => x._id), ...files.map((x) => x._id)].map((x) => x.toHexString());
  const logs = await col.auditLogs().find({ tenantId: req.tenant!._id, $or: [{ target: { $in: targets } }, { 'detail.projectId': p._id.toHexString() }] }).sort({ at: -1 }).limit(300).toArray();
  res.json({
    items: logs.map((l) => ({ id: l._id!.toHexString(), at: l.at, action: l.action, actor: l.actor.kind === 'system' ? 'Systém' : l.actor.email, detail: l.detail ?? null })),
  });
});

// ---------------------------------------------------------------- přiřazení zaměstnanců

function publicAssignment(a: ProjectAssignment, names: Map<string, string>, projectNames?: Map<string, string>) {
  return {
    id: a._id!.toHexString(),
    projectId: a.projectId.toHexString(),
    projectName: projectNames?.get(a.projectId.toHexString()) ?? null,
    userId: a.userId.toHexString(),
    userName: names.get(a.userId.toHexString()) ?? null,
    from: a.from,
    to: a.to,
    note: a.note ?? null,
  };
}

export interface Collision {
  kind: 'assignment' | 'leave';
  from: Date;
  to: Date;
  projectId?: string;
  projectName?: string;
  leaveType?: string;
}

/** Kolize zaměstnance v období: jiné přiřazení nebo schválená/požadovaná nepřítomnost. */
export async function findCollisions(req: Request, userId: ObjectId, from: Date, to: Date, excludeAssignment?: ObjectId): Promise<Collision[]> {
  const af: Record<string, unknown> = { userId, from: { $lte: to }, to: { $gte: from } };
  if (excludeAssignment) af._id = { $ne: excludeAssignment };
  const [asg, leaves] = await Promise.all([
    req.scope!.find<ProjectAssignment>('projectAssignments', af).toArray(),
    req.scope!.find<Leave>('leaves', { userId, status: { $in: ['approved', 'requested'] }, from: { $lte: to }, to: { $gte: from } }).toArray(),
  ]);
  const projects = await req.scope!.find<Project>('projects', { _id: { $in: asg.map((a) => a.projectId) } }).project<{ _id: ObjectId; name: string }>({ name: 1 }).toArray();
  const pn = new Map(projects.map((p) => [p._id.toHexString(), p.name]));
  return [
    ...asg.map((a) => ({ kind: 'assignment' as const, from: a.from, to: a.to, projectId: a.projectId.toHexString(), projectName: pn.get(a.projectId.toHexString()) })),
    ...leaves.map((l) => ({ kind: 'leave' as const, from: l.from, to: l.to, leaveType: l.type })),
  ];
}

const zAssignment = z.object({
  userId: z.string().length(24),
  from: zDate,
  to: zDate,
  note: nullableText(300),
  /** Potvrzení, že uživatel o kolizích ví a přesto chce přiřadit. */
  confirm: z.boolean().optional(),
});

async function assignableProject(req: Request, id: unknown) {
  const p = await getAccessibleProject(req, id);
  if (!can(req, 'projects:assign')) throw forbidden('PERMISSION', 'Nemáte oprávnění přiřazovat zaměstnance');
  if (p.status === 'completed' || p.status === 'cancelled') throw badRequest('CLOSED', 'Na uzavřenou stavbu nelze přiřazovat');
  return p;
}

projectsRouter.get('/projects/:id/assignments', requirePerm('projects:view'), async (req, res) => {
  const p = await getAccessibleProject(req, req.params.id);
  const list = await req.scope!.find<ProjectAssignment>('projectAssignments', { projectId: p._id }).sort({ from: 1 }).toArray();
  const names = await userNames(req, list.map((a) => a.userId));
  res.json({ items: list.map((a) => publicAssignment(a, names)) });
});

projectsRouter.post('/projects/:id/assignments', async (req, res) => {
  const p = await assignableProject(req, req.params.id);
  const b = parse(zAssignment, req.body);
  const from = dayStart(b.from);
  const to = dayEnd(b.to);
  if (to < from) throw badRequest('DATES', 'Konec přiřazení nesmí být před začátkem');
  if (to.getTime() - from.getTime() > 366 * 86_400_000) throw badRequest('DATES', 'Přiřazení může trvat nejvýše rok');
  const userId = oidParam(b.userId);
  const user = await req.scope!.findOne<TenantUser>('users', { _id: userId, active: true });
  if (!user) throw badRequest('USER_NOT_FOUND', 'Zaměstnanec nebyl nalezen nebo není aktivní');
  const collisions = await findCollisions(req, userId, from, to);
  if (collisions.length && !b.confirm) {
    throw Object.assign(conflict('COLLISION', 'Zaměstnanec má v tomto období jiné přiřazení nebo nepřítomnost'), { details: collisions });
  }
  const now = new Date();
  const doc: ProjectAssignment = { tenantId: req.tenant!._id, projectId: p._id, userId, from, to, note: b.note ?? null, createdBy: req.user!._id.toHexString(), createdAt: now, updatedAt: now };
  const r = await req.scope!.insertOne<ProjectAssignment>('projectAssignments', doc);
  await audit(req.actor!, 'project.assigned', { tenantId: req.tenant!._id, target: r.insertedId.toHexString(), ip: req.ip, detail: { projectId: p._id.toHexString(), user: `${user.firstName} ${user.lastName}`, from, to, collisions: collisions.length } });
  await notify(req.tenant!._id, [userId], { kind: 'plan.assigned', title: 'Nové přiřazení na stavbu', message: `${p.name}, ${fmt(from)} – ${fmt(to)}${p.address ? `, ${p.address}` : ''}`, link: `/firma/stavby/${p._id.toHexString()}` }, { exclude: req.user!._id });
  res.status(201).json({ ...publicAssignment({ ...doc, _id: r.insertedId }, new Map([[userId.toHexString(), `${user.firstName} ${user.lastName}`]])), collisions });
});

const fmt = (d: Date) => d.toLocaleDateString('cs-CZ', { timeZone: 'UTC' });

/** Úprava / přesun přiřazení (i na jinou stavbu nebo jinému zaměstnanci). */
export async function moveAssignment(req: Request, id: unknown, b: { userId?: string; projectId?: string; from?: Date; to?: Date; note?: string | null; confirm?: boolean }) {
  const a = await req.scope!.findOne<ProjectAssignment>('projectAssignments', { _id: oidParam(id) });
  if (!a) throw notFound('Přiřazení nenalezeno');
  const source = await assignableProject(req, a.projectId.toHexString());
  const target = b.projectId && b.projectId !== a.projectId.toHexString() ? await assignableProject(req, b.projectId) : source;
  const userId = b.userId ? oidParam(b.userId) : a.userId;
  if (!userId.equals(a.userId) && !(await req.scope!.findOne<TenantUser>('users', { _id: userId, active: true }))) throw badRequest('USER_NOT_FOUND', 'Zaměstnanec nebyl nalezen nebo není aktivní');
  const from = b.from ? dayStart(b.from) : a.from;
  const to = b.to ? dayEnd(b.to) : a.to;
  if (to < from) throw badRequest('DATES', 'Konec přiřazení nesmí být před začátkem');
  const collisions = await findCollisions(req, userId, from, to, a._id);
  if (collisions.length && !b.confirm) throw Object.assign(conflict('COLLISION', 'Zaměstnanec má v tomto období jiné přiřazení nebo nepřítomnost'), { details: collisions });
  await req.scope!.updateOne<ProjectAssignment>('projectAssignments', { _id: a._id }, { $set: { userId, projectId: target._id, from, to, ...(b.note !== undefined ? { note: b.note } : {}), updatedAt: new Date() } });
  await audit(req.actor!, 'project.assignment_changed', {
    tenantId: req.tenant!._id,
    target: a._id!.toHexString(),
    ip: req.ip,
    detail: { projectId: target._id.toHexString(), fromProject: a.projectId.toHexString(), before: { userId: a.userId.toHexString(), from: a.from, to: a.to }, after: { userId: userId.toHexString(), from, to } },
  });
  const msg = { kind: 'plan.changed', title: 'Změna plánu práce', message: `${target.name}, ${fmt(from)} – ${fmt(to)}`, link: `/firma/stavby/${target._id.toHexString()}` };
  await notify(req.tenant!._id, [userId], msg, { exclude: req.user!._id });
  if (!userId.equals(a.userId)) await notify(req.tenant!._id, [a.userId], { ...msg, title: 'Byli jste odebráni z plánu', message: `${source.name}, ${fmt(a.from)} – ${fmt(a.to)}` }, { exclude: req.user!._id });
  return { collisions };
}

projectsRouter.patch('/assignments/:id', async (req, res) => {
  const b = parse(zAssignment.partial().extend({ projectId: z.string().length(24).optional() }), req.body);
  res.json({ ok: true, ...(await moveAssignment(req, req.params.id, b)) });
});

projectsRouter.delete('/assignments/:id', async (req, res) => {
  const a = await req.scope!.findOne<ProjectAssignment>('projectAssignments', { _id: oidParam(req.params.id) });
  if (!a) throw notFound('Přiřazení nenalezeno');
  const p = await assignableProject(req, a.projectId.toHexString());
  await req.scope!.deleteOne<ProjectAssignment>('projectAssignments', { _id: a._id });
  await audit(req.actor!, 'project.unassigned', { tenantId: req.tenant!._id, target: a._id!.toHexString(), ip: req.ip, detail: { projectId: p._id.toHexString(), userId: a.userId.toHexString(), from: a.from, to: a.to } });
  await notify(req.tenant!._id, [a.userId], { kind: 'plan.removed', title: 'Byli jste odebráni z plánu', message: `${p.name}, ${fmt(a.from)} – ${fmt(a.to)}`, link: '/firma' }, { exclude: req.user!._id });
  res.status(204).end();
});

// ---------------------------------------------------------------- úkoly

const zTask = z.object({
  title: z.string().trim().min(1).max(200),
  description: nullableText(3000),
  assigneeId: z.string().length(24).nullable().optional(),
  dueDate: zDate.nullable().optional(),
  priority: z.enum(['low', 'normal', 'high']).optional(),
  status: z.enum(['open', 'in_progress', 'done']).optional(),
});

function publicTask(t: Task, names: Map<string, string>) {
  return {
    id: t._id!.toHexString(),
    projectId: t.projectId.toHexString(),
    title: t.title,
    description: t.description ?? null,
    assigneeId: t.assigneeId?.toHexString() ?? null,
    assigneeName: t.assigneeId ? (names.get(t.assigneeId.toHexString()) ?? null) : null,
    dueDate: t.dueDate ?? null,
    priority: t.priority,
    status: t.status,
    doneAt: t.doneAt ?? null,
    createdAt: t.createdAt,
  };
}

projectsRouter.get('/projects/:id/tasks', requirePerm('tasks:view'), async (req, res) => {
  const p = await getAccessibleProject(req, req.params.id);
  const tasks = await req.scope!.find<Task>('tasks', { projectId: p._id }).sort({ status: 1, dueDate: 1, createdAt: 1 }).toArray();
  const names = await userNames(req, tasks.map((t) => t.assigneeId));
  res.json({ items: tasks.map((t) => publicTask(t, names)) });
});

/** Úkoly přiřazené přihlášenému uživateli (napříč stavbami). */
projectsRouter.get('/tasks/mine', async (req, res) => {
  const tasks = await req.scope!.find<Task>('tasks', { assigneeId: req.user!._id, status: { $ne: 'done' } }).sort({ dueDate: 1 }).limit(200).toArray();
  const projects = await req.scope!.find<Project>('projects', { _id: { $in: tasks.map((t) => t.projectId) } }).project<{ _id: ObjectId; name: string }>({ name: 1 }).toArray();
  const pn = new Map(projects.map((p) => [p._id.toHexString(), p.name]));
  res.json({ items: tasks.map((t) => ({ ...publicTask(t, new Map()), projectName: pn.get(t.projectId.toHexString()) ?? null })) });
});

projectsRouter.post('/projects/:id/tasks', requirePerm('tasks:create'), async (req, res) => {
  const p = await getAccessibleProject(req, req.params.id);
  const b = parse(zTask, req.body);
  const assigneeId = b.assigneeId ? oidParam(b.assigneeId) : null;
  if (assigneeId && !(await req.scope!.findOne<TenantUser>('users', { _id: assigneeId, active: true }))) throw badRequest('USER_NOT_FOUND', 'Zaměstnanec nebyl nalezen');
  const now = new Date();
  const doc: Task = { tenantId: req.tenant!._id, projectId: p._id, title: b.title, description: b.description ?? null, assigneeId, dueDate: b.dueDate ?? null, priority: b.priority ?? 'normal', status: b.status ?? 'open', doneAt: b.status === 'done' ? now : null, createdBy: req.user!._id.toHexString(), createdAt: now, updatedAt: now };
  const r = await req.scope!.insertOne<Task>('tasks', doc);
  await audit(req.actor!, 'task.created', { tenantId: req.tenant!._id, target: r.insertedId.toHexString(), ip: req.ip, detail: { projectId: p._id.toHexString(), title: b.title } });
  if (assigneeId) await notify(req.tenant!._id, [assigneeId], { kind: 'task.assigned', title: 'Nový úkol', message: `${b.title} (${p.name})`, link: `/firma/stavby/${p._id.toHexString()}` }, { exclude: req.user!._id });
  res.status(201).json(publicTask({ ...doc, _id: r.insertedId }, await userNames(req, [assigneeId])));
});

projectsRouter.patch('/tasks/:id', async (req, res) => {
  const t = await req.scope!.findOne<Task>('tasks', { _id: oidParam(req.params.id) });
  if (!t) throw notFound('Úkol nenalezen');
  await getAccessibleProject(req, t.projectId.toHexString());
  const b = parse(zTask.partial(), req.body);
  const isAssignee = t.assigneeId?.equals(req.user!._id);
  // Řešitel úkolu smí měnit jen jeho stav; ostatní změny vyžadují tasks:update.
  if (!can(req, 'tasks:update')) {
    if (!isAssignee || Object.keys(b).some((k) => k !== 'status')) throw forbidden('PERMISSION', 'Nemáte oprávnění upravit úkol');
  }
  const set: Record<string, unknown> = { ...b, updatedAt: new Date() };
  if (b.assigneeId !== undefined) {
    set.assigneeId = b.assigneeId ? oidParam(b.assigneeId) : null;
    if (set.assigneeId && !(await req.scope!.findOne<TenantUser>('users', { _id: set.assigneeId as ObjectId, active: true }))) throw badRequest('USER_NOT_FOUND', 'Zaměstnanec nebyl nalezen');
  }
  if (b.status) set.doneAt = b.status === 'done' ? (t.doneAt ?? new Date()) : null;
  await req.scope!.updateOne<Task>('tasks', { _id: t._id }, { $set: set });
  await audit(req.actor!, 'task.updated', { tenantId: req.tenant!._id, target: t._id!.toHexString(), ip: req.ip, detail: { projectId: t.projectId.toHexString(), ...b } });
  if (set.assigneeId && !(set.assigneeId as ObjectId).equals(t.assigneeId ?? req.user!._id)) {
    await notify(req.tenant!._id, [set.assigneeId as ObjectId], { kind: 'task.assigned', title: 'Nový úkol', message: b.title ?? t.title, link: `/firma/stavby/${t.projectId.toHexString()}` }, { exclude: req.user!._id });
  }
  const u = (await req.scope!.findOne<Task>('tasks', { _id: t._id }))!;
  res.json(publicTask(u, await userNames(req, [u.assigneeId])));
});

projectsRouter.delete('/tasks/:id', requirePerm('tasks:delete'), async (req, res) => {
  const t = await req.scope!.findOne<Task>('tasks', { _id: oidParam(req.params.id) });
  if (!t) throw notFound('Úkol nenalezen');
  await getAccessibleProject(req, t.projectId.toHexString());
  await req.scope!.deleteOne<Task>('tasks', { _id: t._id });
  await audit(req.actor!, 'task.deleted', { tenantId: req.tenant!._id, target: t._id!.toHexString(), ip: req.ip, detail: { projectId: t.projectId.toHexString(), title: t.title } });
  res.status(204).end();
});

// ---------------------------------------------------------------- přístup k souborům stavby

registerFileAccess('project', async (req, id, action, { file, category }) => {
  await getAccessibleProject(req, id.toHexString());
  if (!can(req, 'projects:view') && !can(req, 'documents:view')) throw forbidden('PERMISSION', 'Nemáte oprávnění');
  if (action === 'read') return;
  // Dokumenty spravuje documents:manage. Fotky ze stavby může přidat každý,
  // kdo má ke stavbě přístup; smazat je smí autor nebo správce dokumentů.
  if (can(req, 'documents:manage')) return;
  if (action === 'upload' && category === 'photo') return;
  if (action === 'delete' && file?.uploadedBy.equals(req.user!._id)) return;
  throw forbidden('PERMISSION', action === 'upload' ? 'Dokumenty stavby může nahrávat jen správce dokumentů' : 'Soubor může smazat jen autor nebo správce dokumentů');
});

/**
 * Můj plán (zaměstnanecká aplikace): moje přiřazení na stavby a moje nepřítomnosti v období.
 * Dostupné každému přihlášenému zaměstnanci – vrací jen jeho vlastní data.
 */
projectsRouter.get('/schedule/mine', async (req, res) => {
  const q = parse(z.object({ from: zDate.optional(), to: zDate.optional() }), req.query);
  const from = dayStart(q.from ?? new Date());
  const to = dayEnd(q.to ?? q.from ?? new Date());
  if (to.getTime() - from.getTime() > 62 * 86_400_000) throw badRequest('RANGE', 'Maximální rozsah je 62 dní');
  const me = req.user!._id;
  const [assignments, leaves] = await Promise.all([
    req.scope!.find<ProjectAssignment>('projectAssignments', { userId: me, from: { $lte: to }, to: { $gte: from } }).sort({ from: 1 }).toArray(),
    req.scope!.find<Leave>('leaves', { userId: me, status: { $ne: 'rejected' }, from: { $lte: to }, to: { $gte: from } }).sort({ from: 1 }).toArray(),
  ]);
  const ids = [...new Set(assignments.map((a) => a.projectId.toHexString()))].map((id) => oidParam(id));
  const projects = ids.length ? await req.scope!.find<Project>('projects', { _id: { $in: ids } }).toArray() : [];
  const pmap = new Map(projects.map((p) => [p._id!.toHexString(), p]));
  res.json({
    assignments: assignments.flatMap((a) => {
      const p = pmap.get(a.projectId.toHexString());
      if (!p || p.status === 'cancelled') return [];
      return [{
        id: a._id!.toHexString(), from: a.from, to: a.to, note: a.note ?? null,
        project: { id: p._id!.toHexString(), name: p.name, code: p.code ?? null, address: p.address, gps: p.gps ?? null, status: p.status, dueDate: p.dueDate ?? null, deadline: deadlineState(p), customer: p.customer.name },
      }];
    }),
    leaves: leaves.map((l) => ({ id: l._id!.toHexString(), type: l.type, from: l.from, to: l.to, status: l.status, note: l.note ?? null })),
  });
});
