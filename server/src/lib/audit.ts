import { col } from '../db.js';
import type { Actor } from '../types.js';

/**
 * Auditní záznam. Kolekce auditLogs je pouze pro zápis – aplikace nemá
 * žádnou operaci pro úpravu ani mazání auditních záznamů.
 */
export async function audit(
  actor: Actor,
  action: string,
  opts: { tenantId?: string | null; target?: string | null; ip?: string; detail?: Record<string, unknown> } = {},
) {
  await col.auditLogs().insertOne({
    at: new Date(),
    actor,
    action,
    tenantId: opts.tenantId ?? null,
    target: opts.target ?? null,
    ip: opts.ip,
    detail: opts.detail,
  });
}

export const systemActor: Actor = { kind: 'system', id: 'system' };
