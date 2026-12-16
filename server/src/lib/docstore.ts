/**
 * Dokumentové úložiště nad PostgreSQL (Supabase).
 *
 * Každá kolekce = tabulka `<schema>."<název>"` (id text PK, seq, doc jsonb).
 * Rozhraní napodobuje podmnožinu kolekcí (find/findOne/insertOne/updateOne/…),
 * kterou aplikace používá, takže moduly pracují s dokumenty a filtry.
 * Data, ObjectId a binární hodnoty se v JSONB ukládají jako značkované řetězce,
 * aby šly porovnávat, řadit a indexovat.
 *
 * Všechny tabulky mají zapnuté Row Level Security bez politik: přes veřejné
 * Supabase API (role anon/authenticated) nejsou dostupné vůbec, přistupuje
 * k nim jen serverová aplikace (vlastník tabulek). Izolaci firem vynucuje
 * `tenantScope()` v db.ts.
 */
import { ObjectId } from 'bson';
import pg from 'pg';

export { ObjectId };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Document = Record<string, any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Filter<_T = Document> = Record<string, any>;
type IdOf<T> = T extends { _id?: infer I } ? (unknown extends I ? ObjectId : NonNullable<I>) : ObjectId;
export type WithId<T> = T extends unknown ? Omit<T, '_id'> & { _id: IdOf<T> } : never;
export type OptionalUnlessRequiredId<T> = T extends { _id: unknown } ? T : Omit<T, '_id'> & { _id?: IdOf<T> };

/** Porušení unikátnosti (kompatibilní kód 11000). */
export class DuplicateKeyError extends Error {
  code = 11000;
  constructor(public detail?: string) {
    super(`Duplicitní klíč${detail ? `: ${detail}` : ''}`);
    this.name = 'DuplicateKeyError';
  }
}
export function isDuplicateKey(e: unknown): e is DuplicateKeyError {
  return e instanceof DuplicateKeyError;
}

// ------------------------------------------------------------------ kódování

const TAG = '\u0001';
function isOid(v: unknown): v is ObjectId {
  return v instanceof ObjectId || (typeof v === 'object' && v !== null && (v as { _bsontype?: string })._bsontype === 'ObjectId');
}
export function encode(v: unknown): unknown {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (v instanceof Date) return `${TAG}D:${v.toISOString()}`;
  if (isOid(v)) return `${TAG}O:${v.toHexString()}`;
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return `${TAG}B:${Buffer.from(v).toString('base64')}`;
  if (Array.isArray(v)) return v.map((x) => (x === undefined ? null : encode(x)));
  if (v instanceof RegExp) throw new Error('RegExp nelze uložit');
  if (typeof v === 'object') {
    const o: Document = {};
    for (const [k, x] of Object.entries(v as Document)) if (x !== undefined) o[k] = encode(x);
    return o;
  }
  if (typeof v === 'number' && !Number.isFinite(v)) return null;
  return v;
}
export function decode(v: unknown): unknown {
  if (typeof v === 'string') {
    if (v.charCodeAt(0) !== 1) return v;
    const kind = v[1];
    const body = v.slice(3);
    if (kind === 'D') return new Date(body);
    if (kind === 'O') return new ObjectId(body);
    if (kind === 'B') return Buffer.from(body, 'base64');
    return v;
  }
  if (Array.isArray(v)) return v.map(decode);
  if (v && typeof v === 'object') {
    const o: Document = {};
    for (const [k, x] of Object.entries(v)) o[k] = decode(x);
    return o;
  }
  return v;
}
const clone = <X>(v: X): X => decode(encode(v)) as X;
const keyOf = (v: unknown) => JSON.stringify(encode(v === undefined ? null : v));
const idKey = (v: unknown) => {
  const e = encode(v);
  return typeof e === 'string' ? e : JSON.stringify(e);
};

// ------------------------------------------------------------------ cesty

const SEG = /^[A-Za-z0-9_$]+$/;
function pathLit(field: string) {
  const parts = field.split('.');
  for (const p of parts) if (!SEG.test(p) || p.startsWith('$')) throw new Error(`Neplatný název pole: ${field}`);
  return `'{${parts.join(',')}}'`;
}
const jp = (f: string) => `(doc #> ${pathLit(f)})`;
const tp = (f: string) => `(doc #>> ${pathLit(f)})`;

function getPath(doc: unknown, field: string): unknown {
  let cur: unknown = doc;
  for (const p of field.split('.')) {
    if (cur == null) return undefined;
    if (Array.isArray(cur) && !/^\d+$/.test(p)) {
      const vals = cur.map((x) => (x && typeof x === 'object' ? (x as Document)[p] : undefined)).filter((x) => x !== undefined);
      return vals.length ? vals : undefined;
    }
    cur = (cur as Document)[p];
  }
  return cur;
}
function setPath(doc: Document, field: string, value: unknown) {
  const parts = field.split('.');
  let cur: Document = doc;
  for (let i = 0; i < parts.length - 1; i++) {
    if (cur[parts[i]] == null || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = value;
}
function unsetPath(doc: Document, field: string) {
  const parts = field.split('.');
  let cur: Document | undefined = doc;
  for (let i = 0; i < parts.length - 1 && cur; i++) cur = cur[parts[i]];
  if (cur && typeof cur === 'object') delete cur[parts[parts.length - 1]];
}

// ------------------------------------------------------------------ filtr → SQL

class Params {
  values: unknown[] = [];
  add(v: unknown) {
    this.values.push(v);
    return `$${this.values.length}`;
  }
  json(v: unknown) {
    return `${this.add(JSON.stringify(encode(v) ?? null))}::jsonb`;
  }
}

function isPlainObject(v: unknown): v is Document {
  return !!v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) && !isOid(v) && !(v instanceof RegExp) && !Buffer.isBuffer(v);
}
const hasOps = (v: unknown) => isPlainObject(v) && Object.keys(v).length > 0 && Object.keys(v).every((k) => k.startsWith('$'));

function eqSql(field: string, value: unknown, p: Params): string {
  if (value === null || value === undefined) return `(${jp(field)} IS NULL OR ${jp(field)} = 'null'::jsonb)`;
  if (value instanceof RegExp) {
    return `COALESCE(${tp(field)} ${value.flags.includes('i') ? '~*' : '~'} ${p.add(value.source)}, false)`;
  }
  if (field === '_id') return `(id = ${p.add(idKey(value))})`;
  const enc = encode(value);
  const arr = `(jsonb_typeof(${jp(field)}) = 'array' AND ${jp(field)} @> ${p.add(JSON.stringify([enc]))}::jsonb)`;
  // Pole objektů: 'breaks.clientId' najde prvek pole `breaks` s danou hodnotou.
  let viaArray = '';
  const parts = field.split('.');
  if (parts.length > 1) {
    let nested: unknown = enc;
    for (let i = parts.length - 1; i >= 1; i--) nested = { [parts[i]]: nested };
    viaArray = ` OR doc @> ${p.add(JSON.stringify({ [parts[0]]: [nested] }))}::jsonb`;
  }
  if (typeof enc === 'string') return `COALESCE(${tp(field)} = ${p.add(enc)} OR ${arr}${viaArray}, false)`;
  return `COALESCE(${jp(field)} = ${p.json(value)} OR ${arr}${viaArray}, false)`;
}

function cmpSql(field: string, op: string, value: unknown, p: Params) {
  const sym = { $gt: '>', $gte: '>=', $lt: '<', $lte: '<=' }[op]!;
  const v = p.json(value);
  return `COALESCE(jsonb_typeof(${jp(field)}) = jsonb_typeof(${v}) AND ${jp(field)} ${sym} ${v}, false)`;
}

function fieldSql(field: string, cond: unknown, p: Params): string {
  if (!hasOps(cond)) return eqSql(field, cond, p);
  const parts: string[] = [];
  for (const [op, v] of Object.entries(cond as Document)) {
    switch (op) {
      case '$eq':
        parts.push(eqSql(field, v, p));
        break;
      case '$ne':
        parts.push(`NOT ${eqSql(field, v, p)}`);
        break;
      case '$in': {
        const list = v as unknown[];
        if (!list.length) parts.push('false');
        else if (field === '_id' && !list.some((x) => x === null || x instanceof RegExp)) parts.push(`(id = ANY(${p.add(list.map(idKey))}::text[]))`);
        else parts.push(`(${list.map((x) => eqSql(field, x, p)).join(' OR ')})`);
        break;
      }
      case '$nin': {
        const list = v as unknown[];
        if (list.length) parts.push(`NOT (${list.map((x) => eqSql(field, x, p)).join(' OR ')})`);
        break;
      }
      case '$gt':
      case '$gte':
      case '$lt':
      case '$lte':
        parts.push(cmpSql(field, op, v, p));
        break;
      case '$exists':
        parts.push(v ? `(${jp(field)} IS NOT NULL)` : `(${jp(field)} IS NULL)`);
        break;
      case '$type':
        if (v !== 'string') throw new Error(`Nepodporovaný $type: ${String(v)}`);
        parts.push(`(jsonb_typeof(${jp(field)}) = 'string' AND left(${tp(field)}, 1) <> E'\\x01')`);
        break;
      case '$size':
        parts.push(`(jsonb_typeof(${jp(field)}) = 'array' AND jsonb_array_length(${jp(field)}) = ${p.add(Number(v))}::int)`);
        break;
      case '$regex':
        parts.push(eqSql(field, v instanceof RegExp ? v : new RegExp(String(v), String((cond as Document).$options ?? '')), p));
        break;
      case '$options':
        break;
      case '$not':
        parts.push(`NOT ${fieldSql(field, v, p)}`);
        break;
      default:
        throw new Error(`Nepodporovaný operátor ${op}`);
    }
  }
  return parts.length ? `(${parts.join(' AND ')})` : 'true';
}

export function filterSql(filter: Filter | undefined, p: Params): string {
  if (!filter) return 'true';
  const parts: string[] = [];
  for (const [k, v] of Object.entries(filter)) {
    if (k === '$or' || k === '$nor') {
      const subs = (v as Filter[]).map((f) => filterSql(f, p));
      const or = subs.length ? `(${subs.join(' OR ')})` : 'false';
      parts.push(k === '$or' ? or : `NOT ${or}`);
    } else if (k === '$and') {
      for (const f of v as Filter[]) parts.push(filterSql(f, p));
    } else if (k === '$text' || k === '$comment') {
      throw new Error(`Nepodporovaný operátor ${k}`);
    } else parts.push(fieldSql(k, v, p));
  }
  return parts.length ? parts.join(' AND ') : 'true';
}

function sortSql(sort: Document | undefined) {
  const parts: string[] = [];
  for (const [k, dir] of Object.entries(sort ?? {})) {
    const d = dir === -1 || dir === 'desc' ? 'DESC NULLS LAST' : 'ASC NULLS FIRST';
    parts.push(`${jp(k)} ${d}`);
  }
  parts.push('seq ASC');
  return parts.join(', ');
}

// ------------------------------------------------------------------ projekce, aktualizace

function project(doc: Document, proj: Document | undefined): Document {
  if (!proj || !Object.keys(proj).length) return doc;
  const entries = Object.entries(proj);
  const include = entries.some(([, v]) => v);
  if (include) {
    const out: Document = {};
    if (proj._id !== 0 && proj._id !== false && '_id' in doc) out._id = doc._id;
    for (const [k, v] of entries) {
      if (k === '_id' || !v) continue;
      const val = getPath(doc, k);
      if (val !== undefined) setPath(out, k, val);
    }
    return out;
  }
  const out = clone(doc);
  for (const [k] of entries) unsetPath(out, k);
  return out;
}

function cmp(a: unknown, b: unknown): number {
  if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (a == null && b == null) return 0;
  if (a == null) return -1;
  if (b == null) return 1;
  const x = String(isOid(a) ? a.toHexString() : a);
  const y = String(isOid(b) ? b.toHexString() : b);
  return x < y ? -1 : x > y ? 1 : 0;
}

function applyUpdate(doc: Document, update: Document, inserting: boolean) {
  const ops = Object.keys(update);
  if (ops.length && !ops.every((k) => k.startsWith('$'))) throw new Error('Aktualizace musí používat operátory ($set…)');
  for (const [op, fields] of Object.entries(update)) {
    for (const [f, v] of Object.entries(fields as Document)) {
      switch (op) {
        case '$set':
          setPath(doc, f, v);
          break;
        case '$setOnInsert':
          if (inserting) setPath(doc, f, v);
          break;
        case '$unset':
          unsetPath(doc, f);
          break;
        case '$inc':
          setPath(doc, f, ((getPath(doc, f) as number) ?? 0) + (v as number));
          break;
        case '$min': {
          const cur = getPath(doc, f);
          if (cur === undefined || cmp(v, cur) < 0) setPath(doc, f, v);
          break;
        }
        case '$max': {
          const cur = getPath(doc, f);
          if (cur === undefined || cmp(v, cur) > 0) setPath(doc, f, v);
          break;
        }
        case '$push':
        case '$addToSet': {
          const arr = ((getPath(doc, f) as unknown[]) ?? []).slice();
          const items = isPlainObject(v) && '$each' in v ? (v.$each as unknown[]) : [v];
          for (const it of items) if (op === '$push' || !arr.some((x) => keyOf(x) === keyOf(it))) arr.push(it);
          setPath(doc, f, arr);
          break;
        }
        case '$pull': {
          const arr = (getPath(doc, f) as unknown[]) ?? [];
          setPath(doc, f, arr.filter((x) => keyOf(x) !== keyOf(v)));
          break;
        }
        default:
          throw new Error(`Nepodporovaný operátor aktualizace ${op}`);
      }
    }
  }
  return doc;
}

/** Pole z rovnostních podmínek filtru – základ dokumentu při upsertu. */
function seedFromFilter(filter: Filter): Document {
  const doc: Document = {};
  for (const [k, v] of Object.entries(filter)) {
    if (k.startsWith('$')) {
      if (k === '$and') for (const f of v as Filter[]) Object.assign(doc, seedFromFilter(f));
      continue;
    }
    if (hasOps(v)) {
      if ('$eq' in v) setPath(doc, k, v.$eq);
      continue;
    }
    if (!(v instanceof RegExp)) setPath(doc, k, v);
  }
  return doc;
}

// ------------------------------------------------------------------ agregace (v aplikaci)

function evalExpr(doc: Document, e: unknown): unknown {
  if (typeof e === 'string' && e.startsWith('$')) return getPath(doc, e.slice(1)) ?? null;
  if (Array.isArray(e)) return e.map((x) => evalExpr(doc, x));
  if (isPlainObject(e)) {
    const keys = Object.keys(e);
    if (keys.length === 1 && keys[0].startsWith('$')) {
      const op = keys[0];
      const args = (Array.isArray(e[op]) ? e[op] : [e[op]]).map((x: unknown) => evalExpr(doc, x)) as unknown[];
      switch (op) {
        case '$ifNull':
          return args.find((x) => x != null) ?? null;
        case '$multiply':
          return args.reduce((s: number, x) => s * Number(x ?? 0), 1);
        case '$add':
          return args.reduce((s: number, x) => s + Number(x ?? 0), 0);
        case '$subtract':
          return Number(args[0] ?? 0) - Number(args[1] ?? 0);
        case '$size':
          return Array.isArray(args[0]) ? args[0].length : 0;
        case '$eq':
          return keyOf(args[0]) === keyOf(args[1]);
        case '$ne':
          return keyOf(args[0]) !== keyOf(args[1]);
        case '$cond':
          return args[0] ? args[1] : args[2];
        default:
          throw new Error(`Nepodporovaný výraz ${op}`);
      }
    }
    const o: Document = {};
    for (const [k, v] of Object.entries(e)) o[k] = evalExpr(doc, v);
    return o;
  }
  return e;
}

function runGroup(rows: Document[], spec: Document): Document[] {
  const groups = new Map<string, { _id: unknown; acc: Document; n: Document }>();
  const { _id: idExpr, ...accs } = spec;
  for (const r of rows) {
    const id = evalExpr(r, idExpr);
    const k = keyOf(id);
    let g = groups.get(k);
    if (!g) {
      g = { _id: id, acc: {}, n: {} };
      groups.set(k, g);
    }
    for (const [name, a] of Object.entries(accs)) {
      const [op, ex] = Object.entries(a as Document)[0];
      const v = evalExpr(r, ex);
      const cur = g.acc[name];
      switch (op) {
        case '$sum':
          g.acc[name] = (cur ?? 0) + (typeof v === 'number' ? v : 0);
          break;
        case '$avg':
          if (typeof v === 'number') {
            g.acc[name] = (cur ?? 0) + v;
            g.n[name] = (g.n[name] ?? 0) + 1;
          }
          break;
        case '$max':
          if (v != null && (cur == null || cmp(v, cur) > 0)) g.acc[name] = v;
          break;
        case '$min':
          if (v != null && (cur == null || cmp(v, cur) < 0)) g.acc[name] = v;
          break;
        case '$push':
          g.acc[name] = [...(cur ?? []), v];
          break;
        case '$addToSet':
          if (!(cur ?? []).some((x: unknown) => keyOf(x) === keyOf(v))) g.acc[name] = [...(cur ?? []), v];
          else g.acc[name] = cur;
          break;
        case '$first':
          if (!(name in g.acc)) g.acc[name] = v;
          break;
        case '$last':
          g.acc[name] = v;
          break;
        default:
          throw new Error(`Nepodporovaný akumulátor ${op}`);
      }
    }
  }
  return [...groups.values()].map((g) => {
    const out: Document = { _id: g._id };
    for (const [name, a] of Object.entries(accs)) {
      const op = Object.keys(a as Document)[0];
      if (op === '$avg') out[name] = g.n[name] ? g.acc[name] / g.n[name] : null;
      else if (op === '$sum') out[name] = g.acc[name] ?? 0;
      else if (op === '$push' || op === '$addToSet') out[name] = g.acc[name] ?? [];
      else out[name] = g.acc[name] ?? null;
    }
    return out;
  });
}

function runProject(rows: Document[], spec: Document) {
  const exclusion = Object.entries(spec).every(([, v]) => v === 0 || v === false);
  if (exclusion) return rows.map((r) => project(r, spec));
  return rows.map((r) => {
    const out: Document = {};
    if (spec._id !== 0 && spec._id !== false) out._id = r._id;
    for (const [k, v] of Object.entries(spec)) {
      if (k === '_id') continue;
      if (v === 1 || v === true) {
        const val = getPath(r, k);
        if (val !== undefined) setPath(out, k, val);
      } else if (v !== 0 && v !== false) setPath(out, k, evalExpr(r, v));
    }
    return out;
  });
}

// ------------------------------------------------------------------ připojení a schéma

export interface DeleteResult {
  acknowledged: true;
  deletedCount: number;
}
export interface UpdateResult {
  acknowledged: true;
  matchedCount: number;
  modifiedCount: number;
  upsertedCount: number;
  upsertedId: unknown;
}

const qi = (s: string) => `"${s.replace(/"/g, '""')}"`;

export class DocClient {
  pool: pg.Pool;
  private ready = new Map<string, Promise<void>>();
  constructor(url: string) {
    const local = /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(url) || url.includes('host=/');
    this.pool = new pg.Pool({ connectionString: url, max: Number(process.env.DB_POOL_MAX ?? 10), ssl: local || /sslmode=disable/.test(url) ? undefined : { rejectUnauthorized: false } });
    this.pool.on('error', (e) => console.error('[db] chyba spojení', e.message));
  }
  db(schema: string) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(schema)) throw new Error(`Neplatný název schématu: ${schema}`);
    return new Db(this, schema);
  }
  async close() {
    await this.pool.end();
  }
  /** Zajistí existenci tabulky (jednou za běh procesu). */
  ensure(schema: string, table: string): Promise<void> {
    const key = `${schema}.${table}`;
    let pr = this.ready.get(key);
    if (!pr) {
      pr = this.tx(async (c) => {
        await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key]);
        await c.query(`CREATE SCHEMA IF NOT EXISTS ${qi(schema)}`);
        await c.query(`CREATE TABLE IF NOT EXISTS ${qi(schema)}.${qi(table)} (id text PRIMARY KEY, seq bigint GENERATED ALWAYS AS IDENTITY, doc jsonb NOT NULL)`);
        await c.query(`ALTER TABLE ${qi(schema)}.${qi(table)} ENABLE ROW LEVEL SECURITY`);
      });
      pr.catch(() => this.ready.delete(key));
      this.ready.set(key, pr);
    }
    return pr;
  }
  forget(schema: string, table?: string) {
    for (const k of [...this.ready.keys()]) if (table ? k === `${schema}.${table}` : k.startsWith(`${schema}.`)) this.ready.delete(k);
  }
  async tx<R>(fn: (c: pg.PoolClient) => Promise<R>): Promise<R> {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const r = await fn(c);
      await c.query('COMMIT');
      return r;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => null);
      throw e;
    } finally {
      c.release();
    }
  }
}

function mapPgError(e: unknown): never {
  const err = e as { code?: string; constraint?: string; detail?: string };
  if (err?.code === '23505') throw new DuplicateKeyError(err.constraint ?? err.detail);
  throw e;
}

export class Db {
  constructor(
    public client: DocClient,
    public schema: string,
  ) {}
  collection<T extends Document = Document>(name: string) {
    return new Collection<T>(this, name);
  }
  listCollections(_filter?: Document, _opts?: Document) {
    return {
      toArray: async () => {
        const r = await this.client.pool.query(`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = $1 ORDER BY 1`, [this.schema]);
        return r.rows as { name: string }[];
      },
    };
  }
  async command(cmd: Document) {
    if ('ping' in cmd) {
      await this.client.pool.query('SELECT 1');
      return { ok: 1 };
    }
    throw new Error('Nepodporovaný příkaz');
  }
  /** Velikost dat schématu (přehled provozu). */
  async stats() {
    const r = await this.client.pool.query(
      `SELECT count(*)::int AS collections, COALESCE(sum(pg_relation_size(c.oid)), 0)::float8 AS data, COALESCE(sum(pg_total_relation_size(c.oid)), 0)::float8 AS storage FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relkind = 'r'`,
      [this.schema],
    );
    return { collections: r.rows[0].collections as number, dataSize: r.rows[0].data as number, storageSize: r.rows[0].storage as number };
  }
  admin() {
    return {
      listDatabases: async () => {
        const r = await this.client.pool.query(`SELECT nspname AS name FROM pg_namespace`);
        return { databases: r.rows as { name: string }[] };
      },
    };
  }
  async dropDatabase() {
    await this.client.pool.query(`DROP SCHEMA IF EXISTS ${qi(this.schema)} CASCADE`);
    this.client.forget(this.schema);
    return true;
  }
}

type Sort = Record<string, 1 | -1 | 'asc' | 'desc'>;
interface FindOpts {
  projection?: Document;
  sort?: Sort;
  limit?: number;
  skip?: number;
}

export class Cursor<R> implements AsyncIterable<R> {
  private o: FindOpts;
  constructor(
    private c: Collection<Document>,
    private filter: Filter,
    opts: FindOpts = {},
  ) {
    this.o = { ...opts };
  }
  sort(s: Sort) {
    this.o.sort = s;
    return this;
  }
  limit(n: number) {
    this.o.limit = n;
    return this;
  }
  skip(n: number) {
    this.o.skip = n;
    return this;
  }
  project<P = R>(p: Document) {
    this.o.projection = p;
    return this as unknown as Cursor<P>;
  }
  async toArray(): Promise<R[]> {
    const rows = await this.c.select(this.filter, this.o);
    return rows.map((d) => project(d, this.o.projection)) as R[];
  }
  async next(): Promise<R | null> {
    const rows = await this.c.select(this.filter, { ...this.o, limit: this.o.limit ? Math.min(this.o.limit, 1) : 1 });
    return rows[0] ? (project(rows[0], this.o.projection) as R) : null;
  }
  async *[Symbol.asyncIterator]() {
    for (const r of await this.toArray()) yield r;
  }
}

export class Collection<T extends Document = Document> {
  constructor(
    private d: Db,
    public collectionName: string,
  ) {}
  get db() {
    return this.d;
  }
  private get t() {
    return `${qi(this.d.schema)}.${qi(this.collectionName)}`;
  }
  private get pool() {
    return this.d.client.pool;
  }
  private ensure() {
    return this.d.client.ensure(this.d.schema, this.collectionName);
  }

  /** @internal */
  async select(filter: Filter, o: FindOpts = {}, client?: pg.PoolClient, forUpdate = false): Promise<Document[]> {
    await this.ensure();
    const p = new Params();
    let sql = `SELECT doc FROM ${this.t} WHERE ${filterSql(filter, p)} ORDER BY ${sortSql(o.sort)}`;
    if (o.limit) sql += ` LIMIT ${Math.max(0, Math.floor(o.limit))}`;
    if (o.skip) sql += ` OFFSET ${Math.max(0, Math.floor(o.skip))}`;
    if (forUpdate) sql += ' FOR UPDATE';
    const r = await (client ?? this.pool).query(sql, p.values);
    return r.rows.map((x) => decode(x.doc) as Document);
  }

  find<R = WithId<T>>(filter: Filter<T> = {}, opts: FindOpts = {}) {
    return new Cursor<R>(this as unknown as Collection<Document>, filter, opts);
  }
  async findOne<R = WithId<T>>(filter: Filter<T> = {}, opts: FindOpts = {}): Promise<R | null> {
    const rows = await this.select(filter, { ...opts, limit: 1 });
    return rows[0] ? (project(rows[0], opts.projection) as R) : null;
  }
  async countDocuments(filter: Filter<T> = {}) {
    await this.ensure();
    const p = new Params();
    const r = await this.pool.query(`SELECT count(*)::int AS n FROM ${this.t} WHERE ${filterSql(filter, p)}`, p.values);
    return r.rows[0].n as number;
  }
  async estimatedDocumentCount() {
    return this.countDocuments({});
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async distinct(field: string, filter: Filter<T> = {}): Promise<any[]> {
    const rows = await this.select(filter);
    const seen = new Map<string, unknown>();
    for (const r of rows) {
      const v = getPath(r, field);
      for (const x of Array.isArray(v) ? v : [v]) if (x !== undefined && !seen.has(keyOf(x))) seen.set(keyOf(x), x);
    }
    return [...seen.values()];
  }

  private async insertRows(docs: Document[], client?: pg.PoolClient) {
    await this.ensure();
    const p = new Params();
    const vals = docs.map((d) => {
      if (d._id === undefined) d._id = new ObjectId();
      return `(${p.add(idKey(d._id))}, ${p.json(d)})`;
    });
    try {
      await (client ?? this.pool).query(`INSERT INTO ${this.t} (id, doc) VALUES ${vals.join(', ')}`, p.values);
    } catch (e) {
      mapPgError(e);
    }
  }
  async insertOne(doc: OptionalUnlessRequiredId<T>) {
    const d = doc as Document;
    await this.insertRows([d]);
    return { acknowledged: true as const, insertedId: d._id as IdOf<T> };
  }
  async insertMany(docs: OptionalUnlessRequiredId<T>[], _opts?: Document) {
    const list = docs as Document[];
    if (list.length) await this.insertRows(list);
    return { acknowledged: true as const, insertedCount: list.length, insertedIds: Object.fromEntries(list.map((d, i) => [i, d._id])) };
  }

  private async writeBack(c: pg.PoolClient, before: Document, after: Document) {
    if (keyOf(before._id) !== keyOf(after._id)) throw new Error('_id nelze měnit');
    const p = new Params();
    try {
      await c.query(`UPDATE ${this.t} SET doc = ${p.json(after)} WHERE id = ${p.add(idKey(before._id))}`, p.values);
    } catch (e) {
      mapPgError(e);
    }
  }

  private async modify(filter: Filter, change: (doc: Document, inserting: boolean) => Document, o: { many?: boolean; upsert?: boolean; sort?: Sort; returnDoc?: 'before' | 'after' }, attempt = 0): Promise<{ matched: number; modified: number; upsertedId?: unknown; doc: Document | null }> {
    await this.ensure();
    try {
      return await this.d.client.tx(async (c) => {
        const rows = await this.select(filter, { sort: o.sort, limit: o.many ? undefined : 1 }, c, true);
        if (!rows.length) {
          if (!o.upsert) return { matched: 0, modified: 0, doc: null };
          const doc = change(seedFromFilter(filter), true);
          if (doc._id === undefined) doc._id = new ObjectId();
          await this.insertRows([doc], c);
          return { matched: 0, modified: 0, upsertedId: doc._id, doc: o.returnDoc === 'before' ? null : doc };
        }
        let modified = 0;
        let last: Document | null = null;
        for (const before of rows) {
          const after = change(clone(before), false);
          if (keyOf(after) !== keyOf(before)) {
            await this.writeBack(c, before, after);
            modified++;
          }
          last = o.returnDoc === 'before' ? before : after;
        }
        return { matched: rows.length, modified, doc: last };
      });
    } catch (e) {
      // Souběžný upsert se stejným _id: podruhé už záznam najdeme.
      if (o.upsert && attempt < 2 && e instanceof DuplicateKeyError && /_pkey/.test(e.detail ?? '')) return this.modify(filter, change, o, attempt + 1);
      throw e;
    }
  }
  private result(r: { matched: number; modified: number; upsertedId?: unknown }): UpdateResult {
    return { acknowledged: true, matchedCount: r.matched, modifiedCount: r.modified, upsertedCount: r.upsertedId !== undefined ? 1 : 0, upsertedId: r.upsertedId ?? null };
  }
  async updateOne(filter: Filter<T>, update: Document, opts: { upsert?: boolean; sort?: Sort } = {}) {
    return this.result(await this.modify(filter, (d, ins) => applyUpdate(d, update, ins), opts));
  }
  async updateMany(filter: Filter<T>, update: Document, opts: { upsert?: boolean } = {}) {
    return this.result(await this.modify(filter, (d, ins) => applyUpdate(d, update, ins), { ...opts, many: true }));
  }
  async replaceOne(filter: Filter<T>, replacement: Document, opts: { upsert?: boolean } = {}) {
    return this.result(
      await this.modify(
        filter,
        (d) => {
          const out = clone(replacement);
          out._id = d._id ?? replacement._id;
          if (out._id === undefined) delete out._id;
          return out;
        },
        opts,
      ),
    );
  }
  async findOneAndUpdate<R = WithId<T>>(filter: Filter<T>, update: Document, opts: { upsert?: boolean; returnDocument?: 'before' | 'after'; projection?: Document; sort?: Sort } = {}): Promise<R | null> {
    const r = await this.modify(filter, (d, ins) => applyUpdate(d, update, ins), { upsert: opts.upsert, sort: opts.sort, returnDoc: opts.returnDocument ?? 'before' });
    return r.doc ? (project(r.doc, opts.projection) as R) : null;
  }
  async findOneAndDelete<R = WithId<T>>(filter: Filter<T>, opts: { sort?: Sort } = {}): Promise<R | null> {
    const doc = await this.findOne<Document>(filter, { sort: opts.sort });
    if (!doc) return null;
    await this.deleteOne({ _id: doc._id });
    return doc as R;
  }
  async deleteOne(filter: Filter<T> = {}): Promise<DeleteResult> {
    await this.ensure();
    const p = new Params();
    const r = await this.pool.query(`DELETE FROM ${this.t} WHERE id = (SELECT id FROM ${this.t} WHERE ${filterSql(filter, p)} ORDER BY seq LIMIT 1)`, p.values);
    return { acknowledged: true, deletedCount: r.rowCount ?? 0 };
  }
  async deleteMany(filter: Filter<T> = {}): Promise<DeleteResult> {
    await this.ensure();
    const p = new Params();
    const r = await this.pool.query(`DELETE FROM ${this.t} WHERE ${filterSql(filter, p)}`, p.values);
    return { acknowledged: true, deletedCount: r.rowCount ?? 0 };
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  aggregate<R = any>(pipeline: Document[]) {
    const run = async (): Promise<R[]> => {
      const stages = [...pipeline];
      const matches: Filter[] = [];
      while (stages[0]?.$match) matches.push(stages.shift()!.$match);
      let rows = await this.select(matches.length ? { $and: matches } : {});
      for (const st of stages) {
        const [op, spec] = Object.entries(st)[0];
        if (op === '$group') rows = runGroup(rows, spec);
        else if (op === '$project') rows = runProject(rows, spec);
        else if (op === '$sort') rows = rows.sort((a, b) => Object.entries(spec as Document).reduce((r, [k, d]) => r || cmp(getPath(a, k), getPath(b, k)) * (d === -1 ? -1 : 1), 0));
        else if (op === '$limit') rows = rows.slice(0, spec);
        else if (op === '$skip') rows = rows.slice(spec);
        else if (op === '$count') rows = [{ [spec]: rows.length }];
        else throw new Error(`Nepodporovaná fáze agregace ${op}`);
      }
      return rows as R[];
    };
    return { toArray: run };
  }

  // ---------------------------------------------------------------- indexy

  private idxName(name: string) {
    const full = `${this.collectionName}__${name}`;
    if (full.length <= 63) return full;
    let h = 0;
    for (const ch of full) h = (h * 31 + ch.charCodeAt(0)) | 0;
    return `${full.slice(0, 50)}_${(h >>> 0).toString(36)}`;
  }
  async createIndex(keys: Record<string, 1 | -1 | 'text'>, opts: { name?: string; unique?: boolean; sparse?: boolean; partialFilterExpression?: Filter; expireAfterSeconds?: number } = {}) {
    const entries = Object.entries(keys);
    const name = opts.name ?? entries.map(([k, v]) => `${k}_${v}`).join('_');
    // Fulltext a TTL se řeší aplikačně (vyhledávání ILIKE/regex, úklid plánovačem).
    if (entries.some(([, v]) => v === 'text') || opts.expireAfterSeconds !== undefined) return name;
    await this.ensure();
    const cols = entries.map(([k, v]) => (k === '_id' ? 'id' : `${tp(k)}${v === -1 ? ' DESC' : ''}`)).join(', ');
    const where: string[] = [];
    if (opts.partialFilterExpression) {
      for (const [f, cond] of Object.entries(opts.partialFilterExpression)) {
        if (isPlainObject(cond) && cond.$type === 'string') where.push(`jsonb_typeof(${jp(f)}) = 'string'`);
        else if (typeof cond === 'string' && /^[\w-]+$/.test(cond)) where.push(`${tp(f)} = '${cond}'`);
        else throw new Error('Nepodporovaný partialFilterExpression');
      }
    }
    if (opts.sparse) for (const [k] of entries) where.push(`${jp(k)} IS NOT NULL`);
    const sql = `CREATE ${opts.unique ? 'UNIQUE ' : ''}INDEX IF NOT EXISTS ${qi(this.idxName(name))} ON ${this.t} (${cols})${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`;
    try {
      await this.pool.query(sql);
    } catch (e) {
      const err = e as { code?: string };
      // Souběžné vytváření stejného indexu (více procesů) – index už existuje.
      if (err.code !== '23505' && err.code !== '42P07') throw e;
    }
    return name;
  }
  async indexes() {
    await this.ensure();
    const r = await this.pool.query(
      `SELECT c.relname AS name, i.indisunique AS unique FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_class t ON t.oid = i.indrelid JOIN pg_namespace n ON n.oid = t.relnamespace WHERE n.nspname = $1 AND t.relname = $2`,
      [this.d.schema, this.collectionName],
    );
    const prefix = `${this.collectionName}__`;
    return r.rows.map((x) => ({ name: x.name === `${this.collectionName}_pkey` ? '_id_' : String(x.name).replace(prefix, ''), unique: x.unique as boolean }));
  }
  async dropIndex(name: string) {
    await this.pool.query(`DROP INDEX IF EXISTS ${qi(this.d.schema)}.${qi(this.idxName(name))}`);
  }
}

/** Pomocné pro testy: přímý přístup k převodu filtru. */
export const _internal = { filterSql, Params, applyUpdate };
