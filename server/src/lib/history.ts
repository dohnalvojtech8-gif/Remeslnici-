import { DuplicateKeyError } from './docstore.js';
import { col } from '../db.js';
import { sha256 } from './crypto.js';
import type { Actor, SubscriptionEventType, SubscriptionHistoryEntry } from '../types.js';

const GENESIS = '0'.repeat(64);

/** JSON se seřazenými klíči – nezávislé na pořadí klíčů v úložišti (JSONB). */
function stable(v: unknown): unknown {
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === 'object' && typeof (v as { toHexString?: unknown }).toHexString !== 'function') {
    return Object.fromEntries(Object.keys(v).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => [k, stable((v as Record<string, unknown>)[k])]));
  }
  return v;
}

function canonical(entry: Omit<SubscriptionHistoryEntry, '_id' | 'hash'>): string {
  return JSON.stringify(stable({
    tenantId: entry.tenantId,
    seq: entry.seq,
    type: entry.type,
    at: entry.at.toISOString(),
    actor: entry.actor,
    data: entry.data,
    note: entry.note ?? null,
    prevHash: entry.prevHash,
  }));
}

/**
 * Neměnná historie předplatného: každý záznam nese pořadové číslo a hash
 * předchozího záznamu (hash chain). Unikátní index (tenantId, seq) brání
 * přepsání či vložení záznamu „doprostřed“. Úprava/mazání není v API vůbec.
 */
export async function appendHistory(
  tenantId: string,
  type: SubscriptionEventType,
  actor: Actor,
  data: Record<string, unknown> = {},
  note?: string,
): Promise<SubscriptionHistoryEntry> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const last = await col.subscriptionHistory().find({ tenantId }).sort({ seq: -1 }).limit(1).next();
    const base = {
      tenantId,
      seq: (last?.seq ?? 0) + 1,
      type,
      at: new Date(),
      actor,
      data: JSON.parse(JSON.stringify(data)) as Record<string, unknown>,
      note,
      prevHash: last?.hash ?? GENESIS,
    };
    const entry: SubscriptionHistoryEntry = { ...base, hash: sha256(canonical(base)) };
    try {
      await col.subscriptionHistory().insertOne(entry);
      return entry;
    } catch (e) {
      if (e instanceof DuplicateKeyError && e.code === 11000) continue; // souběžný zápis – zkusit znovu
      throw e;
    }
  }
  throw new Error('Nepodařilo se zapsat historii předplatného');
}

/** Ověří integritu řetězce historie pro daného tenanta. */
export async function verifyHistory(tenantId: string): Promise<{ valid: boolean; brokenAtSeq?: number; count: number }> {
  const entries = await col.subscriptionHistory().find({ tenantId }).sort({ seq: 1 }).toArray();
  let prev = GENESIS;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const { _id, hash, ...rest } = e;
    void _id;
    if (e.seq !== i + 1 || e.prevHash !== prev || sha256(canonical(rest)) !== hash) {
      return { valid: false, brokenAtSeq: e.seq, count: entries.length };
    }
    prev = hash;
  }
  return { valid: true, count: entries.length };
}
