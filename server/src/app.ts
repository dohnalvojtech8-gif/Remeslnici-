import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { config } from './config.js';
import { metricsMiddleware, recordEvent } from './lib/metrics.js';
import { getDb, isDbReady } from './db.js';
import { HttpError } from './lib/errors.js';
import { activationRouter } from './modules/activation.js';
import { adminAuthRouter } from './modules/adminAuth.js';
import { adminsRouter } from './modules/admins.js';
import { bulkRouter } from './modules/bulk.js';
import { companyRouter, userAuthRouter } from './modules/company.js';
import { companyDashboardRouter } from './modules/companyDashboard.js';
import { adminApiKeysRouter, integrationRouter } from './modules/integrations.js';
import { appVersion } from './services/release.js';
import { accountingRouter } from './modules/accounting.js';
import { maintenanceGuard, publicMaintenanceRouter, servicingRouter } from './modules/servicing.js';
import { invitationRouter, teamRouter } from './modules/companyTeam.js';
import { filesRouter } from './modules/files.js';
import { planningRouter } from './modules/planning.js';
import { projectsRouter } from './modules/projects.js';
import { attendanceRouter } from './modules/attendance.js';
import { expensesRouter } from './modules/expenses.js';
import { materialsRouter } from './modules/materials.js';
import { invoicesRouter } from './modules/invoices.js';
import { financeRouter } from './modules/finance.js';
import { worklogsRouter } from './modules/worklogs.js';
import { requireTenantUser } from './middleware/auth.js';
import { dashboardRouter } from './modules/dashboard.js';
import { emailTemplatesRouter } from './modules/emailTemplates.js';
import { installPackageRouter, publicQrRouter } from './modules/installPackage.js';
import { miscRouter } from './modules/misc.js';
import { platformRouter } from './modules/platform.js';
import { adminOffersRouter, companyOffersRouter } from './modules/offers.js';
import { automationsRouter } from './modules/automations.js';
import { adminSupportRouter, companySupportRouter } from './modules/support.js';
import { plansRouter } from './modules/plans.js';
import { tenantsRouter } from './modules/tenants.js';
import { adminPaymentsRouter, companyBillingRouter, paymentWebhookHandler } from './modules/billing.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);
  app.use(helmet());
  app.use(metricsMiddleware);
  // Notifikace platební brány: surové tělo kvůli ověření podpisu, bez CSRF hlavičky (ověřuje podpis).
  app.post('/api/v1/payments/webhook/:provider', express.raw({ type: '*/*', limit: '256kb' }), paymentWebhookHandler);
  // GoPay posílá notifikaci jako GET s ?id=…
  app.get('/api/v1/payments/webhook/:provider', paymentWebhookHandler);
  app.use(express.json({ limit: '200kb' }));
  app.use(cookieParser());

  // Ochrana proti CSRF: změnové požadavky musí nést vlastní hlavičku, kterou
  // cizí stránka bez CORS povolení neodešle (doplněk ke SameSite=Strict cookies).
  app.use('/api', (req, _res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('x-requested-with') !== 'remeslnici') {
      throw new HttpError(403, 'CSRF', 'Chybí ochranná hlavička požadavku');
    }
    next();
  });

  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: config.isTest ? 1000 : 30,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, res) => res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Příliš mnoho pokusů. Zkuste to později.' } }),
  });
  const apiLimiter = rateLimit({ windowMs: 60 * 1000, limit: config.isTest ? 10000 : 600, standardHeaders: 'draft-8', legacyHeaders: false });

  const v1 = express.Router();
  v1.use(apiLimiter);
  v1.get('/health', async (_req, res) => {
    if (!isDbReady()) return res.json({ status: 'no_database', db: 'not_configured', version: appVersion() });
    let db = 'ok';
    try {
      await getDb().command({ ping: 1 });
    } catch {
      db = 'error';
    }
    res.status(db === 'ok' ? 200 : 503).json({ status: db === 'ok' ? 'ok' : 'degraded', db, version: appVersion() });
  });

  v1.use((_req, _res, next) => {
    if (!isDbReady()) throw new HttpError(503, 'NO_DATABASE', 'Databáze zatím není připojená. Přihlášení a data budou fungovat po jejím nastavení.');
    next();
  });

  // SUPERADMIN
  v1.use('/admin/auth/login', authLimiter);
  v1.use('/admin/auth/password-reset', authLimiter);
  v1.use('/admin/auth', adminAuthRouter);
  v1.use('/admin/admins', adminsRouter);
  v1.use('/admin/plans', plansRouter);
  v1.use('/admin/tenants/:id/install-package', installPackageRouter);
  v1.use('/admin/tenants', tenantsRouter);
  v1.use('/admin/dashboard', dashboardRouter);
  v1.use('/admin/email-templates', emailTemplatesRouter);
  v1.use('/admin/bulk', bulkRouter);
  v1.use('/admin/support', adminSupportRouter);
  v1.use('/admin/offers', adminOffersRouter);
  v1.use('/admin/api-keys', adminApiKeysRouter);
  v1.use('/admin/payments', adminPaymentsRouter);
  v1.use('/admin', servicingRouter);
  v1.use('/admin', platformRouter);
  v1.use('/admin', miscRouter);

  // Veřejné
  v1.use('/activation', authLimiter, activationRouter);
  v1.use('/public/qr', publicQrRouter);
  v1.use('/public/maintenance', publicMaintenanceRouter);

  // Integrační API (API klíče, jen čtení)
  v1.use('/integration', integrationRouter);

  // Firemní rozhraní
  v1.use('/auth/login', authLimiter);
  v1.use('/auth/password-reset', authLimiter);
  v1.use('/auth', userAuthRouter);
  v1.use('/invitations', authLimiter, invitationRouter);
  v1.use('/company', requireTenantUser, maintenanceGuard, companyRouter, teamRouter, filesRouter, projectsRouter, planningRouter, attendanceRouter, materialsRouter, expensesRouter, worklogsRouter, invoicesRouter, financeRouter, companySupportRouter, companyOffersRouter, automationsRouter, companyDashboardRouter, accountingRouter, companyBillingRouter);

  app.use('/api/v1', v1);
  app.use('/api', (_req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Neznámý endpoint' } }));

  // Produkce: servírování sestaveného frontendu.
  const webDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist');
  if (fs.existsSync(webDist)) {
    // Service worker a manifest se nesmí dlouho cachovat, jinak by se aplikace neaktualizovala.
    app.get(['/sw.js', '/manifest.webmanifest'], (req, res, next) => {
      res.set('Cache-Control', 'no-cache');
      if (req.path === '/manifest.webmanifest') res.type('application/manifest+json');
      next();
    });
    app.use(express.static(webDist, { index: false, maxAge: '1h' }));
    app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(webDist, 'index.html')));
  }

  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    void _next;
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    }
    if (err && typeof err === 'object' && 'type' in err && (err as { type: string }).type === 'entity.parse.failed') {
      return res.status(400).json({ error: { code: 'INVALID_JSON', message: 'Neplatný JSON' } });
    }
    console.error(err);
    void recordEvent({ type: 'error', message: err instanceof Error ? err.message.slice(0, 500) : String(err).slice(0, 500), tenantId: req.tenant?._id ?? null, path: `${req.method} ${req.path}` });
    res.status(500).json({ error: { code: 'INTERNAL', message: 'Interní chyba serveru' } });
  });
  return app;
}
