import crypto from 'node:crypto';
import fs from 'node:fs';

// Volitelný soubor .env (v aktuální složce nebo o úroveň výš) – proměnné prostředí mají přednost.
if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
  for (const f of ['.env', '../.env']) {
    if (fs.existsSync(f)) {
      try { process.loadEnvFile(f); } catch { /* neplatný .env ignorujeme */ }
      break;
    }
  }
}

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
  databaseUrl: env('DATABASE_URL', 'postgres://postgres@127.0.0.1:5432/postgres'),
  dbSchema: env('DB_SCHEMA', 'app'),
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
  storage: {
    driver: env('STORAGE_DRIVER', 'local') as 'local' | 's3',
    localDir: env('STORAGE_DIR', isTest ? `/tmp/remeslnici-test-${process.pid}` : './data/files'),
    s3Bucket: process.env.S3_BUCKET ?? '',
    s3Region: process.env.S3_REGION ?? 'eu-central-1',
    s3Endpoint: process.env.S3_ENDPOINT ?? '',
    s3AccessKey: process.env.S3_ACCESS_KEY ?? '',
    s3SecretKey: process.env.S3_SECRET_KEY ?? '',
    maxFileMb: Number(env('MAX_FILE_MB', '15')),
  },
  /** Volitelný klíč pro AI zpracování (přepis hlasu, čtení účtenek). Bez něj se použije ruční zadání. */
  ai: {
    anthropicKey: process.env.ANTHROPIC_API_KEY ?? '',
    model: env('AI_MODEL', 'claude-opus-5-5'),
  },
};
