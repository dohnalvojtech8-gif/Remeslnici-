import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { ObjectId } from '../lib/docstore.js';
import { z } from 'zod';
import { col, getDb, tenantScope } from '../db.js';
import { audit } from '../lib/audit.js';
import { tokenHash } from '../lib/crypto.js';
import { badRequest, forbidden, HttpError, notFound } from '../lib/errors.js';
import { oidParam, userName } from '../lib/projectAccess.js';
import { parse, zDate } from '../lib/validate.js';
import { requireAdmin } from '../middleware/auth.js';
import { effectiveModules } from '../services/featureFlags.js';
import type { AttendanceRecord, Expense, Invoice, ModuleKey, Project, TenantUser } from '../types.js';
import { workedMinutes } from './attendance.js';

/**
 * API klíče pro integrace (sekce 3.12) a jen-pro-čtení integrační API.
 * Klíč spravuje SUPERADMIN pro konkrétní firmu, ukáže se jen jednou,
 * v databázi je pouze HMAC hash. Každý klíč má rozsahy (scopes) a lze ho zneplatnit.
 */
export const API_SCOPES = {
  'projects:read': { label: 'Stavby', module: null },
  'attendance:read': { label: 'Docházka', module: 'attendance' },
  'invoices:read': { label: 'Faktury', module: 'invoices' },
  'expenses:read': { label: 'Výdaje', module: null },
} as const;
export type ApiScope = keyof typeof API_SCOPES;

export interface ApiKey {
  _id?: ObjectId;
  tenantId: string;
  name: string;
  prefix: string;
  keyHash: string;
  scopes: ApiScope[];
  createdBy: string;
  createdAt: Date;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
  lastUsedIp?: string | null;
  revokedAt: Date | null;
  revokedBy?: string | null;
}
export const apiKeys = () => getDb().collection<ApiKey>('apiKeys');

const KEY_RE = /^rk_[A-Za-z0-9_-]{40,60}$/;

function publicKey(k: ApiKey, tenantName?: string) {
  const now = new Date();
  return {
    id: k._id!.toHexString(), tenantId: k.tenantId, tenantName: tenantName ?? null, name: k.name, prefix: k.prefix, scopes: k.scopes,
    createdBy: k.createdBy, createdAt: k.createdAt, expiresAt: k.expiresAt, lastUsedAt: k.lastUsedAt, revokedAt: k.revokedAt,
    state: k.revokedAt ? 'revoked' : k.expiresAt && k.expiresAt < now ? 'expired' : 'active',
  };
}

// ---------------------------------------------------------------- SUPERADMIN

export const adminApiKeysRouter = Router();
adminApiKeysRouter.use(requireAdmin());

adminApiKeysRouter.get('/', async (req, res) => {
  const q = parse(z.object({ tenantId: z.string().max(40).optional() }), req.query);
  const list = await apiKeys().find(q.tenantId ? { tenantId: q.tenantId } : {}).sort({ createdAt: -1 }).limit(500).toArray();
  const names = new Map((await col.tenants().find({ _id: { $in: [...new Set(list.map((k) => k.tenantId))] } }).project<{ _id: string; companyName: string }>({ companyName: 1 }).toArray()).map((t) => [t._id, t.companyName]));
  res.json({ items: list.map((k) => publicKey(k, names.get(k.tenantId))), scopes: Object.entries(API_SCOPES).map(([id, s]) => ({ id, label: s.label })) });
});

adminApiKeysRouter.post('/', requireAdmin({ role: 'superadmin' }), async (req, res) => {
  const b = parse(z.object({
    tenantId: z.string().min(1).max(40),
    name: z.string().trim().min(2).max(80),
    scopes: z.array(z.enum(Object.keys(API_SCOPES) as [ApiScope, ...ApiScope[]])).min(1),
    expiresDays: z.number().int().min(1).max(730).nullable().default(365),
  }), req.body);
  const t = await col.tenants().findOne({ _id: b.tenantId });
  if (!t) throw notFound('Firma nenalezena');
  const key = `rk_${crypto.randomBytes(33).toString('base64url')}`;
  const doc: ApiKey = {
    tenantId: t._id, name: b.name, prefix: key.slice(0, 10), keyHash: tokenHash(key), scopes: [...new Set(b.scopes)],
    createdBy: req.admin!.email, createdAt: new Date(), expiresAt: b.expiresDays ? new Date(Date.now() + b.expiresDays * 86_400_000) : null,
    lastUsedAt: null, revokedAt: null,
  };
  const r = await apiKeys().insertOne(doc);
  await audit(req.actor!, 'api_key.created', { tenantId: t._id, target: r.insertedId.toHexString(), ip: req.ip, detail: { name: b.name, scopes: doc.scopes, expiresAt: doc.expiresAt } });
  // Klíč se vrací jen v této odpovědi – později už ho nelze zobrazit.
  res.status(201).json({ ...publicKey({ ...doc, _id: r.insertedId }, t.companyName), key });
});

adminApiKeysRouter.post('/:id/revoke', requireAdmin({ role: 'superadmin' }), async (req, res) => {
  const k = await apiKeys().findOneAndUpdate({ _id: oidParam(req.params.id), revokedAt: null }, { $set: { revokedAt: new Date(), revokedBy: req.admin!.email } }, { returnDocument: 'after' });
  if (!k) throw notFound('Klíč nenalezen nebo už je zneplatněný');
  await audit(req.actor!, 'api_key.revoked', { tenantId: k.tenantId, target: k._id!.toHexString(), ip: req.ip });
  res.json(publicKey(k));
});

// ---------------------------------------------------------------- integrační API

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request { apiKey?: ApiKey & { _id: ObjectId } }
  }
}

/** Ověří API klíč (Authorization: Bearer rk_…) a rozsah. tenantId se bere jen z klíče. */
export function requireApiKey(scope: ApiScope) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    const m = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') ?? '');
    if (!m || !KEY_RE.test(m[1])) throw new HttpError(401, 'API_KEY', 'Chybí nebo je neplatný API klíč');
    const k = await apiKeys().findOne({ keyHash: tokenHash(m[1]) });
    const now = new Date();
    if (!k || k.revokedAt || (k.expiresAt && k.expiresAt < now)) throw new HttpError(401, 'API_KEY', 'API klíč je neplatný, zneplatněný nebo vypršel');
    if (!k.scopes.includes(scope)) throw forbidden('SCOPE', `Klíč nemá oprávnění ${scope}`);
    const tenant = await col.tenants().findOne({ _id: k.tenantId });
    if (!tenant || tenant.status !== 'active') throw forbidden('TENANT_INACTIVE', 'Pronájem firmy není aktivní');
    const mods = await effectiveModules(tenant);
    const mod = API_SCOPES[scope].module as ModuleKey | null;
    if (mod && !mods.includes(mod)) throw forbidden('MODULE_DISABLED', 'Modul není pro firmu povolen');
    req.apiKey = k as ApiKey & { _id: ObjectId };
    req.tenant = tenant;
    req.scope = tenantScope(tenant._id);
    req.effectiveModules = mods;
    // lastUsedAt stačí aktualizovat jednou za minutu.
    if (!k.lastUsedAt || now.getTime() - k.lastUsedAt.getTime() > 60_000) await apiKeys().updateOne({ _id: k._id }, { $set: { lastUsedAt: now, lastUsedIp: req.ip ?? null } });
    next();
  };
}

export const integrationRouter = Router();

const zRange = z.object({ from: zDate.optional(), to: zDate.optional(), limit: z.coerce.number().int().min(1).max(1000).default(500), after: z.string().length(24).optional() });
function range(q: z.infer<typeof zRange>) {
  const to = q.to ? new Date(q.to.getTime() + 86_399_999) : new Date();
  const from = q.from ?? new Date(to.getTime() - 31 * 86_400_000);
  if (to < from) throw badRequest('RANGE', 'Datum „do“ je před „od“');
  if (to.getTime() - from.getTime() > 366 * 86_400_000) throw badRequest('RANGE', 'Maximální rozsah je 1 rok');
  return { from, to };
}
/** Stránkování podle _id (stabilní): ?after=<id posledního záznamu>. */
const page = <T extends { _id?: ObjectId }>(items: T[], limit: number) => ({ next: items.length === limit ? items[items.length - 1]._id!.toHexString() : null });

integrationRouter.get('/projects', requireApiKey('projects:read'), async (req, res) => {
  const q = parse(zRange.pick({ limit: true, after: true }), req.query);
  const list = await req.scope!.find<Project>('projects', q.after ? { _id: { $gt: oidParam(q.after) } } : {}).sort({ _id: 1 }).limit(q.limit).toArray();
  res.json({
    items: list.map((p) => ({ id: p._id!.toHexString(), code: p.code ?? null, name: p.name, status: p.status, customer: p.customer.name, address: p.address, startDate: p.startDate ?? null, dueDate: p.dueDate ?? null, budget: p.budget ?? null, completedAt: p.completedAt ?? null, updatedAt: p.updatedAt })),
    ...page(list, q.limit),
  });
});

integrationRouter.get('/attendance', requireApiKey('attendance:read'), async (req, res) => {
  const q = parse(zRange, req.query);
  const { from, to } = range(q);
  const list = await req.scope!.find<AttendanceRecord>('attendance', { start: { $gte: from, $lte: to }, status: 'approved', ...(q.after ? { _id: { $gt: oidParam(q.after) } } : {}) }).sort({ _id: 1 }).limit(q.limit).toArray();
  const users = new Map((await req.scope!.find<TenantUser>('users', { _id: { $in: [...new Set(list.map((r) => r.userId.toHexString()))].map((x) => new ObjectId(x)) } }).toArray()).map((u) => [u._id!.toHexString(), u]));
  res.json({
    items: list.map((r) => { const u = users.get(r.userId.toHexString()); return { id: r._id!.toHexString(), userId: r.userId.toHexString(), name: u ? userName(u) : null, projectId: r.projectId?.toHexString() ?? null, start: r.start, end: r.end ?? null, workedMinutes: workedMinutes(r) }; }),
    ...page(list, q.limit),
  });
});

integrationRouter.get('/invoices', requireApiKey('invoices:read'), async (req, res) => {
  const q = parse(zRange, req.query);
  const { from, to } = range(q);
  const list = await req.scope!.find<Invoice>('invoices', { status: { $ne: 'draft' }, issueDate: { $gte: from, $lte: to }, ...(q.after ? { _id: { $gt: oidParam(q.after) } } : {}) }).sort({ _id: 1 }).limit(q.limit).toArray();
  res.json({
    items: list.map((i) => ({ id: i._id!.toHexString(), number: i.number, variableSymbol: i.variableSymbol, status: i.status, customer: i.customer, issueDate: i.issueDate, taxableDate: i.taxableDate, dueDate: i.dueDate, currency: 'CZK', totals: i.totals, paid: i.paid, paidAt: i.paidAt ?? null, items: i.items, projectId: i.projectId?.toHexString() ?? null })),
    ...page(list, q.limit),
  });
});

integrationRouter.get('/expenses', requireApiKey('expenses:read'), async (req, res) => {
  const q = parse(zRange, req.query);
  const { from, to } = range(q);
  const list = await req.scope!.find<Expense>('expenses', { status: { $in: ['approved', 'paid'] }, date: { $gte: from, $lte: to }, ...(q.after ? { _id: { $gt: oidParam(q.after) } } : {}) }).sort({ _id: 1 }).limit(q.limit).toArray();
  res.json({
    items: list.map((e) => ({ id: e._id!.toHexString(), date: e.date, amount: e.amount, vatRate: e.vatRate ?? null, category: e.category, supplier: e.supplier ?? null, description: e.description, paymentMethod: e.paymentMethod, status: e.status, projectId: e.projectId?.toHexString() ?? null, userId: e.userId.toHexString() })),
    ...page(list, q.limit),
  });
});
