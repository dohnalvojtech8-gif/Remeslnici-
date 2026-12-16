import type { NextFunction, Request, Response } from 'express';
import { ObjectId } from '../lib/docstore.js';
import { config } from '../config.js';
import { col, tenantScope } from '../db.js';
import { randomToken, tokenHash } from '../lib/crypto.js';
import { badRequest, forbidden, unauthorized } from '../lib/errors.js';
import type { Actor, Admin, ModuleKey, Role, Session, Tenant, TenantUser } from '../types.js';
import { getRole } from '../lib/permissions.js';
import { effectiveModules } from '../services/featureFlags.js';

export const ADMIN_COOKIE = 'rm_admin';
export const USER_COOKIE = 'rm_user';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      admin?: Admin & { _id: ObjectId };
      user?: TenantUser & { _id: ObjectId };
      tenant?: Tenant;
      scope?: ReturnType<typeof tenantScope>;
      session?: Session & { _id: ObjectId };
      actor?: Actor;
      role?: Role;
      effectiveModules?: ModuleKey[];
    }
  }
}

export async function createSession(
  res: Response,
  req: Request,
  kind: 'admin' | 'user',
  subjectId: ObjectId,
  opts: { tenantId?: string; mfaPending?: boolean } = {},
) {
  const token = randomToken(32);
  const ttlMs = opts.mfaPending ? 10 * 60 * 1000 : config.sessionTtlHours * 3600 * 1000;
  const session: Session = {
    tokenHash: tokenHash(token),
    kind,
    subjectId,
    tenantId: opts.tenantId,
    mfaPending: !!opts.mfaPending,
    createdAt: new Date(),
    expiresAt: new Date(Date.now() + ttlMs),
    ip: req.ip,
    userAgent: req.get('user-agent')?.slice(0, 300),
  };
  await col.sessions().insertOne(session);
  res.cookie(kind === 'admin' ? ADMIN_COOKIE : USER_COOKIE, token, {
    httpOnly: true,
    sameSite: 'strict',
    secure: config.cookieSecure,
    path: '/api',
    maxAge: ttlMs,
  });
  return session;
}

export async function destroySession(req: Request, res: Response, kind: 'admin' | 'user') {
  const name = kind === 'admin' ? ADMIN_COOKIE : USER_COOKIE;
  const token = req.cookies?.[name];
  if (token) await col.sessions().deleteOne({ tokenHash: tokenHash(token) });
  res.clearCookie(name, { path: '/api' });
}

async function loadSession(req: Request, kind: 'admin' | 'user') {
  const token = req.cookies?.[kind === 'admin' ? ADMIN_COOKIE : USER_COOKIE];
  if (!token || typeof token !== 'string') return null;
  const s = await col.sessions().findOne({ tokenHash: tokenHash(token), kind, expiresAt: { $gt: new Date() } });
  return s as (Session & { _id: ObjectId }) | null;
}

/** Session administrátora, která ještě čeká na druhý faktor. */
export async function requireAdminMfaPending(req: Request, _res: Response, next: NextFunction) {
  const s = await loadSession(req, 'admin');
  if (!s || !s.mfaPending) throw unauthorized();
  req.session = s;
  next();
}

/**
 * Přihlášený administrátor platformy. Pokud je vyžadováno 2FA a administrátor
 * jej nemá nastavené, smí volat pouze endpointy pro nastavení 2FA (allowWithout2fa).
 */
export function requireAdmin(opts: { allowWithout2fa?: boolean; role?: Admin['role'] } = {}) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    const s = await loadSession(req, 'admin');
    if (!s || s.mfaPending) throw unauthorized();
    const admin = await col.admins().findOne({ _id: s.subjectId, active: true });
    if (!admin) throw unauthorized();
    if (config.requireAdmin2fa && !admin.totpEnabled && !opts.allowWithout2fa) {
      throw forbidden('MFA_SETUP_REQUIRED', 'Nejprve nastavte dvoufaktorové ověření');
    }
    if (opts.role && admin.role !== opts.role) throw forbidden('ROLE', 'Akce vyžaduje roli ' + opts.role);
    req.session = s;
    req.admin = admin as Admin & { _id: ObjectId };
    req.actor = { kind: 'admin', id: admin._id!.toHexString(), email: admin.email };
    next();
  };
}

/**
 * Přihlášený uživatel firmy. tenantId se bere VÝHRADNĚ ze serverové session,
 * nikdy z požadavku. Přístup je povolen jen pro aktivní pronájem.
 */
export async function requireTenantUser(req: Request, _res: Response, next: NextFunction) {
  const s = await loadSession(req, 'user');
  if (!s || !s.tenantId) throw unauthorized();
  const user = await col.users().findOne({ _id: s.subjectId, tenantId: s.tenantId, active: true });
  if (!user) throw unauthorized();
  const tenant = await col.tenants().findOne({ _id: s.tenantId });
  if (!tenant) throw unauthorized();
  if (tenant.status !== 'active') {
    throw forbidden(`TENANT_${tenant.status.toUpperCase()}`, tenantBlockedMessage(tenant.status));
  }
  req.session = s;
  req.user = user as TenantUser & { _id: ObjectId };
  req.tenant = tenant;
  req.scope = tenantScope(tenant._id);
  const role = await getRole(tenant._id, user.role);
  if (!role) throw forbidden('ROLE_MISSING', 'Uživatel nemá platnou roli');
  req.role = role;
  req.effectiveModules = await effectiveModules(tenant);
  req.actor = { kind: 'user', id: user._id!.toHexString(), email: user.email ?? '', tenantId: tenant._id };
  next();
}

export function tenantBlockedMessage(status: Tenant['status']): string {
  switch (status) {
    case 'suspended':
      return 'Pronájem je pozastaven. Kontaktujte provozovatele platformy.';
    case 'expired':
      return 'Předplatné vypršelo. Kontaktujte provozovatele platformy.';
    case 'pending_activation':
      return 'Pronájem ještě nebyl aktivován.';
    case 'terminated':
      return 'Pronájem byl ukončen.';
    default:
      return 'Přístup není povolen.';
  }
}

export function oid(id: string): ObjectId {
  if (typeof id !== 'string' || !ObjectId.isValid(id) || id.length !== 24) throw badRequest('INVALID_ID', 'Neplatné ID');
  return new ObjectId(id);
}
