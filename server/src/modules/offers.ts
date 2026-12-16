import { Router } from 'express';
import { ObjectId } from '../lib/docstore.js';
import { z } from 'zod';
import { getDb } from '../db.js';
import { audit } from '../lib/audit.js';
import { notFound } from '../lib/errors.js';
import { requireModule } from '../lib/permissions.js';
import { oidParam } from '../lib/projectAccess.js';
import { escapeRegex, parse, zDate } from '../lib/validate.js';
import { requireAdmin } from '../middleware/auth.js';
import type { PartnerOffer } from '../types.js';

/**
 * Etapa 6 – Produkty a nabídky (partnerské nabídky).
 * Zásada ze zadání: žádné reklamy na dashboardu, žádná vyskakovací okna ani
 * vnucené notifikace. Nabídky jsou jen v samostatné záložce, kterou uživatel
 * otevře sám, a každá komerční nabídka je zřetelně označená.
 */
export const adminOffersRouter = Router();
adminOffersRouter.use(requireAdmin());
export const companyOffersRouter = Router();

const offers = () => getDb().collection<PartnerOffer>('partnerOffers');
export const OFFER_CATEGORY: Record<PartnerOffer['category'], string> = { material: 'Stavební materiál', tools: 'Nářadí', equipment: 'Vybavení', safety: 'Ochranné pomůcky', services: 'Služby' };

const zOffer = z.object({
  title: z.string().trim().min(3).max(160),
  description: z.string().trim().max(2000).nullable().optional(),
  category: z.enum(['material', 'tools', 'equipment', 'safety', 'services']),
  supplier: z.string().trim().min(2).max(160),
  price: z.number().min(0).max(10_000_000).nullable().optional(),
  promoPrice: z.number().min(0).max(10_000_000).nullable().optional(),
  unit: z.string().trim().max(20).nullable().optional(),
  url: z.url({ protocol: /^https?$/ }).nullable().optional().or(z.literal('').transform(() => null)),
  imageUrl: z.url({ protocol: /^https$/ }).nullable().optional().or(z.literal('').transform(() => null)),
  regions: z.array(z.string().trim().min(2).max(60)).max(30).default([]),
  city: z.string().trim().max(80).nullable().optional(),
  validFrom: zDate.nullable().optional(),
  validTo: zDate.nullable().optional(),
  active: z.boolean().default(true),
  sponsored: z.boolean().default(true),
});

function publicOffer(o: PartnerOffer, admin = false) {
  const now = new Date();
  return {
    id: o._id!.toHexString(), title: o.title, description: o.description ?? null, category: o.category, categoryLabel: OFFER_CATEGORY[o.category],
    supplier: o.supplier, price: o.price ?? null, promoPrice: o.promoPrice ?? null, unit: o.unit ?? null, url: o.url ?? null, imageUrl: o.imageUrl ?? null,
    regions: o.regions, city: o.city ?? null, validFrom: o.validFrom ?? null, validTo: o.validTo ?? null, sponsored: o.sponsored,
    isPromo: o.promoPrice != null && (o.validTo == null || o.validTo >= now),
    ...(admin ? { active: o.active, clicks: o.clicks, createdAt: o.createdAt } : {}),
  };
}

// ---------------------------------------------------------------- SUPERADMIN

adminOffersRouter.get('/', async (_req, res) => {
  const list = await offers().find({}).sort({ createdAt: -1 }).limit(1000).toArray();
  res.json({ items: list.map((o) => publicOffer(o, true)) });
});

adminOffersRouter.post('/', async (req, res) => {
  const b = parse(zOffer, req.body);
  const now = new Date();
  const doc: PartnerOffer = { ...b, clicks: 0, createdBy: req.admin!.email, createdAt: now, updatedAt: now };
  const r = await offers().insertOne(doc);
  await audit(req.actor!, 'offer.created', { target: r.insertedId.toHexString(), ip: req.ip, detail: { title: b.title, supplier: b.supplier } });
  res.status(201).json(publicOffer({ ...doc, _id: r.insertedId }, true));
});

adminOffersRouter.patch('/:id', async (req, res) => {
  const b = parse(zOffer.partial(), req.body);
  const r = await offers().findOneAndUpdate({ _id: oidParam(req.params.id) }, { $set: { ...b, updatedAt: new Date() } }, { returnDocument: 'after' });
  if (!r) throw notFound('Nabídka nenalezena');
  await audit(req.actor!, 'offer.updated', { target: req.params.id as string, ip: req.ip, detail: b });
  res.json(publicOffer(r, true));
});

adminOffersRouter.delete('/:id', async (req, res) => {
  const r = await offers().deleteOne({ _id: oidParam(req.params.id) });
  if (!r.deletedCount) throw notFound('Nabídka nenalezena');
  await audit(req.actor!, 'offer.deleted', { target: req.params.id as string, ip: req.ip });
  res.status(204).end();
});

// ---------------------------------------------------------------- firma (záložka Produkty a nabídky)

companyOffersRouter.get('/offers', requireModule('partner_offers'), async (req, res) => {
  const q = parse(z.object({ category: z.enum(['material', 'tools', 'equipment', 'safety', 'services']).optional(), nearby: z.enum(['true']).optional(), promo: z.enum(['true']).optional(), search: z.string().trim().max(80).optional() }), req.query);
  const now = new Date();
  const city = req.tenant!.address.city;
  const f: Record<string, unknown> = {
    active: true,
    $and: [{ $or: [{ validFrom: null }, { validFrom: { $exists: false } }, { validFrom: { $lte: now } }] }, { $or: [{ validTo: null }, { validTo: { $exists: false } }, { validTo: { $gte: now } }] }],
  };
  if (q.category) f.category = q.category;
  if (q.promo) f.promoPrice = { $ne: null };
  const cityRx = new RegExp(`^${escapeRegex(city)}$`, 'i');
  if (q.nearby) (f.$and as unknown[]).push({ $or: [{ city: cityRx }, { regions: cityRx }] });
  if (q.search) {
    const rx = new RegExp(escapeRegex(q.search), 'i');
    (f.$and as unknown[]).push({ $or: [{ title: rx }, { supplier: rx }, { description: rx }] });
  }
  const list = await offers().find(f).sort({ promoPrice: -1, createdAt: -1 }).limit(300).toArray();
  res.json({ items: list.map((o) => ({ ...publicOffer(o), nearby: !!o.city && cityRx.test(o.city) })), city });
});

/** Proklik na nabídku: anonymně se zvýší jen počítadlo (bez údajů o uživateli). */
companyOffersRouter.post('/offers/:id/open', requireModule('partner_offers'), async (req, res) => {
  const o = await offers().findOneAndUpdate({ _id: new ObjectId(oidParam(req.params.id)), active: true }, { $inc: { clicks: 1 } }, { returnDocument: 'after' });
  if (!o) throw notFound('Nabídka nenalezena');
  res.json({ url: o.url ?? null });
});
