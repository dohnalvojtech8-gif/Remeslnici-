import crypto from 'node:crypto';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { EJSON } from 'bson';
import { ObjectId, type Document } from '../lib/docstore.js';
import { getClient, getDb, TENANT_COLLECTIONS } from '../db.js';
import { decryptBuffer, encryptBuffer } from '../lib/crypto.js';
import { recordEvent } from '../lib/metrics.js';
import { storage } from '../lib/storage.js';

/**
 * Zálohy databáze: všechny kolekce → EJSON → gzip → AES-256-GCM → objektové úložiště.
 * Ověření záloh obnovou do dočasné databáze a porovnáním počtů (QA bod 13),
 * obnova dat jedné firmy z vybrané zálohy.
 */
const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

/** Kolekce, které se nezálohují (krátkodobá data). */
const SKIP = new Set(['sessions', 'activationChallenges', 'passwordResets', 'backups']);

export interface BackupRecord {
  _id?: ObjectId;
  key: string;
  sizeBytes: number;
  sha256: string;
  counts: Record<string, number>;
  createdAt: Date;
  createdBy: string;
  verifiedAt?: Date | null;
  verifyResult?: { ok: boolean; mismatches: string[] } | null;
}
export const backupsCol = () => getDb().collection<BackupRecord>('backups');

export async function createBackup(by: string) {
  const db = getDb();
  const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name).filter((n) => !SKIP.has(n) && !n.startsWith('system.')).sort();
  const data: Record<string, Document[]> = {};
  const counts: Record<string, number> = {};
  for (const n of names) {
    data[n] = await db.collection(n).find({}).toArray();
    counts[n] = data[n].length;
  }
  const raw = Buffer.from(EJSON.stringify({ version: 1, createdAt: new Date(), collections: data }, { relaxed: false }));
  const enc = encryptBuffer(await gzip(raw));
  const key = `_backups/${new Date().toISOString().replace(/[:.]/g, '-')}.ejson.gz.enc`;
  await storage().put(key, enc, 'application/octet-stream');
  const rec: BackupRecord = { key, sizeBytes: enc.length, sha256: crypto.createHash('sha256').update(enc).digest('hex'), counts, createdAt: new Date(), createdBy: by, verifiedAt: null, verifyResult: null };
  const r = await backupsCol().insertOne(rec);
  await recordEvent({ type: 'backup', message: `Záloha vytvořena (${Object.values(counts).reduce((s, n) => s + n, 0)} záznamů)` });
  return { ...rec, _id: r.insertedId };
}

async function readBackup(rec: BackupRecord): Promise<Record<string, Document[]>> {
  const enc = await storage().get(rec.key);
  if (crypto.createHash('sha256').update(enc).digest('hex') !== rec.sha256) throw new Error('Kontrolní součet zálohy nesouhlasí – soubor je poškozený');
  const parsed = EJSON.parse((await gunzip(decryptBuffer(enc))).toString('utf8'), { relaxed: false }) as { collections: Record<string, Document[]> };
  return parsed.collections;
}

/** Ověří zálohu skutečnou obnovou do dočasné databáze; dočasnou DB pak smaže. */
export async function verifyBackup(id: ObjectId) {
  const rec = await backupsCol().findOne({ _id: id });
  if (!rec) throw new Error('Záloha nenalezena');
  const data = await readBackup(rec);
  const client = getClient();
  const tmp = client.db(`restore_check_${Date.now()}`);
  const mismatches: string[] = [];
  try {
    for (const [name, docs] of Object.entries(data)) {
      if (docs.length) await tmp.collection(name).insertMany(docs, { ordered: false });
      const n = await tmp.collection(name).countDocuments();
      if (n !== rec.counts[name]) mismatches.push(`${name}: ${n} ≠ ${rec.counts[name]}`);
    }
    for (const name of Object.keys(rec.counts)) if (!(name in data)) mismatches.push(`${name}: chybí`);
  } finally {
    await tmp.dropDatabase().catch(() => null);
  }
  const result = { ok: mismatches.length === 0, mismatches };
  await backupsCol().updateOne({ _id: id }, { $set: { verifiedAt: new Date(), verifyResult: result } });
  await recordEvent({ type: 'restore', message: `Ověření zálohy ${result.ok ? 'proběhlo úspěšně' : 'selhalo'}`, detail: result });
  return result;
}

/**
 * Obnova dat jedné firmy ze zálohy: smaže aktuální data firmy ve firemních
 * kolekcích a vloží stav ze zálohy (včetně záznamu pronájmu a předplatného).
 */
export async function restoreTenant(id: ObjectId, tenantId: string) {
  const rec = await backupsCol().findOne({ _id: id });
  if (!rec) throw new Error('Záloha nenalezena');
  const data = await readBackup(rec);
  const db = getDb();
  const current = await db.collection('tenants').findOne({ _id: tenantId } as Document);
  if (current?.purgedAt) throw new Error('Data této firmy byla smazána po uplynutí retence – obnova ze zálohy není povolena');
  const tenantDoc = (data.tenants ?? []).find((t) => t._id === tenantId);
  if (!tenantDoc) throw new Error('Firma v této záloze neexistuje');
  const restored: Record<string, number> = {};
  for (const name of [...TENANT_COLLECTIONS, 'subscriptionHistory', 'licenses', 'activationEvents']) {
    const docs = (data[name] ?? []).filter((d) => d.tenantId === tenantId);
    await db.collection(name).deleteMany({ tenantId });
    if (docs.length) await db.collection(name).insertMany(docs, { ordered: false });
    restored[name] = docs.length;
  }
  await db.collection('tenants').replaceOne({ _id: tenantId } as Document, tenantDoc, { upsert: true });
  await db.collection('sessions').deleteMany({ tenantId });
  await recordEvent({ type: 'restore', message: `Obnova firmy ${tenantId} ze zálohy ${rec.createdAt.toISOString()}`, tenantId });
  return restored;
}

/** Denní záloha (plánovač) + uchování posledních `keep` záloh. */
export async function scheduledBackup(now = new Date(), keep = 14) {
  const day = now.toISOString().slice(0, 10);
  const last = await backupsCol().find({}).sort({ createdAt: -1 }).limit(1).next();
  if (last && last.createdAt.toISOString().slice(0, 10) === day) return null;
  const rec = await createBackup('system');
  const old = await backupsCol().find({}).sort({ createdAt: -1 }).skip(keep).toArray();
  for (const o of old) {
    await storage().delete(o.key).catch(() => null);
    await backupsCol().deleteOne({ _id: o._id });
  }
  return rec;
}
