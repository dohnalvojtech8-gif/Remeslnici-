import crypto from 'node:crypto';

function env(name: string, fallback?: string): string {
  const v = process.env[name];
  if (v === undefined || v === '') {
    if (fallback !== undefined) return fallback;
    throw new Error(`Chybí povinná proměnná prostředí ${name}`);
  }
  return v;
}

const isProd = process.env.NODE_ENV === 'production';
const isTest = process.env.NODE_ENV === 'test' || process.env.VITEST === 'true';

function secret(name: string): string {
  const v = process.env[name];
  if (v && v.length >= 32) return v;
  if (isProd) throw new Error(`${name} musí být nastaven (min. 32 znaků) v produkci`);
  // Vývoj/test: náhodný tajný klíč pro tento běh procesu.
  return crypto.randomBytes(32).toString('hex');
}

export const config = {
  isProd,
  isTest,
  port: Number(env('PORT', '4000')),
  mongoUrl: env('MONGO_URL', 'mongodb://127.0.0.1:27017'),
  mongoDb: env('MONGO_DB', 'remeslnici'),
  /** Veřejná URL webu (SUPERADMIN, firemní rozhraní, aktivace). */
  appUrl: env('APP_URL', 'http://localhost:5173'),
  /** Veřejná URL společné zaměstnanecké aplikace (stabilní, veřejný QR kód). */
  employeeAppUrl: env('EMPLOYEE_APP_URL', 'http://localhost:5173/app'),
  /** Pepper pro HMAC hash aktivačních klíčů a jednorázových tokenů. */
  tokenPepper: secret('TOKEN_PEPPER'),
  /** Klíč pro šifrování TOTP tajemství (AES-256-GCM). */
  encryptionKey: secret('ENCRYPTION_KEY'),
  sessionTtlHours: Number(env('SESSION_TTL_HOURS', '12')),
  requireAdmin2fa: env('REQUIRE_ADMIN_2FA', 'true') === 'true',
  cookieSecure: env('COOKIE_SECURE', isProd ? 'true' : 'false') === 'true',
  trustProxy: env('TRUST_PROXY', 'false') === 'true',
  mail: {
    /** smtp = skutečné odesílání; log = pouze záznam do emailLog (vývoj). */
    transport: env('MAIL_TRANSPORT', isProd ? 'smtp' : 'log') as 'smtp' | 'log',
    from: env('MAIL_FROM', 'Řemeslníci <noreply@localhost>'),
    smtpHost: process.env.SMTP_HOST ?? '',
    smtpPort: Number(process.env.SMTP_PORT ?? '587'),
    smtpUser: process.env.SMTP_USER ?? '',
    smtpPass: process.env.SMTP_PASS ?? '',
    smtpSecure: process.env.SMTP_SECURE === 'true',
  },
  /** Interval kontroly expirací a upomínek (ms). 0 = vypnuto. */
  schedulerIntervalMs: Number(env('SCHEDULER_INTERVAL_MS', isTest ? '0' : String(15 * 60 * 1000))),
  retentionDays: Number(env('RETENTION_DAYS', '90')),
};
