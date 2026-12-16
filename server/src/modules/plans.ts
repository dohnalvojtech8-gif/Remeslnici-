import { Router } from 'express';
import { z } from 'zod';
import { col } from '../db.js';
import { audit } from '../lib/audit.js';
import { conflict, notFound } from '../lib/errors.js';
import { parse, slugify, zMoney, zSlug } from '../lib/validate.js';
import { oid, requireAdmin } from '../middleware/auth.js';
import { MODULES } from '../types.js';

export const zLimits = z.object({
  employees: z.number().int().min(1).max(100000),
  projects: z.number().int().min(0).max(1000000),
  storageMb: z.number().int().min(0).max(10_000_000),
});

const zPlan = z.object({
  // Kód je nepovinný: když chybí, vytvoří se z názvu; zadaný se tiše upraví.
  code: zSlug.optional(),
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(500).optional(),
  monthlyPrice: zMoney,
  yearlyPrice: zMoney,
  modules: z.array(z.enum(MODULES)).default([]),
  limits: zLimits,
  active: z.boolean().default(true),
});

export const plansRouter = Router();
plansRouter.use(requireAdmin());

plansRouter.get('/', async (_req, res) => {
  const plans = await col.plans().find().sort({ monthlyPrice: 1 }).toArray();
  const counts = await col.subscriptions().aggregate<{ _id: string; n: number }>([{ $group: { _id: '$planCode', n: { $sum: 1 } } }]).toArray();
  const byCode = Object.fromEntries(counts.map((c) => [c._id, c.n]));
  res.json({ items: plans.map((p) => ({ ...p, tenantCount: byCode[p.code] ?? 0 })), modules: MODULES });
});

plansRouter.post('/', async (req, res) => {
  const parsed = parse(zPlan, req.body);
  let code = parsed.code || slugify(parsed.name) || 'tarif';
  // Kolize kódu: připojí se číslo (light, light-2, …) místo chyby.
  for (let i = 2; await col.plans().findOne({ code }); i++) code = `${(parsed.code || slugify(parsed.name) || 'tarif').slice(0, 26)}-${i}`;
  const body = { ...parsed, code };
  if (await col.plans().findOne({ code: body.code })) throw conflict('PLAN_EXISTS', 'Tarif s tímto kódem již existuje');
  const now = new Date();
  const { insertedId } = await col.plans().insertOne({ ...body, currency: 'CZK', createdAt: now, updatedAt: now });
  await audit(req.actor!, 'plan.created', { target: body.code, ip: req.ip, detail: body });
  res.status(201).json(await col.plans().findOne({ _id: insertedId }));
});

/** Úprava tarifu nemění ceny stávajících předplatných – ty mají vlastní (individuální) ceník. */
plansRouter.put('/:id', async (req, res) => {
  const id = oid(req.params.id as string);
  const body = parse(zPlan.omit({ code: true }), req.body);
  const r = await col.plans().findOneAndUpdate({ _id: id }, { $set: { ...body, updatedAt: new Date() } }, { returnDocument: 'after' });
  if (!r) throw notFound();
  await audit(req.actor!, 'plan.updated', { target: r.code, ip: req.ip, detail: body });
  res.json(r);
});
