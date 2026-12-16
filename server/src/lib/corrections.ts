import type { Request } from 'express';
import type { Correction } from '../types.js';

/** Záznam opravy: kdo, kdy, proč a jaké hodnoty se změnily (jen změněná pole). */
export function correction(req: Request, before: Record<string, unknown>, after: Record<string, unknown>, reason: string): Correction | null {
  const b: Record<string, unknown> = {};
  const a: Record<string, unknown> = {};
  for (const k of Object.keys(after)) {
    if (JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null)) {
      b[k] = before[k] ?? null;
      a[k] = after[k] ?? null;
    }
  }
  if (!Object.keys(a).length) return null;
  return { at: new Date(), by: req.user!._id.toHexString(), byName: `${req.user!.firstName} ${req.user!.lastName}`, reason, before: b, after: a };
}

export function publicCorrections(c: Correction[] = []) {
  return c.map((x) => ({ at: x.at, byName: x.byName, reason: x.reason, before: x.before, after: x.after }));
}
