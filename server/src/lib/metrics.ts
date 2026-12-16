import type { NextFunction, Request, Response } from 'express';
import type { ObjectId } from './docstore.js';
import { getDb } from '../db.js';

/**
 * Technický monitoring: počty požadavků, chybovost a doby odezvy po minutách
 * (posledních 120 minut v paměti procesu) + chyby ukládané do systemEvents.
 */
interface Bucket { minute: number; count: number; err4: number; err5: number; totalMs: number; durations: number[]; tenants5xx: Record<string, number> }
const buckets = new Map<number, Bucket>();
const KEEP = 120;
export const startedAt = new Date();

function bucket(now = Date.now()) {
  const minute = Math.floor(now / 60_000);
  let b = buckets.get(minute);
  if (!b) {
    b = { minute, count: 0, err4: 0, err5: 0, totalMs: 0, durations: [], tenants5xx: {} };
    buckets.set(minute, b);
    for (const k of buckets.keys()) if (k < minute - KEEP) buckets.delete(k);
  }
  return b;
}

export function metricsMiddleware(req: Request, res: Response, next: NextFunction) {
  // SSE streamy běží dlouho – do latence a chybovosti se nezapočítávají.
  if (!req.path.startsWith('/api/') || req.path.endsWith('/stream')) return next();
  const t0 = process.hrtime.bigint();
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    const b = bucket();
    b.count++;
    b.totalMs += ms;
    if (b.durations.length < 5000) b.durations.push(ms);
    if (res.statusCode >= 500) {
      b.err5++;
      const tid = req.tenant?._id;
      if (tid) b.tenants5xx[tid] = (b.tenants5xx[tid] ?? 0) + 1;
    } else if (res.statusCode >= 400) b.err4++;
  });
  next();
}

const pct = (arr: number[], p: number) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};

export function metricsSummary(minutes = 60, now = Date.now()) {
  const cur = Math.floor(now / 60_000);
  const series: { minute: string; count: number; errors: number; avgMs: number }[] = [];
  let count = 0, err4 = 0, err5 = 0, totalMs = 0;
  const all: number[] = [];
  const tenants: Record<string, number> = {};
  for (let m = cur - minutes + 1; m <= cur; m++) {
    const b = buckets.get(m);
    series.push({ minute: new Date(m * 60_000).toISOString(), count: b?.count ?? 0, errors: b?.err5 ?? 0, avgMs: b && b.count ? Math.round(b.totalMs / b.count) : 0 });
    if (!b) continue;
    count += b.count; err4 += b.err4; err5 += b.err5; totalMs += b.totalMs; all.push(...b.durations);
    for (const [t, n] of Object.entries(b.tenants5xx)) tenants[t] = (tenants[t] ?? 0) + n;
  }
  return {
    count, err4, err5,
    errorRate: count ? Math.round((err5 / count) * 10000) / 100 : 0,
    avgMs: count ? Math.round(totalMs / count) : 0,
    p95Ms: Math.round(pct(all, 95)),
    series,
    tenants5xx: Object.entries(tenants).map(([tenantId, n]) => ({ tenantId, n })).sort((a, b) => b.n - a.n),
  };
}

export interface SystemEvent { _id?: ObjectId; type: 'error' | 'alert' | 'outage' | 'recovered' | 'deploy' | 'backup' | 'restore' | 'maintenance'; message: string; tenantId?: string | null; path?: string | null; detail?: unknown; key?: string; at: Date }

export function systemEvents() {
  return getDb().collection<SystemEvent>('systemEvents');
}

/** Záznam systémové události; selhání zápisu nesmí shodit požadavek. */
export async function recordEvent(e: Omit<SystemEvent, 'at'>) {
  try {
    if (e.key) await systemEvents().updateOne({ key: e.key }, { $setOnInsert: { ...e, at: new Date() } }, { upsert: true });
    else await systemEvents().insertOne({ ...e, at: new Date() });
  } catch { /* monitoring je best-effort */ }
}

/** Jen pro testy. */
export function resetMetrics() {
  buckets.clear();
}
