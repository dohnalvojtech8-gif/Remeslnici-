import type { ObjectId } from './lib/docstore.js';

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
  /** Nákladová sazba práce Kč/h (finance; není součástí veřejného profilu). */
  hourlyCost?: number | null;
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
  /** Fakturační údaje firmy (Etapa 5). */
  billing?: BillingSettings | null;
  /** Automatizace (Etapa 6). */
  automations?: Partial<AutomationSettings> | null;
  createdAt: Date;
  updatedAt: Date;
  activatedAt?: Date | null;
  suspendedAt?: Date | null;
  terminatedAt?: Date | null;
  retentionUntil?: Date | null;
  /** Kdy byla po uplynutí retence smazána provozní data firmy. */
  purgedAt?: Date | null;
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
  /** manual = zadaná SUPERADMINem, renewal = automatická obnova předplatného. */
  kind?: 'manual' | 'renewal';
  variableSymbol?: string;
  /** Identifikátor transakce u platební brány. */
  providerRef?: string;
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
  'renewal_payment',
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
  /** Limit pro schvalování výdajů (Kč); null = bez limitu. */
  approvalLimit?: number | null;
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
  /** Denní pracovní fond v hodinách (výpočet přesčasů). */
  workdayHours?: number;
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

// ---------------------------------------------------------------- Etapa 4: provoz

export interface Correction {
  at: Date;
  by: string;
  byName: string;
  reason: string;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
}

export interface GeoPoint {
  lat: number;
  lng: number;
  accuracy?: number | null;
}

export interface AttendanceRecord {
  _id?: ObjectId;
  tenantId: string;
  userId: ObjectId;
  projectId?: ObjectId | null;
  start: Date;
  end?: Date | null;
  breaks: { start: Date; end?: Date | null; clientId?: string | null; endClientId?: string | null }[];
  /** clientId odchodu z offline fronty (idempotence). */
  clientIdEnd?: string | null;
  gpsStart?: GeoPoint | null;
  gpsEnd?: GeoPoint | null;
  note?: string | null;
  status: 'open' | 'submitted' | 'approved' | 'rejected';
  source: 'app' | 'manual';
  decidedBy?: string | null;
  decidedAt?: Date | null;
  decisionNote?: string | null;
  corrections: Correction[];
  clientId?: string | null;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface WorkLog {
  _id?: ObjectId;
  tenantId: string;
  userId: ObjectId;
  projectId: ObjectId;
  date: Date;
  hours?: number | null;
  text: string;
  issues?: string | null;
  source: 'manual' | 'voice';
  voiceEntryId?: ObjectId | null;
  status: 'submitted' | 'approved';
  approvedBy?: string | null;
  approvedAt?: Date | null;
  corrections: Correction[];
  clientId?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface VoiceExtraction {
  summary: string;
  hours: number | null;
  materials: { name: string; qty: number; unit: string }[];
  issues: string | null;
}

export interface VoiceEntry {
  _id?: ObjectId;
  tenantId: string;
  userId: ObjectId;
  projectId?: ObjectId | null;
  fileId?: ObjectId | null;
  transcript?: string | null;
  extracted?: VoiceExtraction | null;
  processor?: 'ai' | 'rules' | null;
  processorError?: string | null;
  status: 'recorded' | 'processed' | 'confirmed' | 'discarded';
  workLogId?: ObjectId | null;
  clientId?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface Material {
  _id?: ObjectId;
  tenantId: string;
  name: string;
  unit: string;
  sku?: string | null;
  price?: number | null;
  minStock?: number | null;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export type MovementType = 'purchase' | 'delivery' | 'consumption' | 'return';
export interface MaterialMovement {
  _id?: ObjectId;
  tenantId: string;
  materialId: ObjectId;
  projectId?: ObjectId | null;
  type: MovementType;
  qty: number;
  unitPrice?: number | null;
  date: Date;
  note?: string | null;
  userId: ObjectId;
  source: 'manual' | 'voice';
  voidedAt?: Date | null;
  voidedBy?: string | null;
  corrections: Correction[];
  clientId?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type ExpenseStatus = 'new' | 'pending' | 'approved' | 'rejected' | 'returned' | 'paid';
export interface Expense {
  _id?: ObjectId;
  tenantId: string;
  userId: ObjectId;
  projectId?: ObjectId | null;
  date: Date;
  amount: number;
  vatRate?: number | null;
  category: string;
  supplier?: string | null;
  description: string;
  paymentMethod: 'company_card' | 'own_money' | 'cash' | 'invoice';
  status: ExpenseStatus;
  history: { at: Date; by: string; byName: string; from: ExpenseStatus | null; to: ExpenseStatus; note?: string | null }[];
  clientId?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

// ---------------------------------------------------------------- Etapa 5: finance a faktury

export type VatRate = 0 | 12 | 21;
export interface InvoiceItem { text: string; qty: number; unit: string; unitPrice: number; vatRate: VatRate }
export interface InvoiceTotals { base: number; vat: number; total: number; byRate: { rate: VatRate; base: number; vat: number }[] }
export type InvoiceStatus = 'draft' | 'issued' | 'paid' | 'cancelled';
export interface InvoicePayment { id: string; at: Date; amount: number; method: 'transfer' | 'cash' | 'card'; note?: string | null; by: string; byName: string }
export interface BillingSettings {
  bankAccount?: string | null;
  iban?: string | null;
  vatPayer: boolean;
  /** Splatnost faktur ve dnech. */
  dueDays: number;
  /** Předpona číselné řady (např. „FV“). */
  numberPrefix?: string | null;
  invoiceNote?: string | null;
  /** Výchozí nákladová sazba práce (Kč/h), pokud zaměstnanec nemá vlastní. */
  defaultHourlyCost?: number | null;
}
export interface Invoice {
  _id?: ObjectId;
  tenantId: string;
  /** Číslo přidělené při vystavení (koncept nemá číslo). */
  number: string | null;
  variableSymbol: string | null;
  status: InvoiceStatus;
  customer: { name: string; ico?: string | null; dic?: string | null; address?: string | null; email?: string | null };
  projectId?: ObjectId | null;
  issueDate: Date;
  taxableDate: Date;
  dueDate: Date;
  items: InvoiceItem[];
  vatPayer: boolean;
  totals: InvoiceTotals;
  payments: InvoicePayment[];
  paid: number;
  paidAt?: Date | null;
  note?: string | null;
  /** Údaje dodavatele zafixované při vystavení. */
  supplier?: { name: string; ico: string; dic?: string | null; address: string; bankAccount?: string | null; iban?: string | null } | null;
  cancelReason?: string | null;
  history: { at: Date; by: string; byName: string; action: string; note?: string | null }[];
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

// ---------------------------------------------------------------- Etapa 6: podpora, nabídky, automatizace

export type TicketStatus = 'new' | 'open' | 'waiting_customer' | 'resolved' | 'closed';
export type TicketPriority = 'low' | 'normal' | 'high' | 'urgent';
export interface SupportTicket {
  _id?: ObjectId;
  tenantId: string;
  number: number;
  subject: string;
  category: 'question' | 'bug' | 'billing' | 'feature' | 'other';
  priority: TicketPriority;
  status: TicketStatus;
  createdBy: { userId: ObjectId; name: string; email?: string | null };
  assignedTo?: { adminId: string; name: string } | null;
  lastMessageAt: Date;
  lastCustomerMessageAt?: Date | null;
  lastAdminMessageAt?: Date | null;
  adminReadAt?: Date | null;
  customerReadAt?: Date | null;
  messageCount: number;
  createdAt: Date;
  updatedAt: Date;
  resolvedAt?: Date | null;
}
export interface SupportMessage {
  _id?: ObjectId;
  tenantId: string;
  ticketId: ObjectId;
  author: { kind: 'user' | 'admin' | 'system'; id: string; name: string };
  body: string;
  /** Interní poznámka – vidí jen SUPERADMIN. */
  internal: boolean;
  attachments: ObjectId[];
  at: Date;
}
export interface PartnerOffer {
  _id?: ObjectId;
  title: string;
  description?: string | null;
  category: 'material' | 'tools' | 'equipment' | 'safety' | 'services';
  supplier: string;
  price?: number | null;
  promoPrice?: number | null;
  unit?: string | null;
  url?: string | null;
  imageUrl?: string | null;
  /** Region (kraj) – prázdné = celá ČR. */
  regions: string[];
  /** Místní dodavatel s adresou/městem. */
  city?: string | null;
  validFrom?: Date | null;
  validTo?: Date | null;
  active: boolean;
  /** Komerční sdělení je vždy jasně označeno. */
  sponsored: boolean;
  clicks: number;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}
export interface AutomationSettings {
  deadlineWarning: { enabled: boolean; days: number };
  pendingApprovals: { enabled: boolean; days: number };
  lowStock: { enabled: boolean };
  overdueInvoices: { enabled: boolean };
  missingClockOut: { enabled: boolean; hours: number };
  weeklySummary: { enabled: boolean };
}
