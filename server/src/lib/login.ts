import type { Request } from 'express';
import type { Collection, ObjectId } from './docstore.js';
import * as OTPAuth from 'otpauth';
import { col } from '../db.js';
import { decrypt, getDummyHash, verifyPassword } from './crypto.js';
import { HttpError } from './errors.js';

export const MAX_FAILED = 5;
export const LOCK_MINUTES = 15;

interface Lockable {
  _id?: ObjectId;
  email?: string | null;
  passwordHash?: string | null;
  failedLogins: number;
  lockedUntil?: Date | null;
  active: boolean;
  tenantId?: string;
}

/**
 * Ověření hesla s ochranou proti brute-force: po MAX_FAILED neúspěšných
 * pokusech je účet dočasně uzamčen. Neexistující účet trvá stejně dlouho.
 */
export async function checkCredentials<T extends Lockable>(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  collection: Collection<any>,
  kind: 'admin' | 'user',
  email: string,
  password: string,
  req: Request,
): Promise<T & { _id: ObjectId }> {
  const account = (await collection.findOne({ email } as never)) as (T & { _id: ObjectId }) | null;
  const logEvent = (success: boolean, reason?: string) =>
    col.loginEvents().insertOne({
      kind,
      subjectId: account?._id ?? null,
      tenantId: account?.tenantId ?? null,
      email,
      success,
      reason,
      ip: req.ip,
      userAgent: req.get('user-agent')?.slice(0, 300),
      at: new Date(),
    });
  const invalid = new HttpError(401, 'INVALID_CREDENTIALS', 'Neplatný e-mail nebo heslo');

  if (!account) {
    await verifyPassword(password, await getDummyHash());
    await logEvent(false, 'unknown_account');
    throw invalid;
  }
  if (account.lockedUntil && account.lockedUntil > new Date()) {
    await logEvent(false, 'locked');
    throw new HttpError(423, 'ACCOUNT_LOCKED', `Účet je dočasně uzamčen kvůli opakovaným neúspěšným pokusům. Zkuste to za ${LOCK_MINUTES} minut.`);
  }
  const ok = account.passwordHash ? await verifyPassword(password, account.passwordHash) : (await verifyPassword(password, await getDummyHash()), false);
  if (!ok || !account.active) {
    const failed = (account.failedLogins ?? 0) + 1;
    const update: Record<string, unknown> = { failedLogins: failed };
    if (failed >= MAX_FAILED) {
      update.lockedUntil = new Date(Date.now() + LOCK_MINUTES * 60 * 1000);
      update.failedLogins = 0;
    }
    await collection.updateOne({ _id: account._id } as never, { $set: update } as never);
    await logEvent(false, !account.active ? 'inactive' : failed >= MAX_FAILED ? 'locked_now' : 'bad_password');
    throw invalid;
  }
  await collection.updateOne({ _id: account._id } as never, { $set: { failedLogins: 0, lockedUntil: null } } as never);
  return account;
}

export async function recordLoginSuccess(kind: 'admin' | 'user', account: { _id: ObjectId; email?: string | null; tenantId?: string }, req: Request) {
  await col.loginEvents().insertOne({
    kind,
    subjectId: account._id,
    tenantId: account.tenantId ?? null,
    email: account.email ?? '',
    success: true,
    ip: req.ip,
    userAgent: req.get('user-agent')?.slice(0, 300),
    at: new Date(),
  });
}

export function buildTotp(secretBase32: string, label: string) {
  return new OTPAuth.TOTP({
    issuer: 'Řemeslníci SUPERADMIN',
    label,
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secretBase32),
  });
}

/**
 * Ověří TOTP kód; vrací časový krok, který byl použit (pro ochranu
 * proti opakovanému použití stejného kódu), nebo null.
 */
export function verifyTotp(secretEnc: string, label: string, code: string, lastStep?: number | null): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const totp = buildTotp(decrypt(secretEnc), label);
  const delta = totp.validate({ token: code, window: 1 });
  if (delta === null) return null;
  const step = Math.floor(Date.now() / 1000 / 30) + delta;
  if (lastStep != null && step <= lastStep) return null;
  return step;
}
