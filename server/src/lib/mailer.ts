import nodemailer, { type Transporter } from 'nodemailer';
import { DuplicateKeyError, type ObjectId } from './docstore.js';
import { config } from '../config.js';
import { col } from '../db.js';
import { renderEmail, type Vars } from './emailRender.js';
import { TEMPLATE_DEFAULTS, TEMPLATE_META } from './templateDefaults.js';
import type { EmailLogEntry, EmailTemplate, TemplateKey } from '../types.js';

let transporter: Transporter | null = null;
function getTransport(): Transporter | null {
  if (config.mail.transport !== 'smtp') return null;
  transporter ??= nodemailer.createTransport({
    host: config.mail.smtpHost,
    port: config.mail.smtpPort,
    secure: config.mail.smtpSecure,
    auth: config.mail.smtpUser ? { user: config.mail.smtpUser, pass: config.mail.smtpPass } : undefined,
  });
  return transporter;
}

export async function getActiveTemplate(key: TemplateKey): Promise<Pick<EmailTemplate, 'subject' | 'body' | 'primaryColor' | 'logoUrl'>> {
  const t = await col.emailTemplates().findOne({ key, active: true });
  if (t) return t;
  return { ...TEMPLATE_DEFAULTS[key], primaryColor: '#B76B45' };
}

export interface SendResult {
  status: EmailLogEntry['status'];
  error?: string;
  duplicate?: boolean;
  logId?: ObjectId;
}

/**
 * Odešle e-mail a zaznamená jej do emailLog. Pokud je zadán idempotencyKey,
 * e-mail se odešle nejvýše jednou (unikátní index nad emailLog.idempotencyKey).
 */
export async function sendEmail(opts: {
  to: string;
  subject: string;
  html: string;
  text: string;
  templateKey?: string;
  tenantId?: string | null;
  category: EmailLogEntry['category'];
  idempotencyKey?: string;
  bulkJobId?: ObjectId | null;
}): Promise<SendResult> {
  const entry: EmailLogEntry = {
    idempotencyKey: opts.idempotencyKey,
    to: opts.to,
    subject: opts.subject,
    templateKey: opts.templateKey,
    tenantId: opts.tenantId ?? null,
    category: opts.category,
    status: 'pending',
    bulkJobId: opts.bulkJobId ?? null,
    at: new Date(),
  };
  if (!opts.idempotencyKey) delete entry.idempotencyKey;
  let logId: ObjectId;
  try {
    logId = (await col.emailLog().insertOne(entry)).insertedId;
  } catch (e) {
    if (e instanceof DuplicateKeyError && e.code === 11000) return { status: 'skipped', duplicate: true };
    throw e;
  }
  const t = getTransport();
  try {
    if (t) {
      await t.sendMail({ from: config.mail.from, to: opts.to, subject: opts.subject, html: opts.html, text: opts.text });
      await col.emailLog().updateOne({ _id: logId }, { $set: { status: 'sent' } });
      return { status: 'sent', logId };
    }
    // Vývojový transport: e-mail se neodesílá, obsah se uloží do logu ke kontrole.
    await col.emailLog().updateOne({ _id: logId }, { $set: { status: 'logged', html: opts.html, text: opts.text } });
    return { status: 'logged', logId };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    await col.emailLog().updateOne({ _id: logId }, { $set: { status: 'failed', error } });
    return { status: 'failed', error, logId };
  }
}

export async function sendTemplate(
  key: TemplateKey,
  to: string,
  vars: Vars,
  opts: { tenantId?: string | null; idempotencyKey?: string; bulkJobId?: ObjectId | null; category?: EmailLogEntry['category'] } = {},
): Promise<SendResult> {
  const tpl = await getActiveTemplate(key);
  const rendered = renderEmail({ subject: tpl.subject, body: tpl.body, vars, primaryColor: tpl.primaryColor, logoUrl: tpl.logoUrl });
  return sendEmail({
    to,
    ...rendered,
    templateKey: key,
    tenantId: opts.tenantId,
    category: opts.category ?? TEMPLATE_META[key].category,
    idempotencyKey: opts.idempotencyKey,
    bulkJobId: opts.bulkJobId,
  });
}

/** Výchozí šablony se založí při startu, pokud v databázi chybí. */
export async function ensureDefaultTemplates() {
  const now = new Date();
  for (const key of Object.keys(TEMPLATE_DEFAULTS) as TemplateKey[]) {
    await col.emailTemplates().updateOne(
      { key, variant: 'výchozí' },
      {
        $setOnInsert: {
          key,
          variant: 'výchozí',
          name: TEMPLATE_META[key].name,
          ...TEMPLATE_DEFAULTS[key],
          primaryColor: '#B76B45',
          active: true,
          version: 1,
          updatedAt: now,
          updatedBy: 'system',
        },
      },
      { upsert: true },
    );
  }
}
