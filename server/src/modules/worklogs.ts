import express, { Router, type Request } from 'express';
import type { ObjectId } from '../lib/docstore.js';
import { z } from 'zod';
import { config } from '../config.js';
import { audit } from '../lib/audit.js';
import { correction, publicCorrections } from '../lib/corrections.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import { can, moduleEnabled, requireModule, requirePerm } from '../lib/permissions.js';
import { canSeeRecord, dayEnd, dayStart, getAccessibleProject, oidParam, recordScope, userName } from '../lib/projectAccess.js';
import { parse, zDate } from '../lib/validate.js';
import { aiAvailable, extract } from '../lib/voiceAi.js';
import type { Material, Project, StoredFile, TenantUser, VoiceEntry, WorkLog } from '../types.js';
import { registerFileAccess, saveFile } from './files.js';
import { createMovement } from './materials.js';

/** Pracovní zápisy ze stavby a hlasový asistent (modul „voice“). Montováno pod /company. */
export const worklogsRouter = Router();

const zClientId = z.string().regex(/^[A-Za-z0-9:_-]{8,80}$/);

async function ctx(req: Request, list: { userId: ObjectId; projectId?: ObjectId | null }[]) {
  const [users, projects] = await Promise.all([
    req.scope!.find<TenantUser>('users', { _id: { $in: list.map((x) => x.userId) } }).project<{ _id: ObjectId; firstName: string; lastName: string }>({ firstName: 1, lastName: 1 }).toArray(),
    req.scope!.find<Project>('projects', { _id: { $in: list.map((x) => x.projectId).filter(Boolean) as ObjectId[] } }).project<{ _id: ObjectId; name: string }>({ name: 1 }).toArray(),
  ]);
  return { users: new Map(users.map((u) => [u._id.toHexString(), userName(u)])), projects: new Map(projects.map((p) => [p._id.toHexString(), p.name])) };
}

function publicLog(w: WorkLog, c: Awaited<ReturnType<typeof ctx>>, photos = 0) {
  return {
    id: w._id!.toHexString(),
    userId: w.userId.toHexString(),
    userName: c.users.get(w.userId.toHexString()) ?? null,
    projectId: w.projectId.toHexString(),
    projectName: c.projects.get(w.projectId.toHexString()) ?? null,
    date: w.date,
    hours: w.hours ?? null,
    text: w.text,
    issues: w.issues ?? null,
    source: w.source,
    status: w.status,
    approvedAt: w.approvedAt ?? null,
    photos,
    corrections: publicCorrections(w.corrections),
    createdAt: w.createdAt,
  };
}

const zLog = z.object({
  projectId: z.string().length(24),
  date: zDate,
  hours: z.number().min(0).max(24).nullable().optional(),
  text: z.string().trim().min(2).max(5000),
  issues: z.string().trim().max(2000).nullable().optional(),
  clientId: zClientId.optional(),
});

export async function createWorkLog(req: Request, b: z.infer<typeof zLog>, source: WorkLog['source'] = 'manual', voiceEntryId: ObjectId | null = null) {
  if (b.clientId) {
    const dup = await req.scope!.findOne<WorkLog>('workLogs', { clientId: b.clientId, userId: req.user!._id });
    if (dup) return { log: dup, duplicate: true };
  }
  const p = await getAccessibleProject(req, b.projectId);
  if (p.status === 'cancelled') throw badRequest('CLOSED', 'Stavba je zrušená');
  if (b.date > new Date(Date.now() + 86_400_000)) throw badRequest('DATE', 'Zápis nelze vytvořit do budoucna');
  const now = new Date();
  const doc: WorkLog = { tenantId: req.tenant!._id, userId: req.user!._id, projectId: p._id, date: dayStart(b.date), hours: b.hours ?? null, text: b.text, issues: b.issues ?? null, source, voiceEntryId, status: 'submitted', corrections: [], clientId: b.clientId ?? null, createdAt: now, updatedAt: now };
  const r = await req.scope!.insertOne<WorkLog>('workLogs', doc);
  await audit(req.actor!, 'worklog.created', { tenantId: req.tenant!._id, target: r.insertedId.toHexString(), ip: req.ip, detail: { projectId: p._id.toHexString(), source } });
  return { log: { ...doc, _id: r.insertedId }, duplicate: false };
}

worklogsRouter.get('/worklogs', async (req, res) => {
  const q = parse(z.object({ projectId: z.string().length(24).optional(), userId: z.string().length(24).optional(), from: zDate.optional(), to: zDate.optional(), status: z.enum(['submitted', 'approved']).optional() }), req.query);
  const f: Record<string, unknown> = {};
  if (q.projectId) {
    // Na přístupné stavbě vidí zápisy každý s worklogs:view, jinak jen své.
    f.projectId = (await getAccessibleProject(req, q.projectId))._id;
    if (!can(req, 'worklogs:view')) f.userId = req.user!._id;
  } else Object.assign(f, await recordScope(req, 'worklogs:view'));
  if (q.userId) f.userId = oidParam(q.userId);
  if (q.status) f.status = q.status;
  if (q.from || q.to) f.date = { ...(q.from ? { $gte: dayStart(q.from) } : {}), ...(q.to ? { $lte: dayEnd(q.to) } : {}) };
  const list = await req.scope!.find<WorkLog>('workLogs', f).sort({ date: -1, createdAt: -1 }).limit(1000).toArray();
  const [c, photos] = await Promise.all([
    ctx(req, list),
    req.scope!.aggregate<{ _id: ObjectId; n: number }>('files', [{ $match: { 'link.kind': 'worklog', 'link.id': { $in: list.map((w) => w._id!) }, deletedAt: null } }, { $group: { _id: '$link.id', n: { $sum: 1 } } }]).toArray(),
  ]);
  const pm = new Map(photos.map((p) => [p._id.toHexString(), p.n]));
  res.json({ items: list.map((w) => publicLog(w, c, pm.get(w._id!.toHexString()) ?? 0)), canApprove: can(req, 'worklogs:approve') });
});

worklogsRouter.post('/worklogs', requirePerm('worklogs:create'), async (req, res) => {
  const r = await createWorkLog(req, parse(zLog, req.body));
  res.status(r.duplicate ? 200 : 201).json({ ...publicLog(r.log, await ctx(req, [r.log])), duplicate: r.duplicate });
});

worklogsRouter.patch('/worklogs/:id', async (req, res) => {
  const w = await req.scope!.findOne<WorkLog>('workLogs', { _id: oidParam(req.params.id) });
  if (!w || !(await canSeeRecord(req, 'worklogs:view', w))) throw notFound('Zápis nenalezen');
  const own = w.userId.equals(req.user!._id);
  if (!(own && w.status === 'submitted') && !can(req, 'worklogs:update')) throw forbidden('PERMISSION', 'Zápis může upravit autor před schválením nebo oprávněná osoba');
  const b = parse(zLog.pick({ hours: true, text: true, issues: true, date: true }).partial().extend({ reason: z.string().trim().min(3).max(300) }), req.body);
  const { reason, ...after } = b;
  const c = correction(req, w as unknown as Record<string, unknown>, after, reason);
  if (c) await req.scope!.updateOne<WorkLog>('workLogs', { _id: w._id }, { $set: { ...after, updatedAt: new Date() }, $push: { corrections: c } });
  const u = (await req.scope!.findOne<WorkLog>('workLogs', { _id: w._id }))!;
  res.json(publicLog(u, await ctx(req, [u])));
});

worklogsRouter.post('/worklogs/:id/approve', requirePerm('worklogs:approve'), async (req, res) => {
  const w = await req.scope!.findOne<WorkLog>('workLogs', { _id: oidParam(req.params.id) });
  if (!w || !(await canSeeRecord(req, 'worklogs:view', w))) throw notFound('Zápis nenalezen');
  if (w.userId.equals(req.user!._id) && req.user!.role !== 'owner') throw forbidden('OWN', 'Vlastní zápis nemůžete schválit');
  await req.scope!.updateOne<WorkLog>('workLogs', { _id: w._id }, { $set: { status: 'approved', approvedBy: req.user!._id.toHexString(), approvedAt: new Date(), updatedAt: new Date() } });
  await audit(req.actor!, 'worklog.approved', { tenantId: req.tenant!._id, target: w._id!.toHexString(), ip: req.ip, detail: { projectId: w.projectId.toHexString() } });
  res.json({ ok: true });
});

registerFileAccess('worklog', async (req, id, action, { file }) => {
  const w = await req.scope!.findOne<WorkLog>('workLogs', { _id: id });
  if (!w || !(await canSeeRecord(req, 'worklogs:view', w))) throw notFound('Zápis nenalezen');
  if (action === 'read') return;
  if (!w.userId.equals(req.user!._id) && !can(req, 'worklogs:update')) throw forbidden('PERMISSION', 'Fotky k zápisu přidává autor');
  if (action === 'delete' && file && !file.uploadedBy.equals(req.user!._id) && !can(req, 'worklogs:update')) throw forbidden('PERMISSION', 'Fotku může smazat jen autor');
});

// ---------------------------------------------------------------- hlasový asistent

worklogsRouter.use('/voice', requireModule('voice'));

function publicVoice(v: VoiceEntry) {
  return {
    id: v._id!.toHexString(),
    projectId: v.projectId?.toHexString() ?? null,
    hasAudio: !!v.fileId,
    audioUrl: v.fileId ? `/api/v1/company/files/${v.fileId.toHexString()}` : null,
    transcript: v.transcript ?? null,
    extracted: v.extracted ?? null,
    processor: v.processor ?? null,
    processorError: v.processorError ?? null,
    status: v.status,
    workLogId: v.workLogId?.toHexString() ?? null,
    createdAt: v.createdAt,
  };
}

async function myVoice(req: Request) {
  const v = await req.scope!.findOne<VoiceEntry>('voiceEntries', { _id: oidParam(req.params.id), userId: req.user!._id });
  if (!v) throw notFound('Hlasový zápis nenalezen');
  return v;
}

worklogsRouter.get('/voice', async (req, res) => {
  const list = await req.scope!.find<VoiceEntry>('voiceEntries', { userId: req.user!._id }).sort({ createdAt: -1 }).limit(50).toArray();
  res.json({ items: list.map(publicVoice), ai: aiAvailable() });
});

/** 1) Založení zápisu: přepis (z rozpoznávání řeči v zařízení nebo ručně napsaný) + volitelně nahrávka. */
worklogsRouter.post('/voice', requirePerm('worklogs:create'), async (req, res) => {
  const b = parse(z.object({ projectId: z.string().length(24).nullable().optional(), transcript: z.string().trim().max(10000).nullable().optional(), clientId: zClientId.optional() }), req.body);
  if (b.clientId) {
    const dup = await req.scope!.findOne<VoiceEntry>('voiceEntries', { clientId: b.clientId, userId: req.user!._id });
    if (dup) return res.json({ ...publicVoice(dup), duplicate: true });
  }
  const projectId = b.projectId ? (await getAccessibleProject(req, b.projectId))._id : null;
  const now = new Date();
  const doc: VoiceEntry = { tenantId: req.tenant!._id, userId: req.user!._id, projectId, fileId: null, transcript: b.transcript ?? null, extracted: null, processor: null, status: 'recorded', clientId: b.clientId ?? null, createdAt: now, updatedAt: now };
  const r = await req.scope!.insertOne<VoiceEntry>('voiceEntries', doc);
  res.status(201).json(publicVoice({ ...doc, _id: r.insertedId }));
});

/** 2) Nahrávka k zápisu (audio – uchová se jako podklad). */
worklogsRouter.post('/voice/:id/audio', express.raw({ type: () => true, limit: `${config.storage.maxFileMb}mb` }), async (req, res) => {
  const v = await myVoice(req);
  if (v.status === 'confirmed') throw badRequest('CONFIRMED', 'Zápis je už potvrzen');
  if (!Buffer.isBuffer(req.body) || !(req.get('content-type') ?? '').startsWith('audio/')) throw badRequest('FILE_TYPE', 'Očekávána zvuková nahrávka');
  const f = await saveFile(req, req.body, req.get('content-type')!, `hlasovy-zapis-${v._id!.toHexString()}`, { kind: 'voice', id: v._id! }, 'audio');
  await req.scope!.updateOne<VoiceEntry>('voiceEntries', { _id: v._id }, { $set: { fileId: f._id, updatedAt: new Date() } });
  res.json(publicVoice({ ...v, fileId: f._id }));
});

/** 3) Rozbor přepisu (AI nebo pravidla) → návrh k potvrzení. */
worklogsRouter.post('/voice/:id/process', async (req, res) => {
  const v = await myVoice(req);
  if (v.status === 'confirmed') throw badRequest('CONFIRMED', 'Zápis je už potvrzen');
  const { transcript } = parse(z.object({ transcript: z.string().trim().min(3).max(10000).optional() }), req.body);
  const text = transcript ?? v.transcript;
  if (!text) throw badRequest('NO_TRANSCRIPT', 'Chybí text zápisu – nadiktujte ho nebo napište');
  const materials = moduleEnabled(req, 'materials') ? await req.scope!.find<Material>('materials', { active: true }).project<Material>({ name: 1, unit: 1 }).toArray() : [];
  const r = await extract(text, materials);
  if (!moduleEnabled(req, 'materials')) r.extracted.materials = [];
  await req.scope!.updateOne<VoiceEntry>('voiceEntries', { _id: v._id }, { $set: { transcript: text, extracted: r.extracted, processor: r.processor, processorError: r.error, status: 'processed', updatedAt: new Date() } });
  // Návrh obohatíme o ID materiálu z katalogu, aby šel při potvrzení přímo zapsat.
  const items = r.extracted.materials.map((m) => {
    const hit = materials.find((k) => k.name.toLowerCase() === m.name.toLowerCase() && k.unit === m.unit);
    return { ...m, materialId: hit?._id?.toHexString() ?? null };
  });
  res.json({ ...publicVoice({ ...v, transcript: text, extracted: r.extracted, processor: r.processor, processorError: r.error, status: 'processed' }), materials: items });
});

/** 4) Potvrzení zaměstnancem: vznikne pracovní zápis a pohyby materiálu (jednorázově, idempotentně). */
worklogsRouter.post('/voice/:id/confirm', requirePerm('worklogs:create'), async (req, res) => {
  const v = await myVoice(req);
  const b = parse(
    z.object({
      projectId: z.string().length(24),
      date: zDate.optional(),
      text: z.string().trim().min(2).max(5000),
      hours: z.number().min(0).max(24).nullable().optional(),
      issues: z.string().trim().max(2000).nullable().optional(),
      materials: z.array(z.object({ materialId: z.string().length(24), qty: z.number().positive().max(1_000_000) })).max(50).optional(),
    }),
    req.body,
  );
  if (v.status === 'confirmed' && v.workLogId) {
    const w = (await req.scope!.findOne<WorkLog>('workLogs', { _id: v.workLogId }))!;
    return res.json({ worklog: publicLog(w, await ctx(req, [w])), movements: 0, duplicate: true });
  }
  if (b.materials?.length && !can(req, 'materials:create')) throw forbidden('PERMISSION', 'Nemáte oprávnění zapisovat materiál');
  const { log } = await createWorkLog(req, { projectId: b.projectId, date: b.date ?? new Date(), text: b.text, hours: b.hours ?? null, issues: b.issues ?? null, clientId: `voice:${v._id!.toHexString()}` }, 'voice', v._id!);
  let movements = 0;
  for (const [i, m] of (b.materials ?? []).entries()) {
    const r = await createMovement(req, { materialId: m.materialId, projectId: b.projectId, type: 'consumption', qty: m.qty, note: 'Z hlasového zápisu', clientId: `voice:${v._id!.toHexString()}:${i}` }, 'voice');
    if (!r.duplicate) movements++;
  }
  await req.scope!.updateOne<VoiceEntry>('voiceEntries', { _id: v._id }, { $set: { status: 'confirmed', workLogId: log._id, projectId: log.projectId, updatedAt: new Date() } });
  // Nahrávku přesuneme k pracovnímu zápisu, ať je dohledatelná u stavby.
  if (v.fileId) await req.scope!.updateOne<StoredFile>('files', { _id: v.fileId }, { $set: { link: { kind: 'worklog', id: log._id! } } });
  res.status(201).json({ worklog: publicLog(log, await ctx(req, [log])), movements, duplicate: false });
});

worklogsRouter.post('/voice/:id/discard', async (req, res) => {
  const v = await myVoice(req);
  if (v.status === 'confirmed') throw badRequest('CONFIRMED', 'Potvrzený zápis nelze zahodit');
  await req.scope!.updateOne<VoiceEntry>('voiceEntries', { _id: v._id }, { $set: { status: 'discarded', updatedAt: new Date() } });
  res.json({ ok: true });
});

registerFileAccess('voice', async (req, id) => {
  const v = await req.scope!.findOne<VoiceEntry>('voiceEntries', { _id: id });
  if (!v || !v.userId.equals(req.user!._id)) throw notFound('Hlasový zápis nenalezen');
});
