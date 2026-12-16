import { createApp } from './app.js';
import { config } from './config.js';
import { closeDb, connectDb } from './db.js';
import { ensureDefaultTemplates } from './lib/mailer.js';
import { recordDeployment } from './services/release.js';
import { startScheduler, stopScheduler } from './services/scheduler.js';

async function main() {
  await connectDb(config.mongoUrl, config.mongoDb);
  await ensureDefaultTemplates();
  await recordDeployment().catch((e) => console.error('[deploy]', e));
  const app = createApp();
  const server = app.listen(config.port, () => {
    console.log(`[api] Řemeslníci API běží na portu ${config.port} (mail: ${config.mail.transport})`);
  });
  startScheduler(config.schedulerIntervalMs);
  const shutdown = async () => {
    stopScheduler();
    server.close();
    await closeDb();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
