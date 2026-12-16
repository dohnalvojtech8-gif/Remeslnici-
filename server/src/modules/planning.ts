import { Router, type Request } from 'express';
import type { ObjectId } from '../lib/docstore.js';
import { z } from 'zod';
import { audit } from '../lib/audit.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import { notify } from '../lib/notify.js';
import { can, moduleEnabled, requirePerm } from '../lib/permissions.js';
import { dayEnd, dayStart, oidParam, projectFilter, seesAllProjects } from '../lib/projectAccess.js';
import { parse, zDate } from '../lib/validate.js';
import type { Leave, Notification, Project, ProjectAssignment, TenantUser } from '../types.js';
import { moveAssignment } from './projects.js';

/** Plánování, nepřítomnosti a upozornění. Montováno pod /company. */
export const planningRouter = Router();

const DAY = 86_400_000;
/** Nepřítomnosti jsou součástí plánování i docházky – stačí jeden z modulů. */
function requireLeaves(req: Request, _res: unknown, next: () => void) {
  if (!moduleEnabled(req, 'planning') && !moduleEnabled(req, 'attendance')) throw forbidden('MODULE_DISABLED', 'Modul není pro vaši firmu povolen');
  next();
}

const LEAVE_LABEL: Record<string, string> = { vacation: 'Dovolená', sick: 'Nemoc', doctor: 'Lékař', unpaid: 'Neplacené volno', other: 'Jiná nepřítomnost' };

const zRange = z.object({ from: zDate, to: zDate });

function range(q: unknown) {
  const r = parse(zRange, q);
  const from = dayStart(r.from);
  const to = dayEnd(r.to);
  if (to < from) throw badRequest('DATES', 'Neplatné období');
  if (to.getTime() - from.getTime() > 62 * DAY) throw badRequest('DATES', 'Období plánu může mít nejvýše 62 dní');
  return { from, to };
}

/**
 * Plán práce: zaměstnanci × dny, přiřazení na stavby, nepřítomnosti,
 * vytížení a kolize. Uživatel s rozsahem „assigned“ vidí jen své stavby.
 */
planningRouter.get('/planning', requirePerm('planning:view'), async (req, res) => {
  const { from, to } = range(req.query);
  const pf = await projectFilter(req);
  const projects = await req.scope!.find<Project>('projects', { ...pf, status: { $in: ['planned', 'active'] } }).sort({ name: 1 }).toArray();
  const visibleProjects = new Set(projects.map((p) => p._id!.toHexString()));
  const [users, asgAll, leaves] = await Promise.all([
    req.scope!.find<TenantUser>('users', { active: true }).project<TenantUser>({ firstName: 1, lastName: 1, position: 1, role: 1, photoUrl: 1 }).sort({ lastName: 1, firstName: 1 }).toArray(),
    req.scope!.find<ProjectAssignment>('projectAssignments', { from: { $lte: to }, to: { $gte: from } }).toArray(),
    req.scope!.find<Leave>('leaves', { status: { $in: ['approved', 'requested'] }, from: { $lte: to }, to: { $gte: from } }).toArray(),
  ]);
  // Přiřazení na stavby mimo rozsah uživatele zobrazíme jen jako „obsazeno“ (bez detailu).
  const all = seesAllProjects(req);
  const assignments = asgAll.map((a) => {
    const visible = all || visibleProjects.has(a.projectId.toHexString());
    return { id: a._id!.toHexString(), userId: a.userId.toHexString(), projectId: visible ? a.projectId.toHexString() : null, from: a.from, to: a.to, note: visible ? (a.note ?? null) : null, busyElsewhere: !visible };
  });
  const allProjects = all ? projects : await req.scope!.find<Project>('projects', { _id: { $in: asgAll.filter((a) => visibleProjects.has(a.projectId.toHexString())).map((a) => a.projectId) } }).toArray();
  const pMap = new Map([...projects, ...allProjects].map((p) => [p._id!.toHexString(), p]));
  // Denní vytížení a kolize
  const days: { date: string; assigned: number; absent: number; free: number }[] = [];
  const collisions: { userId: string; date: string; reason: string }[] = [];
  for (let t = from.getTime(); t <= to.getTime(); t += DAY) {
    const d0 = new Date(t);
    const d1 = dayEnd(d0);
    let assigned = 0;
    let absent = 0;
    for (const u of users) {
      const uid = u._id!.toHexString();
      const a = asgAll.filter((x) => x.userId.toHexString() === uid && x.from <= d1 && x.to >= d0);
      const l = leaves.filter((x) => x.userId.toHexString() === uid && x.from <= d1 && x.to >= d0);
      if (a.length) assigned++;
      if (l.length) absent++;
      if (a.length > 1) collisions.push({ userId: uid, date: d0.toISOString().slice(0, 10), reason: 'Více staveb ve stejný den' });
      if (a.length && l.length) collisions.push({ userId: uid, date: d0.toISOString().slice(0, 10), reason: `Přiřazen během nepřítomnosti (${LEAVE_LABEL[l[0].type]})` });
    }
    days.push({ date: d0.toISOString().slice(0, 10), assigned, absent, free: users.length - assigned - absent });
  }
  res.json({
    from,
    to,
    canEdit: can(req, 'planning:update') && can(req, 'projects:assign'),
    users: users.map((u) => ({ id: u._id!.toHexString(), name: `${u.firstName} ${u.lastName}`, position: u.position ?? null, role: u.role, photoUrl: u.photoUrl ?? null })),
    projects: [...pMap.values()].map((p) => ({ id: p._id!.toHexString(), name: p.name, code: p.code ?? null, address: p.address, status: p.status, dueDate: p.dueDate ?? null })),
    assignments,
    leaves: leaves.map((l) => ({ id: l._id!.toHexString(), userId: l.userId.toHexString(), type: l.type, label: LEAVE_LABEL[l.type], from: l.from, to: l.to, status: l.status })),
    days,
    collisions,
  });
});

/** Přesun zaměstnance v plánu (jiný den, jiná stavba nebo jiný zaměstnanec). */
planningRouter.post('/planning/move', requirePerm('planning:update'), async (req, res) => {
  const b = parse(
    z.object({ assignmentId: z.string().length(24), userId: z.string().length(24).optional(), projectId: z.string().length(24).optional(), from: zDate.optional(), to: zDate.optional(), confirm: z.boolean().optional() }),
    req.body,
  );
  res.json({ ok: true, ...(await moveAssignment(req, b.assignmentId, b)) });
});

// ---------------------------------------------------------------- nepřítomnosti

const zLeave = z.object({
  userId: z.string().length(24).optional(),
  type: z.enum(['vacation', 'sick', 'doctor', 'unpaid', 'other']),
  from: zDate,
  to: zDate,
  note: z.string().trim().max(300).nullable().optional(),
});

function publicLeave(l: Leave, names: Map<string, string>) {
  return { id: l._id!.toHexString(), userId: l.userId.toHexString(), userName: names.get(l.userId.toHexString()) ?? null, type: l.type, label: LEAVE_LABEL[l.type], from: l.from, to: l.to, note: l.note ?? null, status: l.status, decidedAt: l.decidedAt ?? null, createdAt: l.createdAt };
}

async function names(req: Request, ids: ObjectId[]) {
  const users = await req.scope!.find<TenantUser>('users', { _id: { $in: ids } }).project<{ _id: ObjectId; firstName: string; lastName: string }>({ firstName: 1, lastName: 1 }).toArray();
  return new Map(users.map((u) => [u._id.toHexString(), `${u.firstName} ${u.lastName}`]));
}

planningRouter.get('/leaves', requireLeaves, async (req, res) => {
  const q = parse(z.object({ status: z.enum(['requested', 'approved', 'rejected']).optional(), from: zDate.optional(), to: zDate.optional() }), req.query);
  const f: Record<string, unknown> = {};
  // Bez oprávnění plánování vidí uživatel jen své nepřítomnosti.
  if (!can(req, 'planning:view') && !can(req, 'attendance:view')) f.userId = req.user!._id;
  if (q.status) f.status = q.status;
  if (q.from) f.to = { $gte: dayStart(q.from) };
  if (q.to) f.from = { $lte: dayEnd(q.to) };
  const list = await req.scope!.find<Leave>('leaves', f).sort({ from: -1 }).limit(500).toArray();
  const n = await names(req, list.map((l) => l.userId));
  res.json({ items: list.map((l) => publicLeave(l, n)) });
});

/** Zadání nepřítomnosti: plánovač zadává schválenou, zaměstnanec za sebe žádost. */
planningRouter.post('/leaves', requireLeaves, async (req, res) => {
  const b = parse(zLeave, req.body);
  const planner = can(req, 'planning:update') || can(req, 'attendance:approve');
  const userId = b.userId ? oidParam(b.userId) : req.user!._id;
  if (!userId.equals(req.user!._id) && !planner) throw forbidden('PERMISSION', 'Nepřítomnost jiného zaměstnance může zadat jen plánovač');
  const user = await req.scope!.findOne<TenantUser>('users', { _id: userId });
  if (!user) throw notFound('Zaměstnanec nenalezen');
  const from = dayStart(b.from);
  const to = dayEnd(b.to);
  if (to < from) throw badRequest('DATES', 'Konec nepřítomnosti nesmí být před začátkem');
  if (to.getTime() - from.getTime() > 366 * DAY) throw badRequest('DATES', 'Nepřítomnost může trvat nejvýše rok');
  const now = new Date();
  const status = planner ? 'approved' : 'requested';
  const doc: Leave = { tenantId: req.tenant!._id, userId, type: b.type, from, to, note: b.note ?? null, status, decidedBy: planner ? req.user!._id.toHexString() : null, decidedAt: planner ? now : null, createdBy: req.user!._id.toHexString(), createdAt: now };
  const r = await req.scope!.insertOne<Leave>('leaves', doc);
  // Kolize s plánem práce – upozornění pro plánovače.
  const clash = await req.scope!.find<ProjectAssignment>('projectAssignments', { userId, from: { $lte: to }, to: { $gte: from } }).toArray();
  await audit(req.actor!, status === 'approved' ? 'leave.created' : 'leave.requested', { tenantId: req.tenant!._id, target: r.insertedId.toHexString(), ip: req.ip, detail: { user: `${user.firstName} ${user.lastName}`, type: b.type, from, to, clashes: clash.length } });
  if (!planner) {
    const planners = await plannerIds(req);
    await notify(req.tenant!._id, planners, { kind: 'leave.requested', title: 'Žádost o nepřítomnost', message: `${user.firstName} ${user.lastName}: ${LEAVE_LABEL[b.type]} ${fmt(from)} – ${fmt(to)}`, link: '/firma/planovani' }, { exclude: req.user!._id });
  } else if (!userId.equals(req.user!._id)) {
    await notify(req.tenant!._id, [userId], { kind: 'leave.created', title: 'Zapsána nepřítomnost', message: `${LEAVE_LABEL[b.type]} ${fmt(from)} – ${fmt(to)}`, link: '/firma/planovani' });
  }
  res.status(201).json({ ...publicLeave({ ...doc, _id: r.insertedId }, new Map([[userId.toHexString(), `${user.firstName} ${user.lastName}`]])), clashes: clash.length });
});

const fmt = (d: Date) => d.toLocaleDateString('cs-CZ', { timeZone: 'UTC' });

async function plannerIds(req: Request): Promise<ObjectId[]> {
  const roles = await req.scope!.find<{ key: string; permissions: string[] }>('roles', { permissions: { $in: ['planning:update', 'attendance:approve'] } }).toArray();
  const keys = ['owner', ...roles.map((r) => r.key)];
  const users = await req.scope!.find<TenantUser>('users', { role: { $in: keys }, active: true }).project<{ _id: ObjectId }>({ _id: 1 }).toArray();
  return users.map((u) => u._id);
}

planningRouter.post('/leaves/:id/decision', requireLeaves, async (req, res) => {
  if (!can(req, 'planning:update') && !can(req, 'attendance:approve')) throw forbidden('PERMISSION', 'Nemáte oprávnění schvalovat nepřítomnosti');
  const { decision } = parse(z.object({ decision: z.enum(['approved', 'rejected']) }), req.body);
  const l = await req.scope!.findOne<Leave>('leaves', { _id: oidParam(req.params.id) });
  if (!l) throw notFound('Nepřítomnost nenalezena');
  if (l.status !== 'requested') throw badRequest('DECIDED', 'O žádosti už bylo rozhodnuto');
  await req.scope!.updateOne<Leave>('leaves', { _id: l._id, status: 'requested' }, { $set: { status: decision, decidedBy: req.user!._id.toHexString(), decidedAt: new Date() } });
  await audit(req.actor!, `leave.${decision}`, { tenantId: req.tenant!._id, target: l._id!.toHexString(), ip: req.ip, detail: { userId: l.userId.toHexString(), from: l.from, to: l.to } });
  await notify(req.tenant!._id, [l.userId], { kind: `leave.${decision}`, title: decision === 'approved' ? 'Nepřítomnost schválena' : 'Nepřítomnost zamítnuta', message: `${LEAVE_LABEL[l.type]} ${fmt(l.from)} – ${fmt(l.to)}`, link: '/firma/planovani' });
  res.json({ ok: true, status: decision });
});

planningRouter.delete('/leaves/:id', requireLeaves, async (req, res) => {
  const l = await req.scope!.findOne<Leave>('leaves', { _id: oidParam(req.params.id) });
  if (!l) throw notFound('Nepřítomnost nenalezena');
  const own = l.userId.equals(req.user!._id) && l.status === 'requested';
  if (!own && !can(req, 'planning:update') && !can(req, 'attendance:approve')) throw forbidden('PERMISSION', 'Nemáte oprávnění');
  await req.scope!.deleteOne<Leave>('leaves', { _id: l._id });
  await audit(req.actor!, 'leave.deleted', { tenantId: req.tenant!._id, target: l._id!.toHexString(), ip: req.ip, detail: { userId: l.userId.toHexString(), type: l.type, from: l.from, to: l.to, status: l.status } });
  res.status(204).end();
});

// ---------------------------------------------------------------- upozornění

planningRouter.get('/notifications', async (req, res) => {
  const q = parse(z.object({ unread: z.enum(['true', 'false']).optional() }), req.query);
  const f: Record<string, unknown> = { userId: req.user!._id };
  if (q.unread === 'true') f.readAt = null;
  const [items, unread] = await Promise.all([
    req.scope!.find<Notification>('notifications', f).sort({ createdAt: -1 }).limit(100).toArray(),
    req.scope!.count<Notification>('notifications', { userId: req.user!._id, readAt: null }),
  ]);
  res.json({ unread, items: items.map((n) => ({ id: n._id!.toHexString(), kind: n.kind, title: n.title, message: n.message, link: n.link ?? null, readAt: n.readAt ?? null, createdAt: n.createdAt })) });
});

planningRouter.post('/notifications/read', async (req, res) => {
  const { ids } = parse(z.object({ ids: z.array(z.string().length(24)).max(500).optional() }), req.body);
  const f: Record<string, unknown> = { userId: req.user!._id, readAt: null };
  if (ids) f._id = { $in: ids.map(oidParam) };
  const r = await req.scope!.updateMany<Notification>('notifications', f, { $set: { readAt: new Date() } });
  res.json({ ok: true, updated: r.modifiedCount });
});
