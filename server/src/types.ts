import type { ObjectId } from 'mongodb';

export type Actor =
  | { kind: 'admin'; id: string; email: string }
  | { kind: 'user'; id: string; email: string; tenantId: string }
  | { kind: 'system'; id: 'system'; email?: undefined };

export type AdminRole = 'superadmin' | 'admin';

export interface Admin {
  _id?: ObjectId;
  email: string;
  name: string;
  role: AdminRole;
  passwordHash: string;
  totpSecretEnc?: string | null;
  totpPendingEnc?: string | null;
  totpLastStep?: number | null;
  totpEnabled: boolean;
  failedLogins: number;
  lockedUntil?: Date | null;
  active: boolean;
  createdAt: Date;
  lastLoginAt?: Date | null;
  dashboard?: DashboardLayout;
}

export interface DashboardWidget {
  id: string;
  size: 'S' | 'M' | 'L';
  hidden?: boolean;
}
export interface DashboardLayout {
  widgets: DashboardWidget[];
  periodDays: number;
}

export type TenantRole = 'owner' | 'admin' | 'site_manager' | 'lead' | 'employee';

export interface TenantUser {
  passwordChangedAt?: Date | null;
  _id?: ObjectId;
  tenantId: string;
  /** Přihlašovací e-mail; zaměstnanec bez účtu jej mít nemusí. */
  email?: string | null;
  firstName: string;
  lastName: string;
  /** Klíč role v kolekci roles (owner, admin, site_manager, lead, employee nebo vlastní). */
  role: string;
  /** null = profil bez přihlašovacího účtu (ještě nepřijal pozvánku). */
  passwordHash?: string | null;
  active: boolean;
  phone?: string | null;
  position?: string | null;
  startDate?: Date | null;
  photoUrl?: string | null;
  updatedAt?: Date;
  failedLogins: number;
  lockedUntil?: Date | null;
  createdAt: Date;
  lastLoginAt?: Date | null;
}

export interface Session {
  _id?: ObjectId;
  tokenHash: string;
  kind: 'admin' | 'user';
  subjectId: ObjectId;
  tenantId?: string;
  /** Session čekající na druhý faktor. */
  mfaPending: boolean;
  createdAt: Date;
  expiresAt: Date;
  ip?: string;
  userAgent?: string;
}

export interface LoginEvent {
  _id?: ObjectId;
  kind: 'admin' | 'user';
  subjectId?: ObjectId | null;
  tenantId?: string | null;
  email: string;
  success: boolean;
  reason?: string;
  ip?: string;
  userAgent?: string;
  at: Date;
}

export const MODULES = [
  'attendance',
  'materials',
  'finance',
  'invoices',
  'planning',
  'gps',
  'photos',
  'voice',
  'advanced_stats',
  'partner_offers',
  'advanced_reports',
] as const;
export type ModuleKey = (typeof MODULES)[number];

export interface Limits {
  employees: number;
  projects: number;
  storageMb: number;
}

export interface Plan {
  _id?: ObjectId;
  code: string;
  name: string;
  description?: string;
  monthlyPrice: number;
  yearlyPrice: number;
  currency: 'CZK';
  modules: ModuleKey[];
  limits: Limits;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export type TenantStatus = 'pending_activation' | 'active' | 'suspended' | 'expired' | 'terminated';

export interface Address {
  street: string;
  city: string;
  zip: string;
  country: string;
}

export interface Tenant {
  /** ID tenanta (T-XXXXXXXX) – zároveň klíč tenantId ve všech firemních kolekcích. */
  _id: string;
  companyName: string;
  ico: string;
  dic?: string;
  address: Address;
  contactName: string;
  email: string;
  phone: string;
  status: TenantStatus;
  branding: { displayName: string; logoUrl?: string; primaryColor: string; accentColor: string };
  modules: ModuleKey[];
  limits: Limits;
  defaultRole: TenantRole;
  marketingConsent: boolean;
  /** Individuální intervaly upomínek (dny před expirací), jinak globální. */
  reminderOffsets?: number[] | null;
  companyConfig?: CompanyConfig | null;
  createdAt: Date;
  updatedAt: Date;
  activatedAt?: Date | null;
  suspendedAt?: Date | null;
  terminatedAt?: Date | null;
  retentionUntil?: Date | null;
  createdBy: string;
}

export interface Pricing {
  monthlyPrice: number;
  yearlyPrice: number;
  discountPercent: number;
  oneTimeFee: number;
  trialEndsAt?: Date | null;
  priceValidFrom?: Date | null;
  priceValidTo?: Date | null;
  licensedEmployees: number;
  limits: Limits;
}

export interface Subscription {
  _id?: ObjectId;
  tenantId: string;
  planId: ObjectId;
  planCode: string;
  billingPeriod: 'monthly' | 'yearly';
  startsAt: Date;
  expiresAt: Date;
  autoRenew: boolean;
  pricing: Pricing;
  createdAt: Date;
  updatedAt: Date;
}

export type SubscriptionEventType =
  | 'created'
  | 'plan_changed'
  | 'price_changed'
  | 'extended'
  | 'shortened'
  | 'suspended'
  | 'restored'
  | 'expired'
  | 'activated'
  | 'payment_received'
  | 'payment_unpaid'
  | 'terminated'
  | 'manual';

export interface SubscriptionHistoryEntry {
  _id?: ObjectId;
  tenantId: string;
  seq: number;
  type: SubscriptionEventType;
  at: Date;
  actor: Actor;
  data: Record<string, unknown>;
  note?: string;
  prevHash: string;
  hash: string;
}

export interface Payment {
  _id?: ObjectId;
  tenantId: string;
  amount: number;
  currency: 'CZK';
  periodFrom?: Date | null;
  periodTo?: Date | null;
  dueDate: Date;
  status: 'paid' | 'unpaid' | 'cancelled';
  paidAt?: Date | null;
  method?: string;
  reference?: string;
  note?: string;
  createdAt: Date;
  createdBy: string;
}

export interface License {
  /** Jedinečné ID licence (LIC-XXXXXXXXXX). */
  _id: string;
  tenantId: string;
  /** HMAC-SHA256 hash klíče – samotný klíč se nikdy neukládá. */
  keyHash: string;
  /** Poslední 4 znaky pro identifikaci. */
  keyHint: string;
  status: 'issued' | 'activated' | 'revoked';
  createdAt: Date;
  createdBy: string;
  activatedAt?: Date | null;
  activatedByUserId?: ObjectId | null;
  revokedAt?: Date | null;
}

export type ActivationEventType =
  | 'license_issued'
  | 'license_revoked'
  | 'verify_ok'
  | 'verify_failed'
  | 'code_sent'
  | 'code_failed'
  | 'activated'
  | 'rejected';

export interface ActivationEvent {
  _id?: ObjectId;
  type: ActivationEventType;
  tenantId?: string | null;
  licenseId?: string | null;
  reason?: string;
  ip?: string;
  userAgent?: string;
  at: Date;
}

export interface ActivationChallenge {
  _id?: ObjectId;
  licenseId: string;
  tenantId: string;
  codeHash: string;
  attempts: number;
  expiresAt: Date;
  usedAt?: Date | null;
  createdAt: Date;
}

export const TEMPLATE_KEYS = [
  'tenant_created',
  'activation_instructions',
  'activation_confirmed',
  'activation_code',
  'expiration_reminder',
  'payment_overdue',
  'subscription_extended',
  'account_suspended',
  'account_restored',
  'password_reset',
  'plan_changed',
  'bulk_message',
  'employee_invitation',
  'notification',
] as const;
export type TemplateKey = (typeof TEMPLATE_KEYS)[number];

export interface EmailTemplate {
  _id?: ObjectId;
  key: TemplateKey;
  variant: string;
  name: string;
  subject: string;
  body: string;
  logoUrl?: string;
  primaryColor: string;
  /** Aktivní varianta se používá při automatickém odesílání. */
  active: boolean;
  version: number;
  updatedAt: Date;
  updatedBy: string;
}

export interface EmailTemplateVersion {
  _id?: ObjectId;
  templateId: ObjectId;
  version: number;
  subject: string;
  body: string;
  logoUrl?: string;
  primaryColor: string;
  savedAt: Date;
  savedBy: string;
}

export interface EmailLogEntry {
  _id?: ObjectId;
  idempotencyKey?: string;
  to: string;
  subject: string;
  templateKey?: string;
  tenantId?: string | null;
  category: 'service' | 'marketing' | 'security' | 'test';
  status: 'pending' | 'sent' | 'logged' | 'failed' | 'skipped';
  error?: string;
  bulkJobId?: ObjectId | null;
  /** Obsah se ukládá pouze u transportu "log" (vývoj), aby šel zkontrolovat. */
  html?: string;
  text?: string;
  at: Date;
}

export type BulkJobType = 'email' | 'extend' | 'suspend' | 'restore' | 'change_plan';

export interface BulkJob {
  _id?: ObjectId;
  type: BulkJobType;
  params: Record<string, unknown>;
  tenantIds: string[];
  status: 'running' | 'done';
  createdBy: string;
  createdAt: Date;
  finishedAt?: Date;
  results: { tenantId: string; ok: boolean; skipped?: boolean; error?: string }[];
  confirmationHash?: string;
}

export interface AuditLog {
  _id?: ObjectId;
  at: Date;
  actor: Actor;
  action: string;
  tenantId?: string | null;
  target?: string | null;
  ip?: string;
  detail?: Record<string, unknown>;
}

export interface PasswordReset {
  _id?: ObjectId;
  kind: 'admin' | 'user';
  subjectId: ObjectId;
  tokenHash: string;
  createdAt: Date;
  expiresAt: Date;
  usedAt?: Date | null;
}

export interface Role {
  _id?: ObjectId;
  tenantId: string;
  key: string;
  name: string;
  permissions: string[];
  /** all = všechny projekty firmy; assigned = jen projekty, kam je uživatel přiřazen. */
  projectScope: 'all' | 'assigned';
  system: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface Invitation {
  _id?: ObjectId;
  tenantId: string;
  userId: ObjectId;
  channel: 'email' | 'code';
  tokenHash: string;
  email?: string | null;
  expiresAt: Date;
  usedAt?: Date | null;
  revokedAt?: Date | null;
  attempts: number;
  createdAt: Date;
  createdBy: string;
}

export interface CompanyConfig {
  menu: { id: string; hidden?: boolean }[];
  defaultScreen: string;
  dashboard: { id: string; size: 'S' | 'M' | 'L'; hidden?: boolean }[];
  shortcuts: string[];
}

export type Setting =
  | { _id: 'reminders'; offsets: number[]; enabled: boolean }
  | { _id: 'platform'; companyName: string };

// ---------------------------------------------------------------- Etapa 3: stavby a plánování

export type ProjectStatus = 'planned' | 'active' | 'completed' | 'cancelled';
export type DeadlineState = 'neutral' | 'warning' | 'overdue' | 'done';

export interface Project {
  _id?: ObjectId;
  tenantId: string;
  name: string;
  code?: string | null;
  customer: { name: string; contact?: string | null; phone?: string | null; email?: string | null };
  address: string;
  gps?: { lat: number; lng: number } | null;
  startDate?: Date | null;
  dueDate?: Date | null;
  description?: string | null;
  budget?: number | null;
  conditions?: string | null;
  requirements?: string | null;
  requiredMaterials: { name: string; qty: number; unit: string }[];
  managerId?: ObjectId | null;
  status: ProjectStatus;
  completedAt?: Date | null;
  completedBy?: string | null;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProjectAssignment {
  _id?: ObjectId;
  tenantId: string;
  projectId: ObjectId;
  userId: ObjectId;
  from: Date;
  to: Date;
  note?: string | null;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface Task {
  _id?: ObjectId;
  tenantId: string;
  projectId: ObjectId;
  title: string;
  description?: string | null;
  assigneeId?: ObjectId | null;
  dueDate?: Date | null;
  priority: 'low' | 'normal' | 'high';
  status: 'open' | 'in_progress' | 'done';
  doneAt?: Date | null;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export type LeaveType = 'vacation' | 'sick' | 'doctor' | 'unpaid' | 'other';
export interface Leave {
  _id?: ObjectId;
  tenantId: string;
  userId: ObjectId;
  type: LeaveType;
  from: Date;
  to: Date;
  note?: string | null;
  status: 'requested' | 'approved' | 'rejected';
  decidedBy?: string | null;
  decidedAt?: Date | null;
  createdBy: string;
  createdAt: Date;
}

export interface Notification {
  _id?: ObjectId;
  tenantId: string;
  userId: ObjectId;
  kind: string;
  title: string;
  message: string;
  link?: string | null;
  readAt?: Date | null;
  createdAt: Date;
}

export type FileLinkKind = 'project' | 'expense' | 'voice' | 'worklog' | 'ticket';
export interface StoredFile {
  _id?: ObjectId;
  tenantId: string;
  key: string;
  name: string;
  contentType: string;
  size: number;
  category: 'photo' | 'document' | 'receipt' | 'audio' | 'attachment';
  link: { kind: FileLinkKind; id: ObjectId };
  uploadedBy: ObjectId;
  createdAt: Date;
  deletedAt?: Date | null;
}
