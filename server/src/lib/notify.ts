import type { ObjectId } from './docstore.js';
import { config } from '../config.js';
import { col, tenantScope } from '../db.js';
import { sendTemplate } from './mailer.js';
import type { Notification, TenantUser } from '../types.js';

/**
 * Upozornění zaměstnancům: vždy záznam v aplikaci, volitelně e-mail
 * (pokud má uživatel e-mail a účet). Chyba e-mailu nesmí shodit operaci.
 */
export async function notify(
  tenantId: string,
  userIds: ObjectId[],
  n: { kind: string; title: string; message: string; link?: string | null },
  opts: { email?: boolean; exclude?: ObjectId } = {},
) {
  const scope = tenantScope(tenantId);
  const unique = [...new Map(userIds.filter((u) => !opts.exclude || !u.equals(opts.exclude)).map((u) => [u.toHexString(), u])).values()];
  if (!unique.length) return;
  const now = new Date();
  for (const userId of unique) {
    await scope.insertOne<Notification>('notifications', { tenantId, userId, ...n, link: n.link ?? null, readAt: null, createdAt: now });
  }
  if (opts.email === false) return;
  const [tenant, users] = await Promise.all([
    col.tenants().findOne({ _id: tenantId }),
    scope.find<TenantUser>('users', { _id: { $in: unique }, active: true, email: { $type: 'string' }, passwordHash: { $type: 'string' } }).toArray(),
  ]);
  for (const u of users) {
    try {
      await sendTemplate(
        'notification',
        u.email!,
        { companyName: tenant?.branding.displayName ?? tenant?.companyName ?? '', firstName: u.firstName, title: n.title, message: n.message, linkUrl: `${config.appUrl}${n.link ?? '/firma'}` },
        { tenantId },
      );
    } catch (e) {
      console.error('notify email failed', e);
    }
  }
}
