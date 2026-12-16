import { Router, type Request } from 'express';
import type { ObjectId } from '../lib/docstore.js';
import { z } from 'zod';
import type { tenantScope } from '../db.js';
import { audit } from '../lib/audit.js';
import { correction, publicCorrections } from '../lib/corrections.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { can, requireModule, requirePerm } from '../lib/permissions.js';
import { dayEnd, dayStart, getAccessibleProject, oidParam, projectFilter, userName } from '../lib/projectAccess.js';
import { escapeRegex, parse, zDate } from '../lib/validate.js';
import type { Material, MaterialMovement, MovementType, Project, TenantUser } from '../types.js';
import { csv } from './attendance.js';

/** Materiál: katalog, pohyby (nákup, dodání, spotřeba, vratka), přehled po stavbách. Modul „materials“. */
export const materialsRouter = Router();
materialsRouter.use(['/materials', '/material-movements'], requireModule('materials'));

export const MOVEMENT_LABEL: Record<MovementType, string> = { purchase: 'Nákup', delivery: 'Dodání na stavbu', consumption: 'Spotřeba', return: 'Vratka' };
const zClientId = z.string().regex(/^[A-Za-z0-9:_-]{8,80}$/);

// ---------------------------------------------------------------- katalog

const zMaterial = z.object({
  name: z.string().trim().min(1).max(120),
  unit: z.string().trim().min(1).max(20),
  sku: z.string().trim().max(60).nullable().optional(),
  price: z.number().min(0).max(10_000_000).nullable().optional(),
  minStock: z.number().min(0).max(10_000_000).nullable().optional(),
  active: z.boolean().optional(),
});

function publicMaterial(m: Material) {
  return { id: m._id!.toHexString(), name: m.name, unit: m.unit, sku: m.sku ?? null, price: m.price ?? null, minStock: m.minStock ?? null, active: m.active };
}

materialsRouter.get('/materials', requirePerm('materials:view'), async (req, res) => {
  const q = parse(z.object({ search: z.string().trim().max(80).optional(), all: z.enum(['true', 'false']).optional() }), req.query);
  const f: Record<string, unknown> = q.all === 'true' ? {} : { active: true };
  if (q.search) f.name = new RegExp(escapeRegex(q.search), 'i');
  const items = await req.scope!.find<Material>('materials', f).sort({ name: 1 }).limit(2000).toArray();
  res.json({ items: items.map(publicMaterial) });
});

/** Katalog pro výběr v aplikaci – i zaměstnanec bez materials:view potřebuje vybrat materiál. */
materialsRouter.get('/materials/options', requirePerm('materials:create'), async (req, res) => {
  const items = await req.scope!.find<Material>('materials', { active: true }).project<Material>({ name: 1, unit: 1 }).sort({ name: 1 }).limit(2000).toArray();
  res.json({ items: items.map((m) => ({ id: m._id!.toHexString(), name: m.name, unit: m.unit })) });
});

materialsRouter.post('/materials', requirePerm('materials:update'), async (req, res) => {
  const b = parse(zMaterial, req.body);
  if (await req.scope!.findOne<Material>('materials', { name: new RegExp(`^${escapeRegex(b.name)}$`, 'i'), unit: b.unit })) throw conflict('EXISTS', 'Materiál s tímto názvem a jednotkou už existuje');
  const now = new Date();
  const doc: Material = { tenantId: req.tenant!._id, ...b, active: b.active ?? true, createdAt: now, updatedAt: now };
  const r = await req.scope!.insertOne<Material>('materials', doc);
  await audit(req.actor!, 'material.created', { tenantId: req.tenant!._id, target: r.insertedId.toHexString(), ip: req.ip, detail: { name: b.name } });
  res.status(201).json(publicMaterial({ ...doc, _id: r.insertedId }));
});

materialsRouter.patch('/materials/:id', requirePerm('materials:update'), async (req, res) => {
  const m = await req.scope!.findOne<Material>('materials', { _id: oidParam(req.params.id) });
  if (!m) throw notFound('Materiál nenalezen');
  const b = parse(zMaterial.partial(), req.body);
  await req.scope!.updateOne<Material>('materials', { _id: m._id }, { $set: { ...b, updatedAt: new Date() } });
  await audit(req.actor!, 'material.updated', { tenantId: req.tenant!._id, target: m._id!.toHexString(), ip: req.ip, detail: b });
  res.json(publicMaterial({ ...m, ...b } as Material));
});

materialsRouter.delete('/materials/:id', requirePerm('materials:delete'), async (req, res) => {
  const m = await req.scope!.findOne<Material>('materials', { _id: oidParam(req.params.id) });
  if (!m) throw notFound('Materiál nenalezen');
  // S pohyby se materiál jen vyřadí z nabídky (historie zůstává).
  if (await req.scope!.count<MaterialMovement>('materialMovements', { materialId: m._id })) {
    await req.scope!.updateOne<Material>('materials', { _id: m._id }, { $set: { active: false, updatedAt: new Date() } });
    return res.json({ ok: true, deactivated: true });
  }
  await req.scope!.deleteOne<Material>('materials', { _id: m._id });
  await audit(req.actor!, 'material.deleted', { tenantId: req.tenant!._id, target: m._id!.toHexString(), ip: req.ip, detail: { name: m.name } });
  res.status(204).end();
});

// ---------------------------------------------------------------- pohyby

const zMovement = z.object({
  materialId: z.string().length(24),
  projectId: z.string().length(24).nullable().optional(),
  type: z.enum(['purchase', 'delivery', 'consumption', 'return']),
  qty: z.number().positive().max(10_000_000),
  unitPrice: z.number().min(0).max(10_000_000).nullable().optional(),
  date: zDate.optional(),
  note: z.string().trim().max(500).nullable().optional(),
  clientId: zClientId.optional(),
});

function publicMovement(m: MaterialMovement, ctx: { materials: Map<string, Material>; projects: Map<string, string>; users: Map<string, string> }) {
  const mat = ctx.materials.get(m.materialId.toHexString());
  return {
    id: m._id!.toHexString(),
    materialId: m.materialId.toHexString(),
    materialName: mat?.name ?? null,
    unit: mat?.unit ?? null,
    projectId: m.projectId?.toHexString() ?? null,
    projectName: m.projectId ? (ctx.projects.get(m.projectId.toHexString()) ?? null) : null,
    type: m.type,
    typeLabel: MOVEMENT_LABEL[m.type],
    qty: m.qty,
    unitPrice: m.unitPrice ?? null,
    total: m.unitPrice != null ? Math.round(m.qty * m.unitPrice * 100) / 100 : null,
    date: m.date,
    note: m.note ?? null,
    userId: m.userId.toHexString(),
    userName: ctx.users.get(m.userId.toHexString()) ?? null,
    source: m.source,
    voided: !!m.voidedAt,
    corrections: publicCorrections(m.corrections),
    createdAt: m.createdAt,
  };
}

async function context(req: Request, list: MaterialMovement[]) {
  const [materials, projects, users] = await Promise.all([
    req.scope!.find<Material>('materials', { _id: { $in: list.map((m) => m.materialId) } }).toArray(),
    req.scope!.find<Project>('projects', { _id: { $in: list.map((m) => m.projectId).filter(Boolean) as ObjectId[] } }).project<{ _id: ObjectId; name: string }>({ name: 1 }).toArray(),
    req.scope!.find<TenantUser>('users', { _id: { $in: list.map((m) => m.userId) } }).project<{ _id: ObjectId; firstName: string; lastName: string }>({ firstName: 1, lastName: 1 }).toArray(),
  ]);
  return {
    materials: new Map(materials.map((m) => [m._id!.toHexString(), m])),
    projects: new Map(projects.map((p) => [p._id.toHexString(), p.name])),
    users: new Map(users.map((u) => [u._id.toHexString(), userName(u)])),
  };
}

/**
 * Zápis pohybu materiálu. QA bod 7: stejný clientId (offline fronta, dvojklik,
 * opakované odeslání) vrátí již uložený pohyb – nikdy se nezapočítá dvakrát.
 */
export async function createMovement(req: Request, b: z.infer<typeof zMovement>, source: MaterialMovement['source'] = 'manual') {
  if (b.clientId) {
    const dup = await req.scope!.findOne<MaterialMovement>('materialMovements', { clientId: b.clientId });
    if (dup) return { movement: dup, duplicate: true };
  }
  const material = await req.scope!.findOne<Material>('materials', { _id: oidParam(b.materialId) });
  if (!material) throw badRequest('MATERIAL_NOT_FOUND', 'Materiál nenalezen');
  let projectId: ObjectId | null = null;
  if (b.projectId) {
    const p = await getAccessibleProject(req, b.projectId);
    if (p.status === 'cancelled') throw badRequest('CLOSED', 'Stavba je zrušená');
    projectId = p._id;
  } else if (!can(req, 'materials:update')) throw forbidden('PERMISSION', 'Pohyb na sklad bez stavby může zapsat jen správce materiálu');
  const now = new Date();
  const doc: MaterialMovement = {
    tenantId: req.tenant!._id,
    materialId: material._id!,
    projectId,
    type: b.type,
    qty: b.qty,
    unitPrice: b.unitPrice ?? (b.type === 'purchase' ? (material.price ?? null) : null),
    date: b.date ?? now,
    note: b.note ?? null,
    userId: req.user!._id,
    source,
    voidedAt: null,
    corrections: [],
    clientId: b.clientId ?? null,
    createdAt: now,
    updatedAt: now,
  };
  try {
    const r = await req.scope!.insertOne<MaterialMovement>('materialMovements', doc);
    return { movement: { ...doc, _id: r.insertedId }, duplicate: false };
  } catch (e) {
    // Souběžné odeslání stejného clientId – unikátní index rozhodne, vrátíme existující záznam.
    if ((e as { code?: number }).code === 11000 && b.clientId) {
      const dup = await req.scope!.findOne<MaterialMovement>('materialMovements', { clientId: b.clientId });
      if (dup) return { movement: dup, duplicate: true };
    }
    throw e;
  }
}

materialsRouter.post('/material-movements', requirePerm('materials:create'), async (req, res) => {
  const b = parse(zMovement, req.body);
  const r = await createMovement(req, b);
  if (!r.duplicate) await audit(req.actor!, 'material.movement', { tenantId: req.tenant!._id, target: r.movement._id!.toHexString(), ip: req.ip, detail: { projectId: b.projectId ?? null, type: b.type, qty: b.qty } });
  res.status(r.duplicate ? 200 : 201).json({ ...publicMovement(r.movement, await context(req, [r.movement])), duplicate: r.duplicate });
});

materialsRouter.get('/material-movements', async (req, res) => {
  const q = parse(z.object({ projectId: z.string().length(24).optional(), materialId: z.string().length(24).optional(), from: zDate.optional(), to: zDate.optional(), type: z.enum(['purchase', 'delivery', 'consumption', 'return']).optional(), mine: z.enum(['true']).optional() }), req.query);
  const f: Record<string, unknown> = {};
  if (!can(req, 'materials:view') || q.mine) f.userId = req.user!._id;
  if (q.projectId) f.projectId = (await getAccessibleProject(req, q.projectId))._id;
  else if (!f.userId) {
    const pf = await projectFilter(req);
    if (pf._id) f.$or = [{ projectId: pf._id }, { userId: req.user!._id }];
  }
  if (q.materialId) f.materialId = oidParam(q.materialId);
  if (q.type) f.type = q.type;
  if (q.from || q.to) f.date = { ...(q.from ? { $gte: dayStart(q.from) } : {}), ...(q.to ? { $lte: dayEnd(q.to) } : {}) };
  const list = await req.scope!.find<MaterialMovement>('materialMovements', f).sort({ date: -1, createdAt: -1 }).limit(2000).toArray();
  const ctx = await context(req, list);
  res.json({ items: list.map((m) => publicMovement(m, ctx)) });
});

/** Oprava pohybu s historií (autor v den zápisu, jinak materials:update). */
materialsRouter.patch('/material-movements/:id', async (req, res) => {
  const m = await req.scope!.findOne<MaterialMovement>('materialMovements', { _id: oidParam(req.params.id) });
  if (!m) throw notFound('Pohyb nenalezen');
  if (m.projectId) await getAccessibleProject(req, m.projectId.toHexString());
  const sameDay = m.createdAt.toISOString().slice(0, 10) === new Date().toISOString().slice(0, 10);
  if (!can(req, 'materials:update') && !(m.userId.equals(req.user!._id) && sameDay)) throw forbidden('PERMISSION', 'Pohyb může opravit jen autor v den zápisu nebo správce materiálu');
  if (m.voidedAt) throw badRequest('VOIDED', 'Stornovaný pohyb nelze upravit');
  const b = parse(z.object({ qty: z.number().positive().max(10_000_000).optional(), unitPrice: z.number().min(0).nullable().optional(), date: zDate.optional(), note: z.string().trim().max(500).nullable().optional(), type: z.enum(['purchase', 'delivery', 'consumption', 'return']).optional(), reason: z.string().trim().min(3).max(300) }), req.body);
  const { reason, ...after } = b;
  const c = correction(req, m as unknown as Record<string, unknown>, after, reason);
  if (c) {
    await req.scope!.updateOne<MaterialMovement>('materialMovements', { _id: m._id }, { $set: { ...after, updatedAt: new Date() }, $push: { corrections: c } });
    await audit(req.actor!, 'material.movement_corrected', { tenantId: req.tenant!._id, target: m._id!.toHexString(), ip: req.ip, detail: { projectId: m.projectId?.toHexString() ?? null, reason, before: c.before, after: c.after } });
  }
  const u = (await req.scope!.findOne<MaterialMovement>('materialMovements', { _id: m._id }))!;
  res.json(publicMovement(u, await context(req, [u])));
});

/** Storno – záznam zůstává v historii, do součtů se nezapočítává. */
materialsRouter.post('/material-movements/:id/void', async (req, res) => {
  const m = await req.scope!.findOne<MaterialMovement>('materialMovements', { _id: oidParam(req.params.id) });
  if (!m) throw notFound('Pohyb nenalezen');
  if (m.projectId) await getAccessibleProject(req, m.projectId.toHexString());
  const sameDay = m.createdAt.toISOString().slice(0, 10) === new Date().toISOString().slice(0, 10);
  if (!can(req, 'materials:delete') && !(m.userId.equals(req.user!._id) && sameDay)) throw forbidden('PERMISSION', 'Pohyb může stornovat jen autor v den zápisu nebo správce materiálu');
  const { reason } = parse(z.object({ reason: z.string().trim().min(3).max(300) }), req.body);
  if (m.voidedAt) return res.json({ ok: true });
  const c = { at: new Date(), by: req.user!._id.toHexString(), byName: userName(req.user!), reason, before: { voided: false }, after: { voided: true } };
  await req.scope!.updateOne<MaterialMovement>('materialMovements', { _id: m._id, voidedAt: null }, { $set: { voidedAt: new Date(), voidedBy: req.user!._id.toHexString(), updatedAt: new Date() }, $push: { corrections: c } });
  await audit(req.actor!, 'material.movement_voided', { tenantId: req.tenant!._id, target: m._id!.toHexString(), ip: req.ip, detail: { projectId: m.projectId?.toHexString() ?? null, reason } });
  res.json({ ok: true });
});

// ---------------------------------------------------------------- přehledy

/** Bilance materiálu na stavbě: dodáno, spotřebováno, vráceno, zbývá; porovnání s potřebou stavby. */
export async function projectMaterialSummary(req: Request, project: Project & { _id: ObjectId }) {
  const rows = await req.scope!
    .aggregate<{ _id: { m: ObjectId; t: MovementType }; qty: number; cost: number }>('materialMovements', [
      { $match: { projectId: project._id, voidedAt: null } },
      { $group: { _id: { m: '$materialId', t: '$type' }, qty: { $sum: '$qty' }, cost: { $sum: { $multiply: ['$qty', { $ifNull: ['$unitPrice', 0] }] } } } },
    ])
    .toArray();
  const ids = [...new Set(rows.map((r) => r._id.m.toHexString()))];
  const materials = await req.scope!.find<Material>('materials', { _id: { $in: ids.map(oidParam) } }).toArray();
  const by = new Map<string, { materialId: string; name: string; unit: string; delivered: number; consumed: number; returned: number; cost: number; price: number | null }>();
  for (const m of materials) by.set(m._id!.toHexString(), { materialId: m._id!.toHexString(), name: m.name, unit: m.unit, delivered: 0, consumed: 0, returned: 0, cost: 0, price: m.price ?? null });
  for (const r of rows) {
    const x = by.get(r._id.m.toHexString());
    if (!x) continue;
    if (r._id.t === 'purchase' || r._id.t === 'delivery') x.delivered += r.qty;
    if (r._id.t === 'consumption') x.consumed += r.qty;
    if (r._id.t === 'return') x.returned += r.qty;
    if (r._id.t === 'purchase') x.cost += r.cost;
  }
  const items = [...by.values()].map((x) => {
    const required = project.requiredMaterials.find((rm) => rm.name.toLowerCase() === x.name.toLowerCase() && rm.unit === x.unit)?.qty ?? null;
    // Náklad spotřeby: nákupní cena pohybů, jinak katalogová cena × spotřeba.
    const consumptionCost = x.cost || (x.price != null ? x.consumed * x.price : 0);
    return { ...x, balance: Math.round((x.delivered - x.consumed - x.returned) * 1000) / 1000, required, cost: Math.round(consumptionCost * 100) / 100 };
  });
  const missing = project.requiredMaterials.filter((rm) => !items.some((i) => i.name.toLowerCase() === rm.name.toLowerCase() && i.unit === rm.unit)).map((rm) => ({ name: rm.name, unit: rm.unit, required: rm.qty }));
  return { items: items.sort((a, b) => a.name.localeCompare(b.name, 'cs')), notStarted: missing, totalCost: Math.round(items.reduce((s, i) => s + i.cost, 0) * 100) / 100 };
}

materialsRouter.get('/materials/project/:id', requirePerm('materials:view'), async (req, res) => {
  const p = await getAccessibleProject(req, req.params.id);
  res.json(await projectMaterialSummary(req, p));
});

/** Skladová zásoba (pohyby bez stavby + dodávky/vratky) s upozorněním pod minimem. */
/** Stav skladu po materiálech (sdíleno s automatizacemi). */
export async function stockLevels(scope: ReturnType<typeof tenantScope>) {
  const rows = await scope
    .aggregate<{ _id: { m: ObjectId; t: MovementType; site: boolean }; qty: number }>('materialMovements', [
      { $match: { voidedAt: null } },
      { $group: { _id: { m: '$materialId', t: '$type', site: { $ne: ['$projectId', null] } }, qty: { $sum: '$qty' } } },
    ])
    .toArray();
  const stock = new Map<string, number>();
  for (const r of rows) {
    const k = r._id.m.toHexString();
    let d = 0;
    // Sklad: nákup bez stavby (+), dodání na stavbu (−), vratka ze stavby (+), spotřeba bez stavby (−).
    if (r._id.t === 'purchase' && !r._id.site) d = r.qty;
    if (r._id.t === 'delivery') d = -r.qty;
    if (r._id.t === 'return' && r._id.site) d = r.qty;
    if (r._id.t === 'consumption' && !r._id.site) d = -r.qty;
    stock.set(k, (stock.get(k) ?? 0) + d);
  }
  return stock;
}

materialsRouter.get('/materials/stock', requirePerm('materials:view'), async (req, res) => {
  const [stock, materials] = await Promise.all([stockLevels(req.scope!), req.scope!.find<Material>('materials', { active: true }).sort({ name: 1 }).toArray()]);
  res.json({
    items: materials.map((m) => {
      const qty = Math.round((stock.get(m._id!.toHexString()) ?? 0) * 1000) / 1000;
      return { ...publicMaterial(m), stock: qty, low: m.minStock != null && qty < m.minStock };
    }),
  });
});

materialsRouter.get('/material-movements/export', requirePerm('materials:export'), async (req, res) => {
  const q = parse(z.object({ from: zDate, to: zDate, projectId: z.string().length(24).optional() }), req.query);
  const f: Record<string, unknown> = { date: { $gte: dayStart(q.from), $lte: dayEnd(q.to) } };
  if (q.projectId) f.projectId = (await getAccessibleProject(req, q.projectId))._id;
  else {
    const pf = await projectFilter(req);
    if (pf._id) f.projectId = pf._id;
  }
  const list = await req.scope!.find<MaterialMovement>('materialMovements', f).sort({ date: 1 }).toArray();
  const ctx = await context(req, list);
  const rows: (string | number | null)[][] = [['Datum', 'Materiál', 'Typ', 'Množství', 'Jednotka', 'Cena/j.', 'Celkem', 'Stavba', 'Zapsal', 'Poznámka', 'Storno', 'Opravy']];
  for (const m of list) {
    const p = publicMovement(m, ctx);
    rows.push([m.date.toLocaleDateString('cs-CZ'), p.materialName, p.typeLabel, String(m.qty).replace('.', ','), p.unit, p.unitPrice, p.total, p.projectName ?? 'Sklad', p.userName, m.note ?? '', m.voidedAt ? 'ano' : '', m.corrections.length]);
  }
  await audit(req.actor!, 'material.exported', { tenantId: req.tenant!._id, ip: req.ip, detail: { rows: list.length } });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="material-${q.from.toISOString().slice(0, 10)}.csv"`);
  res.send(csv(rows));
});

export { zMovement };
