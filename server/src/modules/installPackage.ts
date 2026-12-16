import { createRequire } from 'node:module';
import path from 'node:path';
import { Router } from 'express';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { z } from 'zod';
import { config } from '../config.js';
import { col } from '../db.js';
import { audit } from '../lib/audit.js';
import { tokenHash } from '../lib/crypto.js';
import { badRequest } from '../lib/errors.js';
import { parse } from '../lib/validate.js';
import { requireAdmin } from '../middleware/auth.js';
import { sendTemplate } from '../lib/mailer.js';
import { activationUrl, fmtDate, getTenantOr404, normalizeLicenseKey, sendActivationInstructions, tenantVars } from '../services/tenantService.js';

const require = createRequire(import.meta.url);
const FONT_DIR = path.join(path.dirname(require.resolve('dejavu-fonts-ttf/package.json')), 'ttf');

const QR_OPTS = { margin: 1, color: { dark: '#18232E', light: '#FFFFFF' } };

/** Veřejný a stabilní QR kód pro stažení zaměstnanecké aplikace (není vázán na platbu ani licenci). */
export const publicQrRouter = Router();
publicQrRouter.get('/employee-app.svg', async (_req, res) => {
  res.type('image/svg+xml').set('Cache-Control', 'public, max-age=86400');
  res.send(await QRCode.toString(config.employeeAppUrl, { ...QR_OPTS, type: 'svg' }));
});
publicQrRouter.get('/employee-app.png', async (_req, res) => {
  res.type('image/png').set('Cache-Control', 'public, max-age=86400');
  res.send(await QRCode.toBuffer(config.employeeAppUrl, { ...QR_OPTS, width: 512 }));
});

export const installPackageRouter = Router({ mergeParams: true });
installPackageRouter.use(requireAdmin());

/**
 * Aktivační klíč se v databázi neuchovává, proto jej musí poslat klient
 * (bezprostředně po vytvoření licence). Ověří se proti hashi platné licence.
 */
async function resolveKey(tenantId: string, rawKey: string) {
  const key = normalizeLicenseKey(rawKey);
  const lic = key ? await col.licenses().findOne({ keyHash: tokenHash(key), tenantId, status: 'issued' }) : null;
  if (!lic) throw badRequest('INVALID_LICENSE', 'Klíč neodpovídá platné nevyužité licenci tohoto pronájmu');
  return { key, licenseId: lic._id };
}

installPackageRouter.post('/qr', async (req, res) => {
  const tenantId = (req.params as Record<string, string>).id;
  const { key } = parse(z.object({ key: z.string().max(100) }), req.body);
  const r = await resolveKey(tenantId, key);
  const url = activationUrl(r.key);
  res.json({
    activationUrl: url,
    activationQr: await QRCode.toDataURL(url, { ...QR_OPTS, width: 320 }),
    employeeAppUrl: config.employeeAppUrl,
    employeeAppQr: await QRCode.toDataURL(config.employeeAppUrl, { ...QR_OPTS, width: 320 }),
    companyUrl: `${config.appUrl}/firma`,
  });
});

/** Krok 6 průvodce: odeslání uvítacího e-mailu a aktivačních instrukcí zákazníkovi. */
installPackageRouter.post('/send', async (req, res) => {
  const tenantId = (req.params as Record<string, string>).id;
  const { key } = parse(z.object({ key: z.string().max(100) }), req.body);
  const tenant = await getTenantOr404(tenantId);
  const r = await resolveKey(tenantId, key);
  const welcome = await sendTemplate('tenant_created', tenant.email, await tenantVars(tenant), { tenantId });
  const instructions = await sendActivationInstructions(tenant, { licenseId: r.licenseId, key: r.key, activationUrl: activationUrl(r.key) });
  await audit(req.actor!, 'install_package.sent', { tenantId, target: r.licenseId, ip: req.ip, detail: { welcome: welcome.status, instructions: instructions.status } });
  res.json({ to: tenant.email, tenant_created: welcome.status, activation_instructions: instructions.status });
});

installPackageRouter.post('/pdf', async (req, res) => {
  const tenantId = (req.params as Record<string, string>).id;
  const { key } = parse(z.object({ key: z.string().max(100) }), req.body);
  const tenant = await getTenantOr404(tenantId);
  const { key: normKey, licenseId } = await resolveKey(tenantId, key);
  const sub = await col.subscriptions().findOne({ tenantId });
  const url = activationUrl(normKey);
  const [actQr, appQr] = await Promise.all([QRCode.toBuffer(url, { ...QR_OPTS, width: 400 }), QRCode.toBuffer(config.employeeAppUrl, { ...QR_OPTS, width: 400 })]);
  await audit(req.actor!, 'install_package.generated', { tenantId, target: licenseId, ip: req.ip });

  const doc = new PDFDocument({ size: 'A4', margin: 56, info: { Title: `Instalační návod – ${tenant.companyName}`, Author: 'Řemeslníci' } });
  doc.registerFont('regular', path.join(FONT_DIR, 'DejaVuSans.ttf'));
  doc.registerFont('bold', path.join(FONT_DIR, 'DejaVuSans-Bold.ttf'));
  doc.registerFont('mono', path.join(FONT_DIR, 'DejaVuSansMono.ttf'));
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="instalace-${tenantId}.pdf"`);
  res.setHeader('Cache-Control', 'no-store');
  doc.pipe(res);

  const ink = '#18232E';
  const copper = '#B76B45';
  const grey = '#333A40';
  doc.rect(0, 0, doc.page.width, 6).fill(copper);
  doc.fillColor(grey).font('mono').fontSize(9).text('ŘEMESLNÍCI · INSTALAČNÍ BALÍČEK', 56, 40, { characterSpacing: 1.5 });
  doc.moveDown(0.8).fillColor(ink).font('bold').fontSize(24).text(tenant.companyName);
  doc.font('regular').fontSize(10).fillColor(grey).text(`ID pronájmu ${tenant._id} · Licence ${licenseId} · Platnost do ${fmtDate(sub?.expiresAt)}`);
  doc.moveTo(56, doc.y + 12).lineTo(doc.page.width - 56, doc.y + 12).lineWidth(0.5).strokeColor('#DCDDD8').stroke();
  doc.moveDown(1.6);

  const section = (n: string, title: string) => {
    doc.moveDown(0.6).font('mono').fontSize(9).fillColor(copper).text(n, { continued: true, characterSpacing: 1 }).font('bold').fontSize(13).fillColor(ink).text(`  ${title}`, { characterSpacing: 0 });
    doc.moveDown(0.3).font('regular').fontSize(10.5).fillColor(grey);
  };

  section('01', 'Aktivace firemního prostředí');
  doc.text('Majitel firmy otevře aktivační odkaz (nebo naskenuje QR kód), zadá aktivační klíč, potvrdí ověřovací kód zaslaný na e-mail ' + tenant.email + ' a vytvoří si majitelský účet s heslem.');
  doc.moveDown(0.6).font('bold').fillColor(ink).text('Aktivační klíč (jednorázový):');
  doc.font('mono').fontSize(14).fillColor(ink).text(normKey);
  doc.font('regular').fontSize(9).fillColor(grey).text('Klíč lze použít pouze jednou. Uchovejte jej v bezpečí a nepředávejte zaměstnancům.');
  const qrY = doc.y + 14;
  doc.image(actQr, 56, qrY, { width: 130 });
  doc.image(appQr, 330, qrY, { width: 130 });
  doc.font('bold').fontSize(9).fillColor(ink).text('Aktivace (soukromé)', 56, qrY + 136).text('Zaměstnanecká aplikace (veřejné)', 330, qrY + 136);
  doc.font('regular').fontSize(8).fillColor(grey).text(`${config.appUrl}/aktivace`, 56, qrY + 150, { width: 220 }).text(config.employeeAppUrl, 330, qrY + 150, { width: 220 });
  doc.x = 56;
  doc.y = qrY + 180;

  section('02', 'Odkazy');
  doc.text(`Firemní rozhraní: ${config.appUrl}/firma`);
  doc.text(`Zaměstnanecká aplikace: ${config.employeeAppUrl}`);

  section('03', 'Zaměstnanci');
  doc.text('Zaměstnanci si stáhnou společnou aplikaci přes veřejný QR kód. Do firmy je přizve majitel osobní pozvánkou (e-mail nebo časově omezený kód). Aktivační klíč majitele se pro zaměstnance nepoužívá.');

  section('04', 'Podpora');
  doc.text('V případě potíží kontaktujte provozovatele platformy. Data firmy jsou oddělena od ostatních zákazníků a chráněna na úrovni serveru.');

  doc.font('regular').fontSize(8).fillColor(grey).text(`Vygenerováno ${new Date().toLocaleString('cs-CZ', { timeZone: 'Europe/Prague' })}`, 56, doc.page.height - 70);
  doc.end();
});
