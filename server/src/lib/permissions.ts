import type { NextFunction, Request, Response } from 'express';
import { col } from '../db.js';
import { forbidden } from './errors.js';
import type { ModuleKey, Role } from '../types.js';

/**
 * Oprávnění jsou definována jako „zdroj:akce“. Zdroj může vyžadovat modul,
 * který musí mít firma povolený (tarif + SUPERADMIN + funkční přepínače).
 */
export const RESOURCES: Record<string, { label: string; actions: string[]; module?: ModuleKey }> = {
  employees: { label: 'Zaměstnanci', actions: ['view', 'create', 'update', 'delete', 'export'] },
  roles: { label: 'Role a oprávnění', actions: ['view', 'update'] },
  projects: { label: 'Stavby', actions: ['view', 'create', 'update', 'delete', 'assign', 'export'] },
  tasks: { label: 'Úkoly', actions: ['view', 'create', 'update', 'delete'] },
  planning: { label: 'Plánování', actions: ['view', 'update'], module: 'planning' },
  attendance: { label: 'Docházka', actions: ['view', 'create', 'update', 'approve', 'export'], module: 'attendance' },
  worklogs: { label: 'Pracovní zápisy', actions: ['view', 'create', 'update', 'approve'] },
  materials: { label: 'Materiál', actions: ['view', 'create', 'update', 'delete', 'export'], module: 'materials' },
  expenses: { label: 'Výdaje', actions: ['view', 'create', 'approve', 'pay', 'export'] },
  documents: { label: 'Dokumenty', actions: ['view', 'manage'] },
  finance: { label: 'Finance', actions: ['view', 'manage', 'export'], module: 'finance' },
  invoices: { label: 'Faktury', actions: ['view', 'create', 'update', 'export'], module: 'invoices' },
  statistics: { label: 'Statistiky', actions: ['view', 'export'] },
  settings: { label: 'Nastavení firmy', actions: ['view', 'update'] },
};

export const ACTION_LABEL: Record<string, string> = {
  view: 'Zobrazení',
  create: 'Vytvoření',
  update: 'Úprava',
  delete: 'Smazání',
  approve: 'Schválení',
  export: 'Export',
  assign: 'Přiřazení zaměstnanců',
  manage: 'Správa',
  pay: 'Proplacení',
};

export const ALL_PERMISSIONS = Object.entries(RESOURCES).flatMap(([r, d]) => d.actions.map((a) => `${r}:${a}`));

const p = (r: string, ...a: string[]) => a.map((x) => `${r}:${x}`);

export const DEFAULT_ROLES: Omit<Role, 'tenantId' | 'createdAt' | 'updatedAt' | '_id'>[] = [
  { key: 'owner', name: 'Majitel', permissions: ALL_PERMISSIONS, projectScope: 'all', system: true },
  { key: 'admin', name: 'Administrátor', permissions: ALL_PERMISSIONS.filter((x) => x !== 'roles:update'), projectScope: 'all', system: true },
  {
    key: 'site_manager',
    name: 'Stavbyvedoucí',
    permissions: [
      ...p('employees', 'view'),
      ...p('projects', 'view', 'create', 'update', 'assign'),
      ...p('tasks', 'view', 'create', 'update', 'delete'),
      ...p('planning', 'view', 'update'),
      ...p('attendance', 'view', 'create', 'approve'),
      ...p('worklogs', 'view', 'create', 'approve'),
      ...p('materials', 'view', 'create', 'update'),
      ...p('expenses', 'view', 'create', 'approve'),
      ...p('documents', 'view', 'manage'),
      ...p('statistics', 'view'),
    ],
    projectScope: 'assigned',
    approvalLimit: 20000,
    system: true,
  },
  {
    key: 'lead',
    name: 'Vedoucí pracovník',
    permissions: [
      ...p('employees', 'view'),
      ...p('projects', 'view'),
      ...p('tasks', 'view', 'create', 'update'),
      ...p('planning', 'view'),
      ...p('attendance', 'view', 'create', 'approve'),
      ...p('worklogs', 'view', 'create', 'approve'),
      ...p('materials', 'view', 'create'),
      ...p('expenses', 'view', 'create', 'approve'),
      ...p('documents', 'view'),
    ],
    projectScope: 'assigned',
    approvalLimit: 5000,
    system: true,
  },
  {
    key: 'employee',
    name: 'Zaměstnanec',
    permissions: [...p('projects', 'view'), ...p('tasks', 'view'), ...p('attendance', 'create'), ...p('worklogs', 'create'), ...p('materials', 'create'), ...p('expenses', 'create'), ...p('documents', 'view')],
    projectScope: 'assigned',
    system: true,
  },
];

/** Založí výchozí role firmy (idempotentně). */
export async function ensureTenantRoles(tenantId: string) {
  const now = new Date();
  for (const r of DEFAULT_ROLES) {
    await col.roles().updateOne({ tenantId, key: r.key }, { $setOnInsert: { ...r, tenantId, createdAt: now, updatedAt: now } }, { upsert: true });
  }
}

export async function getRole(tenantId: string, key: string): Promise<Role | null> {
  let role = await col.roles().findOne({ tenantId, key });
  if (!role && DEFAULT_ROLES.some((r) => r.key === key)) {
    await ensureTenantRoles(tenantId);
    role = await col.roles().findOne({ tenantId, key });
  }
  return role;
}

/** Je modul pro firmu dostupný? (SUPERADMIN konfigurace + funkční přepínače) */
export function moduleEnabled(req: Request, module: ModuleKey): boolean {
  return req.effectiveModules?.includes(module) ?? req.tenant?.modules.includes(module) ?? false;
}

/** Efektivní oprávnění uživatele: oprávnění role omezená povolenými moduly. */
export function can(req: Request, perm: string): boolean {
  if (!req.role) return false;
  const [resource] = perm.split(':');
  const mod = RESOURCES[resource]?.module;
  if (mod && !moduleEnabled(req, mod)) return false;
  if (req.user?.role === 'owner') return true;
  return req.role.permissions.includes(perm);
}

/** Middleware: vyžaduje oprávnění (ověřeno na serveru; vypnutý modul = 403 i pro přímý API požadavek). */
export function requirePerm(perm: string) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const [resource] = perm.split(':');
    const mod = RESOURCES[resource]?.module;
    if (mod && !moduleEnabled(req, mod)) throw forbidden('MODULE_DISABLED', 'Modul není pro vaši firmu povolen');
    if (!can(req, perm)) throw forbidden('PERMISSION', 'Nemáte oprávnění k této akci');
    next();
  };
}

export function requireModule(module: ModuleKey) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!moduleEnabled(req, module)) throw forbidden('MODULE_DISABLED', 'Modul není pro vaši firmu povolen');
    next();
  };
}

export function effectivePermissions(req: Request): string[] {
  return ALL_PERMISSIONS.filter((x) => can(req, x));
}
