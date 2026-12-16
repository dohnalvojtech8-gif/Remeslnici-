import { col } from '../db.js';
import { systemActor } from '../lib/audit.js';
import { sendTemplate } from '../lib/mailer.js';
import { addDays, markExpired, tenantVars } from './tenantService.js';

/** Výchozí intervaly: 14, 7, 3 dny před, v den expirace (0) a den po expiraci (-1). */
export const DEFAULT_OFFSETS = [14, 7, 3, 0, -1];

export async function getReminderSettings(): Promise<{ enabled: boolean; offsets: number[] }> {
  const s = await col.settings().findOne({ _id: 'reminders' });
  if (s && 'offsets' in s) return { enabled: s.enabled, offsets: s.offsets };
  return { enabled: true, offsets: DEFAULT_OFFSETS };
}

function dayDiff(from: Date, to: Date) {
  // Rozdíl v kalendářních dnech (UTC), záporný = po expiraci.
  const a = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate());
  const b = Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate());
  return Math.round((b - a) / 86400_000);
}

/**
 * 1) Označí vypršelé pronájmy (data se nemažou).
 * 2) Odešle upomínky expirace. Idempotence: klíč reminder:{tenant}:{offset}:{datum expirace}
 *    – stejnou upomínku nelze odeslat dvakrát ani při souběhu více instancí.
 */
export async function runScheduler(now = new Date()) {
  let expired = 0;
  let reminders = 0;
  let skippedDuplicates = 0;

  // Úklid krátkodobých záznamů (relace, aktivační výzvy, obnovy hesla) po vypršení.
  await Promise.all([
    col.sessions().deleteMany({ expiresAt: { $lte: now } }),
    col.activationChallenges().deleteMany({ expiresAt: { $lte: new Date(now.getTime() - 3600_000) } }),
    col.passwordResets().deleteMany({ expiresAt: { $lte: new Date(now.getTime() - 86_400_000) } }),
  ]);

  const expiredSubs = await col.subscriptions().find({ expiresAt: { $lte: now } }, { projection: { tenantId: 1 } }).toArray();
  for (const s of expiredSubs) if (await markExpired(s.tenantId, systemActor)) expired++;

  const settings = await getReminderSettings();
  if (settings.enabled) {
    const maxOffset = 120;
    const subs = await col.subscriptions().find({ expiresAt: { $gte: addDays(now, -61), $lte: addDays(now, maxOffset + 1) } }).toArray();
    const tenants = await col.tenants().find({ _id: { $in: subs.map((s) => s.tenantId) }, status: { $in: ['active', 'expired'] } }).toArray();
    const tm = new Map(tenants.map((t) => [t._id, t]));
    for (const s of subs) {
      const t = tm.get(s.tenantId);
      if (!t) continue;
      const offsets = t.reminderOffsets?.length ? t.reminderOffsets : settings.offsets;
      const daysLeft = dayDiff(now, s.expiresAt);
      if (!offsets.includes(daysLeft)) continue;
      const key = `reminder:${t._id}:${daysLeft}:${s.expiresAt.toISOString().slice(0, 10)}`;
      const r = await sendTemplate('expiration_reminder', t.email, { ...(await tenantVars(t, s)), daysLeft: Math.max(daysLeft, 0) }, { tenantId: t._id, idempotencyKey: key });
      if (r.duplicate) skippedDuplicates++;
      else reminders++;
    }
  }
  return { expired, reminders, skippedDuplicates, at: now };
}

let timer: NodeJS.Timeout | null = null;
export function startScheduler(intervalMs: number) {
  if (!intervalMs) return;
  const tick = () => {
    runScheduler().catch((e) => console.error('[scheduler]', e));
    import('../modules/platform.js').then((m) => m.runHealthCheck()).catch((e) => console.error('[health]', e));
    import('../modules/automations.js').then((m) => m.runAutomations()).catch((e) => console.error('[automations]', e));
    import('./payments.js').then((m) => m.runAutoRenewal()).catch((e) => console.error('[renewal]', e));
    import('./retention.js').then((m) => m.purgeExpiredTenants()).catch((e) => console.error('[retention]', e));
    import('./backup.js').then((m) => (process.env.BACKUP_SCHEDULE === 'off' ? null : m.scheduledBackup())).catch((e) => console.error('[backup]', e));
  };
  timer = setInterval(tick, intervalMs);
  setTimeout(tick, 5_000);
}
export function stopScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}
