import { Router, type Request } from 'express';
import { ObjectId } from '../lib/docstore.js';
import QRCode from 'qrcode';
import { z } from 'zod';
import { config } from '../config.js';
import { col } from '../db.js';
import { audit } from '../lib/audit.js';
import { hashPassword, randomCode, randomToken, tokenHash } from '../lib/crypto.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { sendTemplate } from '../lib/mailer.js';
import { ACTION_LABEL, ALL_PERMISSIONS, can, effectivePermissions, RESOURCES, requirePerm } from '../lib/permissions.js';
import { parse, zColor, zDate, zEmail, zPassword } from '../lib/validate.js';
import { createSession } from '../middleware/auth.js';
import type { CompanyConfig, Role, TenantUser } from '../types.js';

/** Montováno pod /company za middleware requireTenantUser. */
export const teamRouter = Router();

// passwordHash se načte jen kvůli příznaku hasAccount, publicUser() jej nevrací.
const PUBLIC_USER = { failedLogins: 0, lockedUntil: 0 } as const;

export function publicUser(u: TenantUser) {
  return {
    id: u._id!.toHexString(),
    email: u.email ?? null,
    firstName: u.firstName,
    lastName: u.lastName,
    role: u.role,
    active: u.active,
    phone: u.phone ?? null,
    position: u.position ?? null,
    startDate: u.startDate ?? null,
    photoUrl: u.photoUrl ?? null,
    hasAccount: !!u.passwordHash,
    lastLoginAt: u.lastLoginAt ?? null,
    createdAt: u.createdAt,
  };
}

function uid(id: string) {
  if (!ObjectId.isValid(id) || id.length !== 24) throw badRequest('INVALID_ID', 'Neplatné ID');
  return new ObjectId(id);
}

async function getEmployee(req: Request, id: string) {
  const u = await req.scope!.findOne<TenantUser>('users', { _id: uid(id) });
  if (!u) throw notFound('Zaměstnanec nenalezen');
  return u;
}

async function checkSeatLimit(req: Request) {
  const sub = await col.subscriptions().findOne({ tenantId: req.tenant!._id });
  const limit = sub?.pricing.licensedEmployees ?? req.tenant!.limits.employees;
  const active = await req.scope!.count<TenantUser>('users', { active: true });
  if (active >= limit) throw forbidden('SEAT_LIMIT', `Dosažen limit licencovaných zaměstnanců (${limit}). Pro navýšení kontaktujte provozovatele.`);
}

/** Kontrola přidělitelné role: majitele nelze přidělit, administrátora smí přidělit jen majitel. */
async function checkAssignableRole(req: Request, role: string) {
  if (role === 'owner') throw forbidden('ROLE', 'Roli majitele nelze přidělit');
  if (role === 'admin' && req.user!.role !== 'owner') throw forbidden('ROLE', 'Roli administrátora přiděluje pouze majitel');
  if (!(await req.scope!.findOne<Role>('roles', { key: role }))) throw badRequest('ROLE_NOT_FOUND', 'Role neexistuje');
}

// ---------------------------------------------------------------- zaměstnanci

const zEmployee = z.object({
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  email: zEmail.nullable().optional().or(z.literal('').transform(() => null)),
  phone: z.string().trim().regex(/^\+?[\d\s]{9,20}$/, 'Neplatný telefon').nullable().optional().or(z.literal('').transform(() => null)),
  position: z.string().trim().max(80).nullable().optional(),
  startDate: zDate.nullable().optional(),
  photoUrl: z.url().nullable().optional().or(z.literal('').transform(() => null)),
  role: z.string().min(2).max(40),
});

teamRouter.get('/employees', async (req, res) => {
  const q = parse(z.object({ active: z.enum(['true', 'false']).optional(), search: z.string().trim().max(80).optional() }), req.query);
  // Bez oprávnění employees:view vidí uživatel jen sám sebe.
  if (!can(req, 'employees:view')) return res.json({ items: [publicUser(req.user!)] });
  const f: Record<string, unknown> = {};
  if (q.active) f.active = q.active === 'true';
  if (q.search) {
    const rx = new RegExp(q.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    f.$or = [{ firstName: rx }, { lastName: rx }, { email: rx }, { position: rx }];
  }
  const users = await req.scope!.find<TenantUser>('users', f).project<TenantUser>(PUBLIC_USER).sort({ lastName: 1, firstName: 1 }).toArray();
  const pending = await req.scope!.find<{ userId: ObjectId; channel: string; expiresAt: Date }>('invitations', { usedAt: null, revokedAt: null, expiresAt: { $gt: new Date() } }).toArray();
  const pendingBy = new Map(pending.map((i) => [i.userId.toHexString(), i]));
  res.json({
    items: users.map((u) => ({ ...publicUser(u), invitation: pendingBy.get(u._id!.toHexString()) ? { channel: pendingBy.get(u._id!.toHexString())!.channel, expiresAt: pendingBy.get(u._id!.toHexString())!.expiresAt } : null })),
  });
});

teamRouter.get('/employees/:id', async (req, res) => {
  const id = req.params.id as string;
  if (id !== req.user!._id.toHexString() && !can(req, 'employees:view')) throw forbidden('PERMISSION', 'Nemáte oprávnění');
  res.json(publicUser(await getEmployee(req, id)));
});

teamRouter.post('/employees', requirePerm('employees:create'), async (req, res) => {
  const b = parse(zEmployee, req.body);
  await checkAssignableRole(req, b.role);
  await checkSeatLimit(req);
  if (b.email && (await col.users().findOne({ email: b.email }))) throw conflict('EMAIL_IN_USE', 'Tento e-mail už používá jiný účet');
  const now = new Date();
  const doc: TenantUser = { tenantId: req.tenant!._id, ...b, email: b.email ?? null, passwordHash: null, active: true, failedLogins: 0, createdAt: now, updatedAt: now };
  const r = await req.scope!.insertOne<TenantUser>('users', doc);
  await audit(req.actor!, 'employee.created', { tenantId: req.tenant!._id, target: r.insertedId.toHexString(), ip: req.ip, detail: { name: `${b.firstName} ${b.lastName}`, role: b.role } });
  res.status(201).json(publicUser({ ...doc, _id: r.insertedId }));
});

teamRouter.patch('/employees/:id', requirePerm('employees:update'), async (req, res) => {
  const u = await getEmployee(req, req.params.id as string);
  const b = parse(zEmployee.partial().extend({ active: z.boolean().optional() }), req.body);
  if (u.role === 'owner' && ((b.role && b.role !== 'owner') || b.active === false)) throw forbidden('OWNER', 'Majitele nelze deaktivovat ani mu změnit roli');
  if (u.role === 'admin' && req.user!.role !== 'owner' && (b.role || b.active === false)) throw forbidden('ROLE', 'Administrátora může měnit jen majitel');
  if (b.role && b.role !== u.role) await checkAssignableRole(req, b.role);
  if (b.active === true && !u.active) await checkSeatLimit(req);
  if (b.email && b.email !== u.email) {
    if (u.passwordHash) throw badRequest('EMAIL_LOCKED', 'E-mail účtu s přihlášením mění uživatel sám');
    if (await col.users().findOne({ email: b.email })) throw conflict('EMAIL_IN_USE', 'Tento e-mail už používá jiný účet');
  }
  await req.scope!.updateOne<TenantUser>('users', { _id: u._id }, { $set: { ...b, updatedAt: new Date() } });
  if (b.active === false || (b.role && b.role !== u.role)) await col.sessions().deleteMany({ kind: 'user', subjectId: u._id });
  await audit(req.actor!, 'employee.updated', { tenantId: req.tenant!._id, target: u._id!.toHexString(), ip: req.ip, detail: b });
  res.json(publicUser((await getEmployee(req, req.params.id as string))));
});

// ---------------------------------------------------------------- pozvánky

const INVITE_HOURS = { email: 7 * 24, code: 72 };

teamRouter.post('/employees/:id/invite', requirePerm('employees:update'), async (req, res) => {
  const { channel } = parse(z.object({ channel: z.enum(['email', 'code']) }), req.body);
  const u = await getEmployee(req, req.params.id as string);
  if (u.passwordHash) throw badRequest('HAS_ACCOUNT', 'Zaměstnanec už má přihlašovací účet');
  if (!u.active) throw badRequest('INACTIVE', 'Zaměstnanec není aktivní');
  if (channel === 'email' && !u.email) throw badRequest('NO_EMAIL', 'Zaměstnanec nemá vyplněný e-mail');
  const now = new Date();
  await col.invitations().updateMany({ tenantId: req.tenant!._id, userId: u._id!, usedAt: null, revokedAt: null }, { $set: { revokedAt: now } });
  const secret = channel === 'email' ? randomToken(32) : randomCode(8);
  const expiresAt = new Date(now.getTime() + INVITE_HOURS[channel] * 3600_000);
  await col.invitations().insertOne({ tenantId: req.tenant!._id, userId: u._id!, channel, tokenHash: tokenHash(`inv:${secret}`), email: u.email ?? null, expiresAt, usedAt: null, revokedAt: null, attempts: 0, createdAt: now, createdBy: req.actor!.email ?? req.actor!.id });
  const inviteUrl = `${config.appUrl}/pozvanka#${channel === 'email' ? 'token' : 'kod'}=${secret}`;
  await audit(req.actor!, 'employee.invited', { tenantId: req.tenant!._id, target: u._id!.toHexString(), ip: req.ip, detail: { channel } });
  if (channel === 'email') {
    const r = await sendTemplate('employee_invitation', u.email!, { companyName: req.tenant!.companyName, firstName: u.firstName, inviteUrl, validHours: INVITE_HOURS.email, employeeAppUrl: config.employeeAppUrl }, { tenantId: req.tenant!._id });
    return res.json({ channel, expiresAt, email: r.status });
  }
  // Kód a zabezpečený, časově omezený QR kód se zobrazí jen nyní.
  res.json({ channel, expiresAt, code: `${secret.slice(0, 4)}-${secret.slice(4)}`, inviteUrl, qr: await QRCode.toDataURL(inviteUrl, { margin: 1, width: 280, color: { dark: '#18232E', light: '#FFFFFF' } }) });
});

teamRouter.post('/employees/:id/invite/revoke', requirePerm('employees:update'), async (req, res) => {
  const u = await getEmployee(req, req.params.id as string);
  await col.invitations().updateMany({ tenantId: req.tenant!._id, userId: u._id!, usedAt: null, revokedAt: null }, { $set: { revokedAt: new Date() } });
  await audit(req.actor!, 'employee.invite_revoked', { tenantId: req.tenant!._id, target: u._id!.toHexString(), ip: req.ip });
  res.json({ ok: true });
});

// ---------------------------------------------------------------- role a oprávnění

teamRouter.get('/roles', requirePerm('roles:view'), async (req, res) => {
  const roles = await req.scope!.find<Role>('roles', {}).sort({ system: -1, createdAt: 1 }).toArray();
  const counts = await col.users().aggregate<{ _id: string; n: number }>([{ $match: { tenantId: req.tenant!._id, active: true } }, { $group: { _id: '$role', n: { $sum: 1 } } }]).toArray();
  const by = Object.fromEntries(counts.map((c) => [c._id, c.n]));
  res.json({
    items: roles.map((r) => ({ key: r.key, name: r.name, permissions: r.permissions, projectScope: r.projectScope, approvalLimit: r.approvalLimit ?? null, system: r.system, users: by[r.key] ?? 0, editable: r.key !== 'owner' })),
    resources: Object.entries(RESOURCES).map(([key, d]) => ({ key, label: d.label, module: d.module ?? null, enabled: !d.module || req.effectiveModules!.includes(d.module), actions: d.actions.map((a) => ({ key: a, label: ACTION_LABEL[a] ?? a })) })),
  });
});

const zRole = z.object({
  name: z.string().trim().min(2).max(60),
  permissions: z.array(z.string()).refine((ps) => ps.every((p) => ALL_PERMISSIONS.includes(p)), 'Neznámé oprávnění'),
  projectScope: z.enum(['all', 'assigned']),
  approvalLimit: z.number().min(0).max(1_000_000_000).nullable().optional(),
});

teamRouter.put('/roles/:key', requirePerm('roles:update'), async (req, res) => {
  const key = req.params.key as string;
  if (key === 'owner') throw forbidden('OWNER', 'Oprávnění majitele nelze omezit');
  const b = parse(zRole, req.body);
  const before = await req.scope!.findOne<Role>('roles', { key });
  if (!before) throw notFound('Role nenalezena');
  await req.scope!.updateOne<Role>('roles', { key }, { $set: { ...b, permissions: [...new Set(b.permissions)], updatedAt: new Date() } });
  await col.sessions().deleteMany({ kind: 'user', tenantId: req.tenant!._id, subjectId: { $in: (await req.scope!.find<TenantUser>('users', { role: key }).project({ _id: 1 }).toArray()).map((u) => u._id) } });
  await audit(req.actor!, 'role.updated', { tenantId: req.tenant!._id, target: key, ip: req.ip, detail: { added: b.permissions.filter((p) => !before.permissions.includes(p)), removed: before.permissions.filter((p) => !b.permissions.includes(p)), projectScope: b.projectScope, approvalLimit: b.approvalLimit } });
  res.json({ ok: true });
});

teamRouter.post('/roles', requirePerm('roles:update'), async (req, res) => {
  const b = parse(zRole.extend({ key: z.string().regex(/^[a-z0-9_]{2,30}$/, 'Klíč: malá písmena, číslice, _') }), req.body);
  if (await req.scope!.findOne<Role>('roles', { key: b.key })) throw conflict('ROLE_EXISTS', 'Role s tímto klíčem existuje');
  const now = new Date();
  await req.scope!.insertOne<Role>('roles', { tenantId: req.tenant!._id, ...b, system: false, createdAt: now, updatedAt: now });
  await audit(req.actor!, 'role.created', { tenantId: req.tenant!._id, target: b.key, ip: req.ip });
  res.status(201).json({ ok: true });
});

teamRouter.delete('/roles/:key', requirePerm('roles:update'), async (req, res) => {
  const key = req.params.key as string;
  const role = await req.scope!.findOne<Role>('roles', { key });
  if (!role) throw notFound('Role nenalezena');
  if (role.system) throw forbidden('SYSTEM_ROLE', 'Přednastavenou roli nelze smazat');
  if (await req.scope!.count<TenantUser>('users', { role: key })) throw conflict('ROLE_IN_USE', 'Roli mají přiřazení uživatelé');
  await col.roles().deleteOne({ tenantId: req.tenant!._id, key });
  await audit(req.actor!, 'role.deleted', { tenantId: req.tenant!._id, target: key, ip: req.ip });
  res.json({ ok: true });
});

// ---------------------------------------------------------------- konfigurace rozhraní

/** Položky hlavní navigace firemního rozhraní a co je pro ně potřeba. */
export const MENU_ITEMS: { id: string; label: string; perm?: string; module?: string }[] = [
  { id: 'home', label: 'Domů' },
  { id: 'projects', label: 'Stavby', perm: 'projects:view' },
  { id: 'planning', label: 'Plánování', perm: 'planning:view' },
  { id: 'employees', label: 'Zaměstnanci', perm: 'employees:view' },
  { id: 'attendance', label: 'Docházka', perm: 'attendance:view|attendance:create' },
  { id: 'materials', label: 'Materiál', perm: 'materials:view|materials:create' },
  { id: 'expenses', label: 'Výdaje', perm: 'expenses:view|expenses:create' },
  { id: 'finance', label: 'Finance', perm: 'finance:view|invoices:view' },
  { id: 'statistics', label: 'Statistiky', perm: 'statistics:view' },
  { id: 'offers', label: 'Produkty a nabídky', module: 'partner_offers' },
  { id: 'support', label: 'Podpora' },
  { id: 'subscription', label: 'Předplatné', perm: 'settings:view' },
  { id: 'settings', label: 'Nastavení', perm: 'settings:view' },
];

export const COMPANY_WIDGETS = ['projects', 'people', 'tasks', 'deadlines', 'materials', 'expenses', 'revenue', 'approvals', 'alerts'] as const;

export const DEFAULT_COMPANY_CONFIG: CompanyConfig = {
  menu: MENU_ITEMS.map((m) => ({ id: m.id })),
  defaultScreen: 'home',
  dashboard: [
    { id: 'projects', size: 'M' },
    { id: 'people', size: 'M' },
    { id: 'tasks', size: 'M' },
    { id: 'deadlines', size: 'M' },
    { id: 'approvals', size: 'S' },
    { id: 'expenses', size: 'S' },
    { id: 'materials', size: 'S' },
    { id: 'revenue', size: 'M' },
    { id: 'alerts', size: 'M' },
  ],
  shortcuts: [],
};

/**
 * Navigace pro konkrétního uživatele: pořadí a viditelnost z konfigurace firmy,
 * ale jen položky, na které má oprávnění a jejichž modul je povolen
 * (přizpůsobení nemůže odemknout nepovolený modul).
 */
export function navFor(req: Request, cfg: CompanyConfig) {
  const allowed = (m: (typeof MENU_ITEMS)[number]) => (!m.perm || m.perm.split('|').some((x) => can(req, x))) && (!m.module || req.effectiveModules!.includes(m.module as never));
  const known = new Map(MENU_ITEMS.map((m) => [m.id, m]));
  const ordered = [...cfg.menu.filter((m) => known.has(m.id)), ...MENU_ITEMS.filter((m) => !cfg.menu.some((c) => c.id === m.id)).map((m) => ({ id: m.id, hidden: false }))];
  return ordered.filter((m) => !m.hidden && allowed(known.get(m.id)!)).map((m) => ({ id: m.id, label: known.get(m.id)!.label }));
}

export function companyConfig(req: Request): CompanyConfig {
  return { ...DEFAULT_COMPANY_CONFIG, ...(req.tenant!.companyConfig ?? {}) };
}

teamRouter.get('/config', async (req, res) => {
  const t = req.tenant!;
  res.json({
    branding: t.branding,
    config: companyConfig(req),
    menuItems: MENU_ITEMS.map((m) => ({ ...m, available: (!m.perm || m.perm.split('|').some((x) => can(req, x))) && (!m.module || req.effectiveModules!.includes(m.module as never)) })),
    widgets: COMPANY_WIDGETS,
  });
});

teamRouter.put('/config', requirePerm('settings:update'), async (req, res) => {
  const ids = MENU_ITEMS.map((m) => m.id) as [string, ...string[]];
  const b = parse(
    z.object({
      branding: z.object({ displayName: z.string().trim().min(1).max(120), logoUrl: z.url().optional().or(z.literal('')), primaryColor: zColor, accentColor: zColor }).optional(),
      menu: z.array(z.object({ id: z.enum(ids), hidden: z.boolean().optional() })).max(ids.length).optional(),
      defaultScreen: z.enum(ids).optional(),
      dashboard: z.array(z.object({ id: z.enum(COMPANY_WIDGETS), size: z.enum(['S', 'M', 'L']), hidden: z.boolean().optional() })).max(COMPANY_WIDGETS.length).optional(),
      shortcuts: z.array(z.string().max(40)).max(8).optional(),
      workdayHours: z.number().min(1).max(16).optional(),
    }),
    req.body,
  );
  if (b.menu?.some((m) => m.id === 'home' && m.hidden)) throw badRequest('HOME_REQUIRED', 'Domovskou obrazovku nelze skrýt');
  const set: Record<string, unknown> = { updatedAt: new Date() };
  const cfg = companyConfig(req);
  if (b.menu) set['companyConfig.menu'] = b.menu;
  else set['companyConfig.menu'] = cfg.menu;
  set['companyConfig.defaultScreen'] = b.defaultScreen ?? cfg.defaultScreen;
  set['companyConfig.dashboard'] = b.dashboard ?? cfg.dashboard;
  set['companyConfig.shortcuts'] = b.shortcuts ?? cfg.shortcuts;
  set['companyConfig.workdayHours'] = b.workdayHours ?? cfg.workdayHours ?? 8;
  if (b.branding) set.branding = { ...b.branding, logoUrl: b.branding.logoUrl || undefined };
  await col.tenants().updateOne({ _id: req.tenant!._id }, { $set: set });
  await audit(req.actor!, 'company.config_updated', { tenantId: req.tenant!._id, ip: req.ip, detail: b });
  res.json({ ok: true });
});

teamRouter.get('/permissions', (req, res) => {
  res.json({ permissions: effectivePermissions(req), modules: req.effectiveModules, projectScope: req.user!.role === 'owner' ? 'all' : req.role!.projectScope });
});

// ---------------------------------------------------------------- veřejné přijetí pozvánky

export const invitationRouter = Router();

async function findInvitation(raw: { token?: string; code?: string }) {
  const secret = raw.token ?? (raw.code ? raw.code.toUpperCase().replace(/[^A-Z0-9]/g, '') : '');
  if (!secret) return null;
  const inv = await col.invitations().findOne({ tokenHash: tokenHash(`inv:${secret}`) });
  if (!inv || inv.usedAt || inv.revokedAt || inv.expiresAt <= new Date()) return null;
  const tenant = await col.tenants().findOne({ _id: inv.tenantId });
  if (!tenant || tenant.status !== 'active') return null;
  const user = await col.users().findOne({ _id: inv.userId, tenantId: inv.tenantId, active: true });
  if (!user || user.passwordHash) return null;
  return { inv, tenant, user };
}

const zInviteRef = z.object({ token: z.string().max(100).optional(), code: z.string().max(20).optional() });

invitationRouter.post('/verify', async (req, res) => {
  const found = await findInvitation(parse(zInviteRef, req.body));
  if (!found) throw badRequest('INVALID_INVITATION', 'Pozvánka je neplatná, vypršela nebo již byla použita');
  res.json({ companyName: found.tenant.branding.displayName, firstName: found.user.firstName, lastName: found.user.lastName, email: found.user.email ?? null, needsEmail: !found.user.email });
});

invitationRouter.post('/accept', async (req, res) => {
  const b = parse(zInviteRef.extend({ email: zEmail, password: zPassword }), req.body);
  const found = await findInvitation(b);
  if (!found) throw badRequest('INVALID_INVITATION', 'Pozvánka je neplatná, vypršela nebo již byla použita');
  const { inv, user, tenant } = found;
  if (user.email && user.email !== b.email) throw badRequest('EMAIL_MISMATCH', 'E-mail neodpovídá pozvánce');
  if (!user.email && (await col.users().findOne({ email: b.email }))) throw conflict('EMAIL_IN_USE', 'Tento e-mail už používá jiný účet');
  // Jednorázové použití: atomický přechod pozvánky na použitou.
  const claimed = await col.invitations().findOneAndUpdate({ _id: inv._id, usedAt: null, revokedAt: null }, { $set: { usedAt: new Date() } });
  if (!claimed) throw badRequest('INVALID_INVITATION', 'Pozvánka již byla použita');
  await col.users().updateOne({ _id: user._id, tenantId: tenant._id }, { $set: { email: b.email, passwordHash: await hashPassword(b.password), passwordChangedAt: new Date(), lastLoginAt: new Date(), updatedAt: new Date() } });
  await audit({ kind: 'user', id: user._id!.toHexString(), email: b.email, tenantId: tenant._id }, 'employee.invite_accepted', { tenantId: tenant._id, ip: req.ip, detail: { channel: inv.channel } });
  await createSession(res, req, 'user', user._id!, { tenantId: tenant._id });
  res.status(201).json({ companyName: tenant.branding.displayName });
});
