import { createApp } from './app.js';
import { config } from './config.js';
import { closeDb, col, connectDb } from './db.js';
import { hashPassword } from './lib/crypto.js';
import { ensureDefaultTemplates } from './lib/mailer.js';
import { recordDeployment } from './services/release.js';
import { startScheduler, stopScheduler } from './services/scheduler.js';

async function main() {
  // Bez nastavené databáze (produkce bez DATABASE_URL) běží jen web s upozorněním – API vrací 503.
  const dbConfigured = !config.isProd || !!process.env.DATABASE_URL;
  if (dbConfigured) {
    await connectDb(config.databaseUrl, config.dbSchema);
    await ensureDefaultTemplates();
    await bootstrapSuperadmin();
    await recordDeployment().catch((e) => console.error('[deploy]', e));
  } else {
    console.warn('[api] DATABASE_URL není nastaveno – aplikace běží bez databáze (jen ukázka rozhraní).');
  }
  const app = createApp();
  const server = app.listen(config.port, () => {
    console.log(`[api] Řemeslníci API běží na portu ${config.port} (mail: ${config.mail.transport})`);
  });
  if (dbConfigured) startScheduler(config.schedulerIntervalMs);
  const shutdown = async () => {
    stopScheduler();
    server.close();
    await closeDb();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

/**
 * První administrátor bez přístupu do shellu (např. Render free): pokud v databázi
 * není žádný administrátor a jsou nastavené SUPERADMIN_EMAIL + SUPERADMIN_PASSWORD,
 * založí se superadmin. Při prvním přihlášení je povinné nastavit 2FA.
 */
async function bootstrapSuperadmin() {
  const email = process.env.SUPERADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.SUPERADMIN_PASSWORD;
  if (!email || !password || password.length < 10) return;
  if (await col.admins().countDocuments({})) return;
  await col.admins().insertOne({ email, name: process.env.SUPERADMIN_NAME ?? email, role: 'superadmin', passwordHash: await hashPassword(password), totpEnabled: false, failedLogins: 0, active: true, createdAt: new Date() });
  console.log(`[api] Založen první superadmin ${email} (2FA se nastaví při prvním přihlášení).`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
