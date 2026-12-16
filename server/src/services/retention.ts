import { col, getDb, TENANT_COLLECTIONS } from '../db.js';
import { audit, systemActor } from '../lib/audit.js';
import { recordEvent } from '../lib/metrics.js';
import { storage } from '../lib/storage.js';
import type { Tenant } from '../types.js';

/**
 * Řízené smazání dat po uplynutí retence (sekce 3.2).
 * Ukončený pronájem si data drží `RETENTION_DAYS`; potom se smažou provozní data
 * firmy (uživatelé, stavby, docházka, soubory…), přihlášení, e-mailový log a osobní
 * kontaktní údaje. Zachovají se jen účetní a auditní záznamy provozovatele
 * (předplatné, platby, historie předplatného, licence, audit) – ty jsou anonymní
 * vůči zaměstnancům firmy a vyžaduje je zákon. Zálohy se rotují do 14 dnů.
 */
const KEEP = new Set(['subscriptions', 'payments']);

export async function purgeTenant(t: Tenant, now = new Date(), actor = systemActor) {
  const db = getDb();
  const deleted: Record<string, number> = {};
  // Nejdřív soubory v úložišti (jinak by po smazání záznamů nebylo jak je dohledat).
  const files = await db.collection('files').find({ tenantId: t._id }).project<{ key: string }>({ key: 1 }).toArray();
  let filesRemoved = 0;
  for (const f of files) {
    await storage().delete(f.key).then(() => filesRemoved++).catch(() => null);
  }
  for (const name of TENANT_COLLECTIONS) {
    if (KEEP.has(name)) continue;
    deleted[name] = (await db.collection(name).deleteMany({ tenantId: t._id })).deletedCount;
  }
  for (const name of ['sessions', 'loginEvents', 'emailLog', 'apiKeys']) deleted[name] = (await db.collection(name).deleteMany({ tenantId: t._id })).deletedCount;
  await col.tenants().updateOne({ _id: t._id }, {
    $set: {
      purgedAt: now, contactName: 'Smazáno po retenci', email: `smazano+${t._id.toLowerCase()}@invalid.local`, phone: '',
      branding: { displayName: t.companyName, primaryColor: t.branding.primaryColor, accentColor: t.branding.accentColor },
      companyConfig: null, billing: null, automations: null, marketingConsent: false, updatedAt: now,
    },
  });
  const total = Object.values(deleted).reduce((s, n) => s + n, 0);
  await audit(actor, 'tenant.purged', { tenantId: t._id, detail: { deleted, filesRemoved, retentionUntil: t.retentionUntil } });
  await recordEvent({ type: 'maintenance', message: `Data firmy ${t._id} smazána po uplynutí retence (${total} záznamů, ${filesRemoved} souborů)`, tenantId: t._id });
  return { deleted, filesRemoved };
}

/** Plánovač: smaže data všech ukončených pronájmů s uplynulou retencí. Idempotentní (purgedAt). */
export async function purgeExpiredTenants(now = new Date()) {
  const due = await col.tenants().find({ status: 'terminated', retentionUntil: { $ne: null, $lte: now }, $or: [{ purgedAt: null }, { purgedAt: { $exists: false } }] }).toArray();
  const out: { tenantId: string; records: number }[] = [];
  for (const t of due) {
    const r = await purgeTenant(t, now);
    out.push({ tenantId: t._id, records: Object.values(r.deleted).reduce((s, n) => s + n, 0) });
  }
  return out;
}
