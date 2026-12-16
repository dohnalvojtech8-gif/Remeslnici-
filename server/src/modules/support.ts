import { Router, type Request } from 'express';
import { ObjectId } from '../lib/docstore.js';
import { z } from 'zod';
import { col, getDb, tenantScope } from '../db.js';
import { audit } from '../lib/audit.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import { sendEmail } from '../lib/mailer.js';
import { notify } from '../lib/notify.js';
import { can } from '../lib/permissions.js';
import { oidParam, userName } from '../lib/projectAccess.js';
import { openStream, publish } from '../lib/realtime.js';
import { storage } from '../lib/storage.js';
import { parse } from '../lib/validate.js';
import { requireAdmin } from '../middleware/auth.js';
import type { StoredFile, SupportMessage, SupportTicket, TicketPriority, TicketStatus } from '../types.js';
import { publicFile, registerFileAccess } from './files.js';

/**
 * Etapa 6 – live podpora: firma zakládá požadavky a píše zprávy, SUPERADMIN
 * je přiřazuje, řeší a odpovídá (vč. interních poznámek). Nové zprávy chodí
 * okamžitě přes Server-Sent Events.
 */
export const companySupportRouter = Router();
export const adminSupportRouter = Router();
adminSupportRouter.use(requireAdmin());

export const STATUS_LABEL: Record<TicketStatus, string> = { new: 'Nový', open: 'Řeší se', waiting_customer: 'Čeká na zákazníka', resolved: 'Vyřešeno', closed: 'Uzavřeno' };
export const PRIORITY_LABEL: Record<TicketPriority, string> = { low: 'Nízká', normal: 'Běžná', high: 'Vysoká', urgent: 'Naléhavá' };
const CATEGORY_LABEL = { question: 'Dotaz', bug: 'Chyba', billing: 'Předplatné a platby', feature: 'Návrh na zlepšení', other: 'Jiné' } as const;

/** Vedení firmy (nastavení) vidí všechny požadavky firmy, ostatní jen své. */
const seesAll = (req: Request) => can(req, 'settings:update');

function publicTicket(t: SupportTicket, side: 'admin' | 'company', tenantName?: string) {
  const unread = side === 'admin'
    ? !!t.lastCustomerMessageAt && (!t.adminReadAt || t.adminReadAt < t.lastCustomerMessageAt)
    : !!t.lastAdminMessageAt && (!t.customerReadAt || t.customerReadAt < t.lastAdminMessageAt);
  return {
    id: t._id!.toHexString(), number: t.number, subject: t.subject, category: t.category, categoryLabel: CATEGORY_LABEL[t.category],
    priority: t.priority, priorityLabel: PRIORITY_LABEL[t.priority], status: t.status, statusLabel: STATUS_LABEL[t.status],
    createdBy: { userId: t.createdBy.userId.toHexString(), name: t.createdBy.name }, assignedTo: t.assignedTo ?? null,
    messageCount: t.messageCount, lastMessageAt: t.lastMessageAt, createdAt: t.createdAt, resolvedAt: t.resolvedAt ?? null, unread,
    ...(side === 'admin' ? { tenantId: t.tenantId, tenantName: tenantName ?? t.tenantId } : {}),
  };
}

async function messagesFor(t: SupportTicket, side: 'admin' | 'company') {
  const list = await tenantScope(t.tenantId).find<SupportMessage>('supportMessages', { ticketId: t._id, ...(side === 'company' ? { internal: false } : {}) }).sort({ at: 1 }).toArray();
  const fileIds = list.flatMap((m) => m.attachments);
  const files = fileIds.length ? await tenantScope(t.tenantId).find<StoredFile>('files', { _id: { $in: fileIds }, deletedAt: null }).toArray() : [];
  const fm = new Map(files.map((f) => [f._id!.toHexString(), f]));
  return list.map((m) => ({
    id: m._id!.toHexString(), author: m.author, body: m.body, internal: m.internal, at: m.at,
    attachments: m.attachments.map((id) => fm.get(id.toHexString())).filter((f) => !!f).map((f) => {
      const p = publicFile(f!);
      return side === 'admin' ? { ...p, url: `/api/v1/admin/support/${t._id!.toHexString()}/files/${p.id}` } : p;
    }),
  }));
}

async function nextTicketNumber() {
  const c = await getDb().collection<{ _id: string; seq: number }>('counters').findOneAndUpdate({ _id: 'support:ticket' }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after' });
  return c!.seq;
}

async function adminEmails() {
  return (await col.admins().find({ active: true }).project<{ email: string }>({ email: 1 }).toArray()).map((a) => a.email);
}

const zBody = z.string().trim().min(1).max(8000);
const zAttach = z.array(z.string().length(24)).max(10).default([]);

/** Přílohy: nahrávají se přes /company/files?kind=ticket a přiloží se ke zprávě. */
async function attachable(tenantId: string, ticketId: ObjectId, ids: string[]) {
  if (!ids.length) return [];
  const oids = ids.map((x) => oidParam(x));
  const files = await tenantScope(tenantId).find<StoredFile>('files', { _id: { $in: oids }, 'link.kind': 'ticket', 'link.id': ticketId, deletedAt: null }).toArray();
  if (files.length !== oids.length) throw badRequest('ATTACHMENT', 'Příloha nepatří k tomuto požadavku');
  return oids;
}

// ---------------------------------------------------------------- firemní strana

async function loadCompanyTicket(req: Request) {
  const t = await req.scope!.findOne<SupportTicket>('supportTickets', { _id: oidParam(req.params.id), ...(seesAll(req) ? {} : { 'createdBy.userId': req.user!._id }) });
  if (!t) throw notFound('Požadavek nenalezen');
  return t;
}

registerFileAccess('ticket', async (req, id, action) => {
  if (!req.user) throw forbidden();
  const t = await req.scope!.findOne<SupportTicket>('supportTickets', { _id: id, ...(seesAll(req) ? {} : { 'createdBy.userId': req.user._id }) });
  if (!t) throw notFound('Požadavek nenalezen');
  if (action === 'delete') throw forbidden('PERMISSION', 'Přílohy podpory nelze mazat');
  if (action === 'upload' && t.status === 'closed') throw badRequest('CLOSED', 'Požadavek je uzavřený');
});

companySupportRouter.get('/support', async (req, res) => {
  const list = await req.scope!.find<SupportTicket>('supportTickets', seesAll(req) ? {} : { 'createdBy.userId': req.user!._id }).sort({ lastMessageAt: -1 }).limit(500).toArray();
  res.json({ items: list.map((t) => publicTicket(t, 'company')) });
});

companySupportRouter.post('/support', async (req, res) => {
  const b = parse(z.object({ subject: z.string().trim().min(3).max(160), category: z.enum(['question', 'bug', 'billing', 'feature', 'other']), body: zBody, priority: z.enum(['low', 'normal', 'high', 'urgent']).default('normal') }), req.body);
  const now = new Date();
  const u = req.user!;
  const t: SupportTicket = {
    tenantId: req.tenant!._id, number: await nextTicketNumber(), subject: b.subject, category: b.category, priority: b.priority, status: 'new',
    createdBy: { userId: u._id!, name: userName(u), email: u.email ?? null }, assignedTo: null, lastMessageAt: now, lastCustomerMessageAt: now, customerReadAt: now,
    messageCount: 1, createdAt: now, updatedAt: now,
  };
  const r = await req.scope!.insertOne<SupportTicket>('supportTickets', t);
  await req.scope!.insertOne<SupportMessage>('supportMessages', { tenantId: t.tenantId, ticketId: r.insertedId, author: { kind: 'user', id: u._id!.toHexString(), name: userName(u) }, body: b.body, internal: false, attachments: [], at: now });
  publish({ channel: 'support', tenantId: t.tenantId, ticketId: r.insertedId.toHexString(), kind: 'ticket.created' });
  for (const to of await adminEmails()) {
    await sendEmail({ to, subject: `Nový požadavek #${t.number}: ${t.subject}`, html: `<p><strong>${req.tenant!.companyName}</strong> – ${userName(u)}</p><p>${b.body.replace(/</g, '&lt;').replace(/\n/g, '<br>')}</p>`, text: b.body, category: 'service', idempotencyKey: `support:new:${r.insertedId.toHexString()}:${to}` }).catch(() => null);
  }
  res.status(201).json(publicTicket({ ...t, _id: r.insertedId }, 'company'));
});

companySupportRouter.get('/support/stream', (req, res) => {
  const tid = req.tenant!._id;
  const mine = req.user!._id.toHexString();
  const all = seesAll(req);
  openStream(req, res, (e) => e.channel === 'support' && e.tenantId === tid && (all || !e.userId || e.userId === mine) && e.kind !== 'internal');
});

companySupportRouter.get('/support/:id', async (req, res) => {
  const t = await loadCompanyTicket(req);
  await req.scope!.updateOne<SupportTicket>('supportTickets', { _id: t._id }, { $set: { customerReadAt: new Date() } });
  res.json({ ticket: publicTicket(t, 'company'), messages: await messagesFor(t, 'company') });
});

companySupportRouter.post('/support/:id/messages', async (req, res) => {
  const b = parse(z.object({ body: zBody, attachments: zAttach }), req.body);
  const t = await loadCompanyTicket(req);
  if (t.status === 'closed') throw badRequest('CLOSED', 'Požadavek je uzavřený – založte nový');
  const now = new Date();
  const u = req.user!;
  const attachments = await attachable(t.tenantId, t._id!, b.attachments);
  await req.scope!.insertOne<SupportMessage>('supportMessages', { tenantId: t.tenantId, ticketId: t._id!, author: { kind: 'user', id: u._id!.toHexString(), name: userName(u) }, body: b.body, internal: false, attachments, at: now });
  // Odpověď zákazníka znovu otevře vyřešený / čekající požadavek.
  const status: TicketStatus = t.status === 'new' ? 'new' : 'open';
  await req.scope!.updateOne<SupportTicket>('supportTickets', { _id: t._id }, { $set: { status, lastMessageAt: now, lastCustomerMessageAt: now, customerReadAt: now, updatedAt: now, resolvedAt: null }, $inc: { messageCount: 1 } });
  publish({ channel: 'support', tenantId: t.tenantId, ticketId: t._id!.toHexString(), kind: 'message' });
  res.status(201).json({ ok: true });
});

companySupportRouter.post('/support/:id/close', async (req, res) => {
  const t = await loadCompanyTicket(req);
  await req.scope!.updateOne<SupportTicket>('supportTickets', { _id: t._id }, { $set: { status: 'closed', updatedAt: new Date(), resolvedAt: t.resolvedAt ?? new Date() } });
  publish({ channel: 'support', tenantId: t.tenantId, ticketId: t._id!.toHexString(), kind: 'status' });
  res.json({ ok: true });
});

// ---------------------------------------------------------------- SUPERADMIN

async function loadAdminTicket(id: unknown) {
  const t = await getDb().collection<SupportTicket>('supportTickets').findOne({ _id: oidParam(id) });
  if (!t) throw notFound('Požadavek nenalezen');
  return t;
}

adminSupportRouter.get('/', async (req, res) => {
  const q = parse(z.object({ status: z.enum(['new', 'open', 'waiting_customer', 'resolved', 'closed', 'active']).optional(), priority: z.enum(['low', 'normal', 'high', 'urgent']).optional(), assigned: z.enum(['me', 'none']).optional(), tenantId: z.string().max(40).optional(), q: z.string().trim().max(80).optional() }), req.query);
  const f: Record<string, unknown> = {};
  if (q.status === 'active') f.status = { $in: ['new', 'open', 'waiting_customer'] };
  else if (q.status) f.status = q.status;
  if (q.priority) f.priority = q.priority;
  if (q.assigned === 'me') f['assignedTo.adminId'] = req.admin!._id!.toHexString();
  if (q.assigned === 'none') f.assignedTo = null;
  if (q.tenantId) f.tenantId = q.tenantId;
  if (q.q) {
    const rx = new RegExp(q.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const n = Number(q.q.replace('#', ''));
    f.$or = [{ subject: rx }, { 'createdBy.name': rx }, ...(Number.isInteger(n) && n > 0 ? [{ number: n }] : [])];
  }
  const list = await getDb().collection<SupportTicket>('supportTickets').find(f).sort({ lastMessageAt: -1 }).limit(500).toArray();
  const names = new Map((await col.tenants().find({ _id: { $in: [...new Set(list.map((t) => t.tenantId))] } }).project<{ _id: string; companyName: string }>({ companyName: 1 }).toArray()).map((t) => [t._id, t.companyName]));
  const PRIO: Record<string, number> = { urgent: 0, high: 1, normal: 2, low: 3 };
  const items = list.map((t) => publicTicket(t, 'admin', names.get(t.tenantId)));
  const open = await getDb().collection<SupportTicket>('supportTickets').aggregate<{ _id: string; n: number }>([{ $match: { status: { $in: ['new', 'open', 'waiting_customer'] } } }, { $group: { _id: '$status', n: { $sum: 1 } } }]).toArray();
  res.json({
    items: items.sort((a, b) => Number(b.unread) - Number(a.unread) || (PRIO[a.priority] - PRIO[b.priority]) || +new Date(b.lastMessageAt) - +new Date(a.lastMessageAt)),
    counts: Object.fromEntries(open.map((o) => [o._id, o.n])),
    unread: items.filter((i) => i.unread).length,
    admins: (await col.admins().find({ active: true }).project<{ _id: ObjectId; name: string }>({ name: 1 }).toArray()).map((a) => ({ id: a._id.toHexString(), name: a.name })),
  });
});

adminSupportRouter.get('/stream', (req, res) => {
  openStream(req, res, (e) => e.channel === 'support');
});

adminSupportRouter.get('/:id', async (req, res) => {
  const t = await loadAdminTicket(req.params.id);
  await getDb().collection<SupportTicket>('supportTickets').updateOne({ _id: t._id }, { $set: { adminReadAt: new Date() } });
  const tenant = await col.tenants().findOne({ _id: t.tenantId }, { projection: { companyName: 1, email: 1, phone: 1, status: 1 } });
  // Čtení zákaznické konverzace je přístup do dat firmy → auditní záznam.
  await audit(req.actor!, 'support.ticket_viewed', { tenantId: t.tenantId, target: t._id!.toHexString(), ip: req.ip });
  const admins = (await col.admins().find({ active: true }).project<{ _id: ObjectId; name: string }>({ name: 1 }).toArray()).map((a) => ({ id: a._id.toHexString(), name: a.name }));
  res.json({ ticket: publicTicket(t, 'admin', tenant?.companyName), tenant, admins, messages: await messagesFor(t, 'admin') });
});

adminSupportRouter.post('/:id/messages', async (req, res) => {
  const b = parse(z.object({ body: zBody, internal: z.boolean().default(false), status: z.enum(['open', 'waiting_customer', 'resolved']).optional() }), req.body);
  const t = await loadAdminTicket(req.params.id);
  const now = new Date();
  const a = req.admin!;
  const scope = tenantScope(t.tenantId);
  await scope.insertOne<SupportMessage>('supportMessages', { tenantId: t.tenantId, ticketId: t._id!, author: { kind: 'admin', id: a._id!.toHexString(), name: a.name }, body: b.body, internal: b.internal, attachments: [], at: now });
  const set: Partial<SupportTicket> = { updatedAt: now, adminReadAt: now };
  if (!b.internal) {
    Object.assign(set, { lastMessageAt: now, lastAdminMessageAt: now, status: b.status ?? 'waiting_customer' });
    if (!t.assignedTo) set.assignedTo = { adminId: a._id!.toHexString(), name: a.name };
    if (set.status === 'resolved') set.resolvedAt = now;
  }
  await scope.updateOne<SupportTicket>('supportTickets', { _id: t._id }, { $set: set, $inc: { messageCount: 1 } });
  publish({ channel: 'support', tenantId: t.tenantId, ticketId: t._id!.toHexString(), kind: b.internal ? 'internal' : 'message', userId: t.createdBy.userId.toHexString() });
  if (!b.internal) {
    await notify(t.tenantId, [t.createdBy.userId], { kind: 'support.reply', title: `Odpověď podpory #${t.number}`, message: b.body.slice(0, 200), link: `/firma/podpora/${t._id!.toHexString()}` });
  }
  await audit(req.actor!, b.internal ? 'support.note' : 'support.reply', { tenantId: t.tenantId, target: t._id!.toHexString(), ip: req.ip });
  res.status(201).json({ ok: true });
});

adminSupportRouter.patch('/:id', async (req, res) => {
  const b = parse(z.object({ status: z.enum(['new', 'open', 'waiting_customer', 'resolved', 'closed']).optional(), priority: z.enum(['low', 'normal', 'high', 'urgent']).optional(), assignedTo: z.string().length(24).nullable().optional() }), req.body);
  const t = await loadAdminTicket(req.params.id);
  const set: Partial<SupportTicket> = { updatedAt: new Date() };
  if (b.status) { set.status = b.status; if (b.status === 'resolved' || b.status === 'closed') set.resolvedAt = new Date(); }
  if (b.priority) set.priority = b.priority;
  if (b.assignedTo !== undefined) {
    if (b.assignedTo === null) set.assignedTo = null;
    else {
      const adm = await col.admins().findOne({ _id: new ObjectId(b.assignedTo), active: true });
      if (!adm) throw badRequest('ADMIN', 'Správce neexistuje');
      set.assignedTo = { adminId: adm._id!.toHexString(), name: adm.name };
    }
  }
  await tenantScope(t.tenantId).updateOne<SupportTicket>('supportTickets', { _id: t._id }, { $set: set });
  const changes = Object.entries(b).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}: ${v ?? '—'}`).join(', ');
  await tenantScope(t.tenantId).insertOne<SupportMessage>('supportMessages', { tenantId: t.tenantId, ticketId: t._id!, author: { kind: 'system', id: req.admin!._id!.toHexString(), name: req.admin!.name }, body: `Změna: ${changes}`, internal: true, attachments: [], at: new Date() });
  publish({ channel: 'support', tenantId: t.tenantId, ticketId: t._id!.toHexString(), kind: 'status' });
  await audit(req.actor!, 'support.updated', { tenantId: t.tenantId, target: t._id!.toHexString(), ip: req.ip, detail: b });
  res.json({ ok: true });
});

adminSupportRouter.get('/:id/files/:fileId', async (req, res) => {
  const t = await loadAdminTicket(req.params.id);
  const f = await tenantScope(t.tenantId).findOne<StoredFile>('files', { _id: oidParam(req.params.fileId), 'link.kind': 'ticket', 'link.id': t._id, deletedAt: null });
  if (!f) throw notFound('Příloha nenalezena');
  await audit(req.actor!, 'support.file_viewed', { tenantId: t.tenantId, target: f._id!.toHexString(), ip: req.ip });
  const body = await storage().get(f.key);
  res.setHeader('Content-Type', f.contentType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.end(body);
});
