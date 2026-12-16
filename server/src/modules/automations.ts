import { Router } from 'express';
import type { ObjectId } from '../lib/docstore.js';
import { z } from 'zod';
import { col, tenantScope } from '../db.js';
import { audit } from '../lib/audit.js';
import { sendTemplate } from '../lib/mailer.js';
import { notify } from '../lib/notify.js';
import { requirePerm } from '../lib/permissions.js';
import { dayStart } from '../lib/projectAccess.js';
import { parse } from '../lib/validate.js';
import type { AttendanceRecord, AutomationSettings, Expense, Invoice, Material, Project, Role, Tenant, TenantUser } from '../types.js';
import { effectiveModules } from '../services/featureFlags.js';
import { workedMinutes } from './attendance.js';
import { stockLevels } from './materials.js';

/**
 * Etapa 6 – pokročilé automatizace firmy. Každé pravidlo lze zapnout/vypnout;
 * běží v plánovači a je idempotentní (kolekce automationRuns s unikátním klíčem),
 * takže stejné upozornění nikdy nepřijde dvakrát.
 */
export const automationsRouter = Router();

export const DEFAULT_AUTOMATIONS: AutomationSettings = {
  deadlineWarning: { enabled: true, days: 7 },
  pendingApprovals: { enabled: true, days: 2 },
  lowStock: { enabled: true },
  overdueInvoices: { enabled: true },
  missingClockOut: { enabled: true, hours: 14 },
  weeklySummary: { enabled: false },
};
export const automationsOf = (t: Pick<Tenant, 'automations'>): AutomationSettings => {
  const a = t.automations ?? {};
  return Object.fromEntries(Object.entries(DEFAULT_AUTOMATIONS).map(([k, v]) => [k, { ...v, ...((a as Record<string, object>)[k] ?? {}) }])) as unknown as AutomationSettings;
};

automationsRouter.get('/automations', requirePerm('settings:view'), async (req, res) => {
  const runs = await req.scope!.find<{ key: string; rule: string; at: Date; detail?: string }>('automationRuns', {}).sort({ at: -1 }).limit(30).toArray();
  res.json({ settings: automationsOf(req.tenant!), recent: runs.map((r) => ({ rule: r.rule, detail: r.detail ?? null, at: r.at })) });
});

const on = z.object({ enabled: z.boolean() });
automationsRouter.put('/automations', requirePerm('settings:update'), async (req, res) => {
  const b = parse(z.object({
    deadlineWarning: on.extend({ days: z.number().int().min(1).max(60) }),
    pendingApprovals: on.extend({ days: z.number().int().min(1).max(30) }),
    lowStock: on,
    overdueInvoices: on,
    missingClockOut: on.extend({ hours: z.number().int().min(4).max(48) }),
    weeklySummary: on,
  }), req.body);
  await col.tenants().updateOne({ _id: req.tenant!._id }, { $set: { automations: b, updatedAt: new Date() } });
  await audit(req.actor!, 'automations.updated', { tenantId: req.tenant!._id, ip: req.ip, detail: b });
  res.json({ settings: b });
});

// ---------------------------------------------------------------- běh pravidel

async function usersWith(scope: ReturnType<typeof tenantScope>, perm: string): Promise<ObjectId[]> {
  const roles = await scope.find<Role>('roles', { permissions: perm }).toArray();
  const keys = ['owner', ...roles.map((r) => r.key)];
  return (await scope.find<TenantUser>('users', { role: { $in: keys }, active: true }).project<{ _id: ObjectId }>({ _id: 1 }).toArray()).map((u) => u._id);
}

/** Zapíše běh pravidla; vrací false, pokud už stejný klíč proběhl (idempotence). */
async function once(scope: ReturnType<typeof tenantScope>, rule: string, key: string, detail: string) {
  try {
    await scope.insertOne('automationRuns', { tenantId: scope.tenantId, rule, key, detail, at: new Date() });
    return true;
  } catch (e) {
    if ((e as { code?: number }).code === 11000) return false;
    throw e;
  }
}

const isoWeek = (d: Date) => {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return `${t.getUTCFullYear()}-W${Math.ceil(((t.getTime() - y.getTime()) / 86_400_000 + 1) / 7)}`;
};

export async function runTenantAutomations(t: Tenant, now = new Date()) {
  const a = automationsOf(t);
  const scope = tenantScope(t._id);
  const today = dayStart(now);
  const dayKey = today.toISOString().slice(0, 10);
  const fired: string[] = [];
  const mods = await effectiveModules(t);

  if (a.deadlineWarning.enabled) {
    const limit = new Date(today.getTime() + a.deadlineWarning.days * 86_400_000);
    const projects = await scope.find<Project>('projects', { status: { $in: ['planned', 'active'] }, dueDate: { $ne: null, $lte: limit } }).toArray();
    const owners = await scope.find<TenantUser>('users', { role: 'owner', active: true }).project<{ _id: ObjectId }>({ _id: 1 }).toArray();
    for (const p of projects) {
      const overdue = p.dueDate! < today;
      const key = `deadline:${overdue ? 'over' : 'soon'}:${p._id!.toHexString()}:${p.dueDate!.toISOString().slice(0, 10)}`;
      if (!(await once(scope, 'deadlineWarning', key, p.name))) continue;
      const to = [...owners.map((o) => o._id), ...(p.managerId ? [p.managerId] : [])];
      await notify(t._id, to, { kind: 'automation.deadline', title: overdue ? `Stavba po termínu: ${p.name}` : `Blíží se termín: ${p.name}`, message: `Termín dokončení ${p.dueDate!.toLocaleDateString('cs-CZ')}. Stavba se automaticky neuzavírá.`, link: `/firma/stavby/${p._id!.toHexString()}` });
      fired.push(key);
    }
  }

  if (a.pendingApprovals.enabled) {
    const before = new Date(now.getTime() - a.pendingApprovals.days * 86_400_000);
    const [att, exp] = await Promise.all([
      mods.includes('attendance') ? scope.count<AttendanceRecord>('attendance', { status: 'submitted', updatedAt: { $lte: before } }) : Promise.resolve(0),
      scope.count<Expense>('expenses', { status: 'pending', updatedAt: { $lte: before } }),
    ]);
    if ((att || exp) && (await once(scope, 'pendingApprovals', `pending:${dayKey}`, `docházka ${att}, výdaje ${exp}`))) {
      const parts = [att ? `docházka: ${att}` : null, exp ? `výdaje: ${exp}` : null].filter(Boolean).join(', ');
      if (att) await notify(t._id, await usersWith(scope, 'attendance:approve'), { kind: 'automation.pending', title: 'Čeká na schválení', message: `Déle než ${a.pendingApprovals.days} dny čeká ${parts}.`, link: '/firma/dochazka' });
      if (exp) await notify(t._id, await usersWith(scope, 'expenses:approve'), { kind: 'automation.pending', title: 'Výdaje čekají na schválení', message: `Déle než ${a.pendingApprovals.days} dny čeká ${exp} výdajů.`, link: '/firma/vydaje' });
      fired.push(`pending:${dayKey}`);
    }
  }

  if (a.lowStock.enabled && mods.includes('materials')) {
    const [stock, materials] = await Promise.all([stockLevels(scope), scope.find<Material>('materials', { active: true, minStock: { $ne: null } }).toArray()]);
    const low = materials.filter((m) => (stock.get(m._id!.toHexString()) ?? 0) < (m.minStock ?? 0));
    const fresh: string[] = [];
    for (const m of low) if (await once(scope, 'lowStock', `lowstock:${m._id!.toHexString()}:${isoWeek(now)}`, m.name)) fresh.push(`${m.name} (${Math.round((stock.get(m._id!.toHexString()) ?? 0) * 100) / 100} ${m.unit})`);
    if (fresh.length) {
      await notify(t._id, await usersWith(scope, 'materials:update'), { kind: 'automation.stock', title: 'Nízký stav skladu', message: fresh.join(', '), link: '/firma/material' });
      fired.push(...fresh.map((f) => `lowstock:${f}`));
    }
  }

  if (a.overdueInvoices.enabled && mods.includes('invoices')) {
    const list = await scope.find<Invoice>('invoices', { status: 'issued', dueDate: { $lt: today } }).toArray();
    for (const i of list) {
      if (!(await once(scope, 'overdueInvoices', `overdue:${i._id!.toHexString()}`, i.number ?? ''))) continue;
      await notify(t._id, await usersWith(scope, 'invoices:update'), { kind: 'automation.invoice', title: `Faktura po splatnosti: ${i.number}`, message: `${i.customer.name} – zbývá ${(i.totals.total - i.paid).toLocaleString('cs-CZ')} Kč, splatnost ${i.dueDate.toLocaleDateString('cs-CZ')}.`, link: '/firma/finance' });
      fired.push(`overdue:${i.number}`);
    }
  }

  if (a.missingClockOut.enabled && mods.includes('attendance')) {
    const before = new Date(now.getTime() - a.missingClockOut.hours * 3_600_000);
    const open = await scope.find<AttendanceRecord>('attendance', { status: 'open', start: { $lte: before } }).toArray();
    for (const r of open) {
      if (!(await once(scope, 'missingClockOut', `clockout:${r._id!.toHexString()}`, `${Math.round(workedMinutes(r, now) / 60)} h`))) continue;
      await notify(t._id, [r.userId], { kind: 'automation.clockout', title: 'Zapomenutý odchod?', message: `Směna od ${r.start.toLocaleString('cs-CZ')} stále běží. Zaznamenejte odchod nebo požádejte vedoucího o opravu.`, link: '/app' });
      fired.push(`clockout:${r._id!.toHexString()}`);
    }
  }

  if (a.weeklySummary.enabled && now.getDay() === 1) {
    const key = `weekly:${isoWeek(now)}`;
    if (await once(scope, 'weeklySummary', key, 'týdenní souhrn')) {
      const from = new Date(today.getTime() - 7 * 86_400_000);
      const [att, exp, inv] = await Promise.all([
        scope.find<AttendanceRecord>('attendance', { start: { $gte: from, $lt: today }, end: { $ne: null }, status: { $ne: 'rejected' } }).toArray(),
        scope.find<Expense>('expenses', { date: { $gte: from, $lt: today }, status: { $in: ['approved', 'paid'] } }).toArray(),
        scope.find<Invoice>('invoices', { issueDate: { $gte: from, $lt: today }, status: { $in: ['issued', 'paid'] } }).toArray(),
      ]);
      const hours = Math.round(att.reduce((s, r) => s + workedMinutes(r), 0) / 6) / 10;
      const message = `Odpracováno ${hours} h · výdaje ${exp.reduce((s, e) => s + e.amount, 0).toLocaleString('cs-CZ')} Kč · vystaveno faktur ${inv.length} (${inv.reduce((s, i) => s + i.totals.total, 0).toLocaleString('cs-CZ')} Kč)`;
      const owners = await scope.find<TenantUser>('users', { role: 'owner', active: true }).toArray();
      for (const o of owners) {
        if (o.email) await sendTemplate('notification', o.email, { companyName: t.companyName, firstName: o.firstName, title: 'Týdenní souhrn', message, linkUrl: '' }, { tenantId: t._id, idempotencyKey: `weekly:${t._id}:${isoWeek(now)}:${o._id!.toHexString()}` }).catch(() => null);
      }
      await notify(t._id, owners.map((o) => o._id!), { kind: 'automation.weekly', title: 'Týdenní souhrn', message, link: '/firma' }, { email: false });
      fired.push(key);
    }
  }
  return fired;
}

/** Spouští automatizace pro všechny aktivní firmy (volá plánovač). */
export async function runAutomations(now = new Date()) {
  const tenants = await col.tenants().find({ status: 'active' }).toArray();
  let total = 0;
  for (const t of tenants) {
    try { total += (await runTenantAutomations(t, now)).length; } catch (e) { console.error('[automations]', t._id, e); }
  }
  return { tenants: tenants.length, fired: total };
}
