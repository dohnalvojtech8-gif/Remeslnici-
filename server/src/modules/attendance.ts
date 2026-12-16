import { Router, type Request } from 'express';
import type { ObjectId } from '../lib/docstore.js';
import { z } from 'zod';
import { audit } from '../lib/audit.js';
import { correction, publicCorrections } from '../lib/corrections.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { notify } from '../lib/notify.js';
import { can, moduleEnabled, requireModule, requirePerm } from '../lib/permissions.js';
import { canSeeRecord, dayEnd, dayStart, getAccessibleProject, oidParam, recordScope, userName } from '../lib/projectAccess.js';
import { parse, zDate } from '../lib/validate.js';
import type { AttendanceRecord, GeoPoint, Leave, Project, TenantUser } from '../types.js';

/** Docházka (modul „attendance“). Montováno pod /company. */
export const attendanceRouter = Router();
attendanceRouter.use('/attendance', requireModule('attendance'));

const zGps = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), accuracy: z.number().min(0).max(100000).nullable().optional() }).nullable().optional();
const zClientId = z.string().regex(/^[A-Za-z0-9:_-]{8,80}$/).optional();
const MAX_SHIFT_H = 24;

export function workedMinutes(r: Pick<AttendanceRecord, 'start' | 'end' | 'breaks'>, now = new Date()) {
  const end = r.end ?? now;
  const total = Math.max(0, end.getTime() - r.start.getTime());
  const br = r.breaks.reduce((s, b) => s + Math.max(0, (b.end ?? end).getTime() - b.start.getTime()), 0);
  return Math.round(Math.max(0, total - br) / 60000);
}

function gps(req: Request, g: GeoPoint | null | undefined) {
  // GPS se ukládá jen s povoleným modulem GPS (volitelná poloha dle specifikace).
  return g && moduleEnabled(req, 'gps') ? g : null;
}

async function names(req: Request, userIds: ObjectId[], projectIds: (ObjectId | null | undefined)[]) {
  const [users, projects] = await Promise.all([
    req.scope!.find<TenantUser>('users', { _id: { $in: userIds } }).project<{ _id: ObjectId; firstName: string; lastName: string }>({ firstName: 1, lastName: 1 }).toArray(),
    req.scope!.find<Project>('projects', { _id: { $in: projectIds.filter(Boolean) as ObjectId[] } }).project<{ _id: ObjectId; name: string }>({ name: 1 }).toArray(),
  ]);
  return { users: new Map(users.map((u) => [u._id.toHexString(), userName(u)])), projects: new Map(projects.map((p) => [p._id.toHexString(), p.name])) };
}

function publicRecord(r: AttendanceRecord, n?: Awaited<ReturnType<typeof names>>) {
  return {
    id: r._id!.toHexString(),
    userId: r.userId.toHexString(),
    userName: n?.users.get(r.userId.toHexString()) ?? null,
    projectId: r.projectId?.toHexString() ?? null,
    projectName: r.projectId ? (n?.projects.get(r.projectId.toHexString()) ?? null) : null,
    start: r.start,
    end: r.end ?? null,
    breaks: r.breaks.map((x) => ({ start: x.start, end: x.end ?? null })),
    onBreak: r.breaks.some((b) => !b.end),
    workedMinutes: workedMinutes(r),
    gpsStart: r.gpsStart ?? null,
    gpsEnd: r.gpsEnd ?? null,
    note: r.note ?? null,
    status: r.status,
    source: r.source,
    decidedAt: r.decidedAt ?? null,
    decisionNote: r.decisionNote ?? null,
    corrections: publicCorrections(r.corrections),
    createdAt: r.createdAt,
  };
}

async function projectForRecord(req: Request, projectId?: string | null) {
  if (!projectId) return null;
  const p = await getAccessibleProject(req, projectId);
  if (p.status === 'completed' || p.status === 'cancelled') throw badRequest('CLOSED', 'Na uzavřenou stavbu nelze zapisovat');
  return p._id;
}

async function openRecord(req: Request) {
  return req.scope!.findOne<AttendanceRecord>('attendance', { userId: req.user!._id, status: 'open' });
}

// ---------------------------------------------------------------- píchačky

attendanceRouter.get('/attendance/current', async (req, res) => {
  const r = await openRecord(req);
  res.json({ record: r ? publicRecord(r, await names(req, [r.userId], [r.projectId])) : null });
});

/** Příchod. clientId zajišťuje, že opakované odeslání z offline fronty nevytvoří duplicitu. */
attendanceRouter.post('/attendance/clock-in', requirePerm('attendance:create'), async (req, res) => {
  const b = parse(z.object({ projectId: z.string().length(24).nullable().optional(), gps: zGps, note: z.string().trim().max(300).optional(), at: zDate.optional(), clientId: zClientId }), req.body);
  if (b.clientId) {
    const dup = await req.scope!.findOne<AttendanceRecord>('attendance', { clientId: b.clientId });
    if (dup) return res.json({ record: publicRecord(dup), duplicate: true });
  }
  if (await openRecord(req)) throw conflict('ALREADY_IN', 'Příchod už je zaznamenán – nejprve zaznamenejte odchod');
  const now = new Date();
  // Čas z offline zařízení přijmeme jen v rozumném okně (max. 12 h zpět, ne do budoucna).
  const start = b.at && b.at <= new Date(now.getTime() + 2 * 60_000) && b.at >= new Date(now.getTime() - 12 * 3600_000) ? b.at : now;
  const doc: AttendanceRecord = {
    tenantId: req.tenant!._id,
    userId: req.user!._id,
    projectId: await projectForRecord(req, b.projectId),
    start,
    end: null,
    breaks: [],
    gpsStart: gps(req, b.gps),
    gpsEnd: null,
    note: b.note ?? null,
    status: 'open',
    source: 'app',
    corrections: [],
    clientId: b.clientId ?? null,
    createdBy: req.user!._id.toHexString(),
    createdAt: now,
    updatedAt: now,
  };
  const r = await req.scope!.insertOne<AttendanceRecord>('attendance', doc);
  res.status(201).json({ record: publicRecord({ ...doc, _id: r.insertedId }) });
});

attendanceRouter.post('/attendance/break', requirePerm('attendance:create'), async (req, res) => {
  const b = parse(z.object({ action: z.enum(['start', 'end']), at: zDate.optional(), clientId: zClientId }), req.body);
  if (b.clientId) {
    // Opakované odeslání z offline fronty: přestávka s tímto clientId už je zapsaná.
    const dup = await req.scope!.findOne<AttendanceRecord>('attendance', { userId: req.user!._id, $or: [{ 'breaks.clientId': b.clientId }, { 'breaks.endClientId': b.clientId }] });
    if (dup) return res.json({ record: publicRecord(dup), duplicate: true });
  }
  const r = await openRecord(req);
  if (!r) throw badRequest('NOT_IN', 'Nejste přihlášeni do práce');
  const open = r.breaks.findIndex((x) => !x.end);
  const now = new Date();
  const last = r.breaks.reduce((m, x) => Math.max(m, x.start.getTime(), x.end?.getTime() ?? 0), r.start.getTime());
  const at = b.at && b.at <= new Date(now.getTime() + 2 * 60_000) && b.at.getTime() >= last ? b.at : now;
  if (b.action === 'start') {
    if (open >= 0) throw conflict('ON_BREAK', 'Přestávka už probíhá');
    r.breaks.push({ start: at, end: null, clientId: b.clientId ?? null });
  } else {
    if (open < 0) throw badRequest('NO_BREAK', 'Žádná přestávka neprobíhá');
    r.breaks[open].end = at;
    r.breaks[open].endClientId = b.clientId ?? null;
  }
  await req.scope!.updateOne<AttendanceRecord>('attendance', { _id: r._id }, { $set: { breaks: r.breaks, updatedAt: now } });
  res.json({ record: publicRecord(r) });
});

attendanceRouter.post('/attendance/clock-out', requirePerm('attendance:create'), async (req, res) => {
  const b = parse(z.object({ gps: zGps, note: z.string().trim().max(500).optional(), at: zDate.optional(), clientId: zClientId }), req.body);
  if (b.clientId) {
    const dup = await req.scope!.findOne<AttendanceRecord>('attendance', { userId: req.user!._id, clientIdEnd: b.clientId });
    if (dup) return res.json({ record: publicRecord(dup), duplicate: true });
  }
  const r = await openRecord(req);
  if (!r) throw badRequest('NOT_IN', 'Nejste přihlášeni do práce');
  const now = new Date();
  const end = b.at && b.at <= new Date(now.getTime() + 2 * 60_000) && b.at > r.start ? b.at : now;
  const breaks = r.breaks.map((x) => (x.end ? x : { ...x, end }));
  await req.scope!.updateOne<AttendanceRecord>('attendance', { _id: r._id, status: 'open' }, { $set: { end, breaks, gpsEnd: gps(req, b.gps), note: b.note ?? r.note ?? null, status: 'submitted', clientIdEnd: b.clientId ?? null, updatedAt: now } });
  res.json({ record: publicRecord({ ...r, end, breaks, status: 'submitted' }) });
});

// ---------------------------------------------------------------- přehled a ruční záznamy

attendanceRouter.get('/attendance', async (req, res) => {
  const q = parse(z.object({ from: zDate, to: zDate, userId: z.string().length(24).optional(), projectId: z.string().length(24).optional(), status: z.enum(['open', 'submitted', 'approved', 'rejected']).optional() }), req.query);
  const f: Record<string, unknown> = { ...(await recordScope(req, 'attendance:view')), start: { $gte: dayStart(q.from), $lte: dayEnd(q.to) } };
  if (q.userId) f.userId = oidParam(q.userId);
  if (q.projectId) f.projectId = oidParam(q.projectId);
  if (q.status) f.status = q.status;
  const list = await req.scope!.find<AttendanceRecord>('attendance', f).sort({ start: -1 }).limit(2000).toArray();
  const n = await names(req, list.map((r) => r.userId), list.map((r) => r.projectId));
  res.json({ items: list.map((r) => publicRecord(r, n)), canApprove: can(req, 'attendance:approve'), canEditOthers: can(req, 'attendance:update') });
});

const zManual = z.object({
  userId: z.string().length(24).optional(),
  projectId: z.string().length(24).nullable().optional(),
  start: zDate,
  end: zDate,
  breakMinutes: z.number().int().min(0).max(600).optional(),
  note: z.string().trim().max(500).nullable().optional(),
  reason: z.string().trim().min(3).max(300),
});

function validateTimes(start: Date, end: Date) {
  if (end <= start) throw badRequest('TIMES', 'Odchod musí být po příchodu');
  if (end.getTime() - start.getTime() > MAX_SHIFT_H * 3600_000) throw badRequest('TIMES', `Směna může trvat nejvýše ${MAX_SHIFT_H} hodin`);
  if (start > new Date(Date.now() + 5 * 60_000)) throw badRequest('TIMES', 'Docházku nelze zapsat do budoucna');
}

async function overlaps(req: Request, userId: ObjectId, start: Date, end: Date, exclude?: ObjectId) {
  const f: Record<string, unknown> = { userId, start: { $lt: end }, $or: [{ end: { $gt: start } }, { end: null }], status: { $ne: 'rejected' } };
  if (exclude) f._id = { $ne: exclude };
  return req.scope!.count<AttendanceRecord>('attendance', f);
}

/** Ruční zápis (zapomenutý příchod apod.) – vždy s důvodem, jde ke schválení. */
attendanceRouter.post('/attendance', requirePerm('attendance:create'), async (req, res) => {
  const b = parse(zManual, req.body);
  const userId = b.userId ? oidParam(b.userId) : req.user!._id;
  if (!userId.equals(req.user!._id) && !can(req, 'attendance:update')) throw forbidden('PERMISSION', 'Docházku jiného zaměstnance může zapsat jen oprávněná osoba');
  if (!(await req.scope!.findOne<TenantUser>('users', { _id: userId }))) throw notFound('Zaměstnanec nenalezen');
  validateTimes(b.start, b.end);
  if (await overlaps(req, userId, b.start, b.end)) throw conflict('OVERLAP', 'Záznam se překrývá s jinou docházkou');
  const now = new Date();
  const breaks = b.breakMinutes ? [{ start: b.start, end: new Date(b.start.getTime() + b.breakMinutes * 60_000) }] : [];
  const doc: AttendanceRecord = {
    tenantId: req.tenant!._id, userId, projectId: await projectForRecord(req, b.projectId), start: b.start, end: b.end, breaks, gpsStart: null, gpsEnd: null,
    note: b.note ?? null, status: 'submitted', source: 'manual', corrections: [{ at: now, by: req.user!._id.toHexString(), byName: userName(req.user!), reason: b.reason, before: {}, after: { start: b.start, end: b.end } }],
    createdBy: req.user!._id.toHexString(), createdAt: now, updatedAt: now,
  };
  const r = await req.scope!.insertOne<AttendanceRecord>('attendance', doc);
  await audit(req.actor!, 'attendance.manual', { tenantId: req.tenant!._id, target: r.insertedId.toHexString(), ip: req.ip, detail: { userId: userId.toHexString(), start: b.start, end: b.end, reason: b.reason } });
  res.status(201).json({ record: publicRecord({ ...doc, _id: r.insertedId }) });
});

/** Oprava záznamu s historií. Vlastní neschválený záznam může opravit zaměstnanec, jinak attendance:update. */
attendanceRouter.patch('/attendance/:id', async (req, res) => {
  const r = await req.scope!.findOne<AttendanceRecord>('attendance', { _id: oidParam(req.params.id) });
  if (!r || !(await canSeeRecord(req, 'attendance:view', r))) throw notFound('Záznam nenalezen');
  const b = parse(zManual.omit({ userId: true }).partial().extend({ reason: z.string().trim().min(3).max(300) }), req.body);
  const own = r.userId.equals(req.user!._id);
  const manager = can(req, 'attendance:update');
  if (!manager && !(own && ['submitted', 'rejected'].includes(r.status))) throw forbidden('PERMISSION', 'Tento záznam nemůžete opravit');
  if (r.status === 'open') throw badRequest('OPEN', 'Probíhající směnu nejprve ukončete');
  const start = b.start ?? r.start;
  const end = b.end ?? r.end!;
  validateTimes(start, end);
  if (await overlaps(req, r.userId, start, end, r._id)) throw conflict('OVERLAP', 'Záznam se překrývá s jinou docházkou');
  const after: Record<string, unknown> = { start, end };
  if (b.projectId !== undefined) after.projectId = await projectForRecord(req, b.projectId);
  if (b.note !== undefined) after.note = b.note;
  if (b.breakMinutes !== undefined) after.breaks = b.breakMinutes ? [{ start, end: new Date(start.getTime() + b.breakMinutes * 60_000) }] : [];
  const c = correction(req, r as unknown as Record<string, unknown>, after, b.reason);
  if (!c) return res.json({ record: publicRecord(r) });
  // Oprava schváleného záznamu zaměstnancem nejde; oprava správcem ponechá stav, oprava zaměstnancem jde znovu ke schválení.
  const status = manager && !own ? r.status : 'submitted';
  await req.scope!.updateOne<AttendanceRecord>('attendance', { _id: r._id }, { $set: { ...after, status, updatedAt: new Date() }, $push: { corrections: c } });
  await audit(req.actor!, 'attendance.corrected', { tenantId: req.tenant!._id, target: r._id!.toHexString(), ip: req.ip, detail: { reason: b.reason, before: c.before, after: c.after } });
  if (!own) await notify(req.tenant!._id, [r.userId], { kind: 'attendance.corrected', title: 'Oprava docházky', message: `Váš záznam z ${r.start.toLocaleDateString('cs-CZ')} byl opraven: ${b.reason}`, link: '/firma/dochazka' });
  const u = (await req.scope!.findOne<AttendanceRecord>('attendance', { _id: r._id }))!;
  res.json({ record: publicRecord(u) });
});

/** Schválení / zamítnutí (určené osoby s attendance:approve; vlastní záznam schvaluje jen majitel). */
attendanceRouter.post('/attendance/decision', requirePerm('attendance:approve'), async (req, res) => {
  const b = parse(z.object({ ids: z.array(z.string().length(24)).min(1).max(500), decision: z.enum(['approved', 'rejected']), note: z.string().trim().max(300).optional() }), req.body);
  if (b.decision === 'rejected' && !b.note) throw badRequest('NOTE_REQUIRED', 'Uveďte důvod zamítnutí');
  const recs = await req.scope!.find<AttendanceRecord>('attendance', { _id: { $in: b.ids.map(oidParam) }, status: { $in: ['submitted', 'rejected', 'approved'] } }).toArray();
  let done = 0;
  const skipped: string[] = [];
  for (const r of recs) {
    if (r.userId.equals(req.user!._id) && req.user!.role !== 'owner') { skipped.push(r._id!.toHexString()); continue; }
    if (!(await canSeeRecord(req, 'attendance:view', r))) { skipped.push(r._id!.toHexString()); continue; }
    if (r.status === b.decision) continue;
    await req.scope!.updateOne<AttendanceRecord>('attendance', { _id: r._id }, { $set: { status: b.decision, decidedBy: req.user!._id.toHexString(), decidedAt: new Date(), decisionNote: b.note ?? null, updatedAt: new Date() } });
    done++;
    if (b.decision === 'rejected') await notify(req.tenant!._id, [r.userId], { kind: 'attendance.rejected', title: 'Docházka zamítnuta', message: `${r.start.toLocaleDateString('cs-CZ')}: ${b.note}`, link: '/firma/dochazka' });
  }
  await audit(req.actor!, `attendance.${b.decision}`, { tenantId: req.tenant!._id, ip: req.ip, detail: { count: done, note: b.note } });
  res.json({ ok: true, updated: done, skipped });
});

attendanceRouter.delete('/attendance/:id', requirePerm('attendance:update'), async (req, res) => {
  const r = await req.scope!.findOne<AttendanceRecord>('attendance', { _id: oidParam(req.params.id) });
  if (!r || !(await canSeeRecord(req, 'attendance:view', r))) throw notFound('Záznam nenalezen');
  if (r.status === 'approved') throw badRequest('APPROVED', 'Schválený záznam nelze smazat, lze jej jen opravit');
  await req.scope!.deleteOne<AttendanceRecord>('attendance', { _id: r._id });
  await audit(req.actor!, 'attendance.deleted', { tenantId: req.tenant!._id, target: r._id!.toHexString(), ip: req.ip, detail: { userId: r.userId.toHexString(), start: r.start, end: r.end } });
  res.status(204).end();
});

// ---------------------------------------------------------------- souhrn a export

/** Souhrn: odpracováno, přesčasy (nad denní fond), nepřítomnosti, neschválené záznamy. */
export async function attendanceSummary(req: Request, from: Date, to: Date) {
  const scope = await recordScope(req, 'attendance:view');
  const [recs, leaves] = await Promise.all([
    req.scope!.find<AttendanceRecord>('attendance', { ...scope, start: { $gte: from, $lte: to }, status: { $ne: 'rejected' } }).toArray(),
    req.scope!.find<Leave>('leaves', { ...('userId' in scope ? { userId: scope.userId as ObjectId } : {}), status: 'approved', from: { $lte: to }, to: { $gte: from } }).toArray(),
  ]);
  const dailyMin = (req.tenant!.companyConfig?.workdayHours ?? 8) * 60;
  const byUser = new Map<string, { minutes: number; days: Map<string, number>; pending: number; open: boolean }>();
  for (const r of recs) {
    const k = r.userId.toHexString();
    const u = byUser.get(k) ?? { minutes: 0, days: new Map(), pending: 0, open: false };
    const m = workedMinutes(r);
    u.minutes += m;
    const d = r.start.toISOString().slice(0, 10);
    u.days.set(d, (u.days.get(d) ?? 0) + m);
    if (r.status === 'submitted') u.pending++;
    if (r.status === 'open') u.open = true;
    byUser.set(k, u);
  }
  const ids = [...new Set([...byUser.keys(), ...leaves.map((l) => l.userId.toHexString())])];
  const users = await req.scope!.find<TenantUser>('users', { _id: { $in: ids.map(oidParam) } }).toArray();
  return users.map((u) => {
    const s = byUser.get(u._id!.toHexString()) ?? { minutes: 0, days: new Map<string, number>(), pending: 0, open: false };
    const overtime = [...s.days.values()].reduce((a, m) => a + Math.max(0, m - dailyMin), 0);
    const absenceDays = leaves.filter((l) => l.userId.equals(u._id!)).reduce((a, l) => {
      const f = Math.max(l.from.getTime(), from.getTime());
      const t = Math.min(l.to.getTime(), to.getTime());
      return a + Math.max(0, Math.round((t - f) / 86_400_000));
    }, 0);
    return { userId: u._id!.toHexString(), name: userName(u), daysWorked: s.days.size, minutes: s.minutes, overtimeMinutes: overtime, pending: s.pending, onShift: s.open, absenceDays };
  });
}

attendanceRouter.get('/attendance/summary', async (req, res) => {
  const q = parse(z.object({ from: zDate, to: zDate }), req.query);
  res.json({ items: await attendanceSummary(req, dayStart(q.from), dayEnd(q.to)), workdayHours: req.tenant!.companyConfig?.workdayHours ?? 8 });
});

export function csv(rows: (string | number | null | undefined)[][]) {
  const esc = (v: string | number | null | undefined) => {
    const s = v == null ? '' : String(v);
    // Ochrana proti CSV/formula injection v Excelu.
    const safe = typeof v === 'string' && /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return /[";\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return '﻿' + rows.map((r) => r.map(esc).join(';')).join('\r\n');
}

attendanceRouter.get('/attendance/export', requirePerm('attendance:export'), async (req, res) => {
  const q = parse(z.object({ from: zDate, to: zDate }), req.query);
  const recs = await req.scope!.find<AttendanceRecord>('attendance', { ...(await recordScope(req, 'attendance:view')), start: { $gte: dayStart(q.from), $lte: dayEnd(q.to) } }).sort({ start: 1 }).toArray();
  const n = await names(req, recs.map((r) => r.userId), recs.map((r) => r.projectId));
  const STATUS: Record<string, string> = { open: 'Probíhá', submitted: 'Ke schválení', approved: 'Schváleno', rejected: 'Zamítnuto' };
  const fmt = (d?: Date | null) => (d ? d.toLocaleString('cs-CZ', { timeZone: 'Europe/Prague' }) : '');
  const rows = [['Zaměstnanec', 'Stavba', 'Příchod', 'Odchod', 'Přestávky (min)', 'Odpracováno (h)', 'Stav', 'Zdroj', 'Poznámka', 'Opravy']];
  for (const r of recs) {
    const br = r.breaks.reduce((s, b) => s + ((b.end ?? r.end ?? new Date()).getTime() - b.start.getTime()) / 60000, 0);
    rows.push([n.users.get(r.userId.toHexString()) ?? '', r.projectId ? (n.projects.get(r.projectId.toHexString()) ?? '') : '', fmt(r.start), fmt(r.end), String(Math.round(br)), (workedMinutes(r) / 60).toFixed(2).replace('.', ','), STATUS[r.status], r.source === 'app' ? 'Aplikace' : 'Ruční zápis', r.note ?? '', String(r.corrections.length)]);
  }
  await audit(req.actor!, 'attendance.exported', { tenantId: req.tenant!._id, ip: req.ip, detail: { from: q.from, to: q.to, rows: recs.length } });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="dochazka-${q.from.toISOString().slice(0, 10)}.csv"`);
  res.send(csv(rows));
});
