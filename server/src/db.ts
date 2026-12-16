import { DocClient, type Db, type Collection, type Document, type Filter, type OptionalUnlessRequiredId } from './lib/docstore.js';
import type * as T from './types.js';

let client: DocClient | null = null;
let db: Db | null = null;

/** Připojení k PostgreSQL (Supabase). `schema` = databázové schéma aplikace. */
export async function connectDb(url: string, schema: string): Promise<Db> {
  client = new DocClient(url);
  db = client.db(schema);
  await db.command({ ping: 1 });
  await ensureIndexes(db);
  return db;
}

export function isDbReady() {
  return db !== null;
}

export async function closeDb() {
  await client?.close().catch(() => null);
  client = null;
  db = null;
}

export function getClient(): DocClient {
  if (!client) throw new Error('Databáze není připojena');
  return client;
}

export function getDb(): Db {
  if (!db) throw new Error('Databáze není připojena');
  return db;
}

export const col = {
  admins: () => getDb().collection<T.Admin>('admins'),
  users: () => getDb().collection<T.TenantUser>('users'),
  sessions: () => getDb().collection<T.Session>('sessions'),
  loginEvents: () => getDb().collection<T.LoginEvent>('loginEvents'),
  plans: () => getDb().collection<T.Plan>('plans'),
  tenants: () => getDb().collection<T.Tenant>('tenants'),
  subscriptions: () => getDb().collection<T.Subscription>('subscriptions'),
  subscriptionHistory: () => getDb().collection<T.SubscriptionHistoryEntry>('subscriptionHistory'),
  payments: () => getDb().collection<T.Payment>('payments'),
  licenses: () => getDb().collection<T.License>('licenses'),
  activationEvents: () => getDb().collection<T.ActivationEvent>('activationEvents'),
  activationChallenges: () => getDb().collection<T.ActivationChallenge>('activationChallenges'),
  emailTemplates: () => getDb().collection<T.EmailTemplate>('emailTemplates'),
  emailTemplateVersions: () => getDb().collection<T.EmailTemplateVersion>('emailTemplateVersions'),
  emailLog: () => getDb().collection<T.EmailLogEntry>('emailLog'),
  bulkJobs: () => getDb().collection<T.BulkJob>('bulkJobs'),
  auditLogs: () => getDb().collection<T.AuditLog>('auditLogs'),
  passwordResets: () => getDb().collection<T.PasswordReset>('passwordResets'),
  settings: () => getDb().collection<T.Setting>('settings'),
  projects: () => getDb().collection<T.Project>('projects'),
  roles: () => getDb().collection<T.Role>('roles'),
  invitations: () => getDb().collection<T.Invitation>('invitations'),
};

/**
 * Kolekce obsahující zákaznická (firemní) data. Každý dokument MUSÍ nést tenantId.
 * Přístup z firemního kontextu je možný výhradně přes `tenantScope()`.
 */
export const TENANT_COLLECTIONS = [
  'users', 'subscriptions', 'payments', 'roles', 'invitations',
  'files', 'projects', 'projectAssignments', 'tasks', 'leaves', 'notifications', 'documents',
  'attendance', 'workLogs', 'voiceEntries', 'materials', 'materialMovements', 'expenses', 'invoices', 'syncOps', 'counters', 'supportTickets', 'supportMessages', 'automationRuns',
] as const;
export type TenantCollectionName = (typeof TENANT_COLLECTIONS)[number];

/**
 * Serverově vynucená izolace dat: všechny dotazy i zápisy dostanou tenantId
 * ze serverové session. Hodnota tenantId z klienta se nikdy nepoužije
 * (případný tenantId ve filtru/dokumentu je přepsán).
 */
export function tenantScope(tenantId: string) {
  if (!tenantId || typeof tenantId !== 'string') throw new Error('tenantScope vyžaduje tenantId');
  function c<D extends Document>(name: TenantCollectionName): Collection<D> {
    return getDb().collection<D>(name);
  }
  const scopeFilter = <D extends Document>(filter: Filter<D> = {}) => ({ ...filter, tenantId }) as Filter<D>;
  return {
    tenantId,
    find<D extends Document>(name: TenantCollectionName, filter?: Filter<D>) {
      return c<D>(name).find(scopeFilter(filter));
    },
    findOne<D extends Document>(name: TenantCollectionName, filter?: Filter<D>) {
      return c<D>(name).findOne(scopeFilter(filter));
    },
    aggregate<R extends Document>(name: TenantCollectionName, pipeline: Document[]) {
      // První fáze je vždy omezení na tenanta.
      return getDb().collection(name).aggregate<R>([{ $match: { tenantId } }, ...pipeline]);
    },
    async updateMany<D extends Document>(name: TenantCollectionName, filter: Filter<D>, update: Document) {
      const set = (update.$set ?? {}) as Record<string, unknown>;
      if ('tenantId' in set) throw new Error('tenantId nelze měnit');
      return c<D>(name).updateMany(scopeFilter(filter), update);
    },
    async deleteOne<D extends Document>(name: TenantCollectionName, filter: Filter<D>) {
      return c<D>(name).deleteOne(scopeFilter(filter));
    },
    count<D extends Document>(name: TenantCollectionName, filter?: Filter<D>) {
      return c<D>(name).countDocuments(scopeFilter(filter));
    },
    insertOne<D extends Document>(name: TenantCollectionName, doc: OptionalUnlessRequiredId<D>) {
      return c<D>(name).insertOne({ ...doc, tenantId } as OptionalUnlessRequiredId<D>);
    },
    async updateOne<D extends Document>(name: TenantCollectionName, filter: Filter<D>, update: Document) {
      const set = (update.$set ?? {}) as Record<string, unknown>;
      if ('tenantId' in set) throw new Error('tenantId nelze měnit');
      return c<D>(name).updateOne(scopeFilter(filter), update);
    },
  };
}

export async function ensureIndexes(d: Db = getDb()) {
  // Migrace: e-mail uživatele je volitelný (zaměstnanec bez účtu) → částečný unikátní index.
  const userIdx = await d.collection('users').indexes().catch(() => []);
  if (userIdx.some((i) => i.name === 'email_1')) await d.collection('users').dropIndex('email_1');
  // Migrace: číslo faktury je unikátní jen pro vystavené (koncepty číslo nemají).
  const invIdx = await d.collection('invoices').indexes().catch(() => []);
  if (invIdx.some((i) => i.name === 'tenantId_1_number_1')) await d.collection('invoices').dropIndex('tenantId_1_number_1');
  await d.collection('users').createIndex({ email: 1 }, { name: 'email_unique', unique: true, partialFilterExpression: { email: { $type: 'string' } } });
  await Promise.all([
    d.collection('admins').createIndex({ email: 1 }, { unique: true }),
    d.collection('users').createIndex({ tenantId: 1, role: 1 }),
    d.collection('sessions').createIndex({ tokenHash: 1 }, { unique: true }),
    d.collection('sessions').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    d.collection('loginEvents').createIndex({ subjectId: 1, at: -1 }),
    d.collection('loginEvents').createIndex({ tenantId: 1, at: -1 }),
    d.collection('plans').createIndex({ code: 1 }, { unique: true }),
    d.collection('tenants').createIndex({ ico: 1 }),
    d.collection('tenants').createIndex({ status: 1 }),
    d.collection('tenants').createIndex({ companyName: 'text', email: 'text', ico: 'text', contactName: 'text' }),
    d.collection('subscriptions').createIndex({ tenantId: 1 }, { unique: true }),
    d.collection('subscriptions').createIndex({ expiresAt: 1 }),
    d.collection('subscriptionHistory').createIndex({ tenantId: 1, seq: 1 }, { unique: true }),
    d.collection('payments').createIndex({ tenantId: 1, dueDate: -1 }),
    d.collection('payments').createIndex({ variableSymbol: 1 }, { unique: true, partialFilterExpression: { variableSymbol: { $type: 'string' } } }),
    d.collection('payments').createIndex({ tenantId: 1, periodFrom: 1 }, { unique: true, partialFilterExpression: { kind: 'renewal' } }),
    d.collection('licenses').createIndex({ keyHash: 1 }, { unique: true }),
    d.collection('licenses').createIndex({ tenantId: 1, createdAt: -1 }),
    d.collection('activationEvents').createIndex({ tenantId: 1, at: -1 }),
    d.collection('activationChallenges').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 3600 }),
    d.collection('emailTemplates').createIndex({ key: 1, variant: 1 }, { unique: true }),
    d.collection('emailTemplateVersions').createIndex({ templateId: 1, version: -1 }),
    d.collection('emailLog').createIndex({ idempotencyKey: 1 }, { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }),
    d.collection('emailLog').createIndex({ tenantId: 1, at: -1 }),
    d.collection('bulkJobs').createIndex({ confirmationHash: 1 }, { unique: true, sparse: true }),
    d.collection('auditLogs').createIndex({ at: -1 }),
    d.collection('auditLogs').createIndex({ tenantId: 1, at: -1 }),
    d.collection('passwordResets').createIndex({ tokenHash: 1 }, { unique: true }),
    d.collection('passwordResets').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 86400 }),
    d.collection('projects').createIndex({ tenantId: 1 }),
    d.collection('roles').createIndex({ tenantId: 1, key: 1 }, { unique: true }),
    d.collection('files').createIndex({ tenantId: 1, 'link.kind': 1, 'link.id': 1 }),
    d.collection('projects').createIndex({ tenantId: 1, status: 1, dueDate: 1 }),
    d.collection('projectAssignments').createIndex({ tenantId: 1, userId: 1, from: 1 }),
    d.collection('projectAssignments').createIndex({ tenantId: 1, projectId: 1 }),
    d.collection('tasks').createIndex({ tenantId: 1, projectId: 1, status: 1 }),
    d.collection('leaves').createIndex({ tenantId: 1, userId: 1, from: 1 }),
    d.collection('notifications').createIndex({ tenantId: 1, userId: 1, createdAt: -1 }),
    d.collection('documents').createIndex({ tenantId: 1, projectId: 1 }),
    d.collection('attendance').createIndex({ tenantId: 1, userId: 1, start: -1 }),
    d.collection('maintenanceWindows').createIndex({ from: 1, to: 1 }),
    d.collection('deployments').createIndex({ startedAt: -1 }),
    d.collection('apiKeys').createIndex({ keyHash: 1 }, { unique: true }),
    d.collection('apiKeys').createIndex({ tenantId: 1, createdAt: -1 }),
    d.collection('workLogs').createIndex({ tenantId: 1, projectId: 1, date: -1 }),
    d.collection('materials').createIndex({ tenantId: 1, name: 1 }),
    d.collection('materialMovements').createIndex({ tenantId: 1, projectId: 1, date: -1 }),
    d.collection('materialMovements').createIndex({ tenantId: 1, clientId: 1 }, { unique: true, partialFilterExpression: { clientId: { $type: 'string' } } }),
    d.collection('expenses').createIndex({ tenantId: 1, status: 1, date: -1 }),
    d.collection('invoices').createIndex({ tenantId: 1, number: 1 }, { name: 'invoice_number_unique', unique: true, partialFilterExpression: { number: { $type: 'string' } } }),
    d.collection('invoices').createIndex({ tenantId: 1, status: 1, issueDate: -1 }),
    d.collection('syncOps').createIndex({ tenantId: 1, clientId: 1 }, { unique: true }),
    d.collection('invitations').createIndex({ tokenHash: 1 }, { unique: true }),
    d.collection('supportTickets').createIndex({ tenantId: 1, status: 1, updatedAt: -1 }),
    d.collection('supportTickets').createIndex({ status: 1, priority: 1, updatedAt: -1 }),
    d.collection('supportMessages').createIndex({ ticketId: 1, at: 1 }),
    d.collection('systemEvents').createIndex({ at: -1 }),
    d.collection('systemEvents').createIndex({ key: 1 }, { unique: true, partialFilterExpression: { key: { $type: 'string' } } }),
    d.collection('automationRuns').createIndex({ tenantId: 1, key: 1 }, { unique: true }),
    d.collection('invitations').createIndex({ tenantId: 1, userId: 1 }),
  ]);
}
