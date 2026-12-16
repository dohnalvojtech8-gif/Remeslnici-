import crypto from 'node:crypto';
import { col } from '../db.js';
import { MODULES, type ModuleKey, type Tenant } from '../types.js';

export interface FeatureFlag {
  _id: ModuleKey;
  /** on = zapnuto pro všechny (dle tarifu/konfigurace), off = globálně vypnuto, rollout = postupné nasazení. */
  state: 'on' | 'off' | 'rollout';
  rolloutPercent: number;
  /** Omezení na tarify (kódy). Prázdné = bez omezení. */
  plans: string[];
  /** Individuální výjimky: true = zapnuto, false = vypnuto pro konkrétní firmu. */
  overrides: Record<string, boolean>;
  updatedAt: Date;
  updatedBy: string;
}

export function flagsCol() {
  return col.tenants().db.collection<FeatureFlag>('featureFlags');
}

/** Deterministické zařazení firmy do postupného nasazení (stabilní mezi požadavky). */
export function rolloutBucket(tenantId: string, flag: string): number {
  return crypto.createHash('sha256').update(`${flag}:${tenantId}`).digest().readUInt16BE(0) % 100;
}

export function evaluateFlag(flag: FeatureFlag | undefined, tenant: Pick<Tenant, '_id' | 'modules'>, planCode: string | null): boolean {
  const module = (flag?._id ?? '') as ModuleKey;
  if (flag && tenant._id in (flag.overrides ?? {})) return flag.overrides[tenant._id];
  if (flag && !tenant.modules.includes(module)) return false;
  if (!flag) return true;
  if (flag.state === 'off') return false;
  if (flag.plans?.length && (!planCode || !flag.plans.includes(planCode))) return false;
  if (flag.state === 'rollout') return rolloutBucket(tenant._id, flag._id) < flag.rolloutPercent;
  return true;
}

/**
 * Efektivně povolené moduly firmy = konfigurace pronájmu (SUPERADMIN, omezená tarifem)
 * vyhodnocená přes funkční přepínače. Vypnutý modul je nedostupný i přes přímé API.
 */
export async function effectiveModules(tenant: Pick<Tenant, '_id' | 'modules'>): Promise<ModuleKey[]> {
  const [flags, sub] = await Promise.all([flagsCol().find().toArray(), col.subscriptions().findOne({ tenantId: tenant._id }, { projection: { planCode: 1 } })]);
  const byId = new Map(flags.map((f) => [f._id, f]));
  return MODULES.filter((m) => {
    const f = byId.get(m);
    if (!f) return tenant.modules.includes(m);
    return evaluateFlag(f, tenant, sub?.planCode ?? null);
  });
}
