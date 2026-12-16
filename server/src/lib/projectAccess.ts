import type { Request } from 'express';
import { ObjectId, type Filter } from 'mongodb';
import { badRequest, notFound } from './errors.js';
import type { Project, ProjectAssignment } from '../types.js';

export function oidParam(id: unknown): ObjectId {
  if (typeof id !== 'string' || id.length !== 24 || !ObjectId.isValid(id)) throw badRequest('INVALID_ID', 'Neplatné ID');
  return new ObjectId(id);
}

/** Vidí uživatel všechny stavby firmy? (majitel nebo role s rozsahem „all“) */
export function seesAllProjects(req: Request) {
  return req.user!.role === 'owner' || req.role?.projectScope === 'all';
}

/**
 * ID staveb, ke kterým má uživatel přístup v rozsahu „assigned“:
 * je na ně přiřazen (kdykoli) nebo je jejich stavbyvedoucím.
 */
export async function assignedProjectIds(req: Request): Promise<ObjectId[]> {
  const uid = req.user!._id;
  const [asg, managed] = await Promise.all([
    req.scope!.find<ProjectAssignment>('projectAssignments', { userId: uid }).project<{ projectId: ObjectId }>({ projectId: 1 }).toArray(),
    req.scope!.find<Project>('projects', { managerId: uid }).project<{ _id: ObjectId }>({ _id: 1 }).toArray(),
  ]);
  const set = new Map<string, ObjectId>();
  for (const a of asg) set.set(a.projectId.toHexString(), a.projectId);
  for (const p of managed) set.set(p._id.toHexString(), p._id);
  return [...set.values()];
}

/** Filtr staveb podle rozsahu oprávnění uživatele (vynucováno serverem). */
export async function projectFilter(req: Request): Promise<Filter<Project>> {
  if (seesAllProjects(req)) return {};
  return { _id: { $in: await assignedProjectIds(req) } };
}

/** Načte stavbu, ke které má uživatel přístup; jinak 404 (neprozrazuje existenci). */
export async function getAccessibleProject(req: Request, id: unknown): Promise<Project & { _id: ObjectId }> {
  const _id = oidParam(id);
  const f = await projectFilter(req);
  if (f._id && !(f._id as { $in: ObjectId[] }).$in.some((x) => x.equals(_id))) throw notFound('Stavba nenalezena');
  const p = await req.scope!.findOne<Project>('projects', { _id });
  if (!p) throw notFound('Stavba nenalezena');
  return p as Project & { _id: ObjectId };
}

/** Stav termínu stavby – barevné zvýraznění (nikdy automaticky neuzavírá). */
export function deadlineState(p: Pick<Project, 'status' | 'dueDate'>, warnDays = 7, now = new Date()) {
  if (p.status === 'completed') return { state: 'done' as const, daysLeft: null };
  if (p.status === 'cancelled' || !p.dueDate) return { state: 'neutral' as const, daysLeft: null };
  const day = 86_400_000;
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const due = new Date(p.dueDate);
  const dueDay = Date.UTC(due.getUTCFullYear(), due.getUTCMonth(), due.getUTCDate());
  const daysLeft = Math.round((dueDay - today) / day);
  if (daysLeft < 0) return { state: 'overdue' as const, daysLeft };
  if (daysLeft <= warnDays) return { state: 'warning' as const, daysLeft };
  return { state: 'neutral' as const, daysLeft };
}

/** Normalizace data na začátek / konec dne (UTC) – plánování pracuje s celými dny. */
export function dayStart(d: Date) {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}
export function dayEnd(d: Date) {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 23, 59, 59, 999));
}
