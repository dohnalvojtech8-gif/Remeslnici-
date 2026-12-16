import path from 'node:path';
import express, { Router, type Request } from 'express';
import type { ObjectId } from '../lib/docstore.js';
import { z } from 'zod';
import { config } from '../config.js';
import { audit } from '../lib/audit.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import { oidParam } from '../lib/projectAccess.js';
import { newKey, storage } from '../lib/storage.js';
import { parse } from '../lib/validate.js';
import type { FileLinkKind, StoredFile } from '../types.js';

/**
 * Soubory (fotky, dokumenty, účtenky, hlasové záznamy). Data leží v objektovém
 * úložišti pod prefixem tenantId, metadata v kolekci `files`. Přístup k souboru
 * se vždy odvozuje od přístupu k entitě, ke které soubor patří.
 */
export const filesRouter = Router();

export const ALLOWED_TYPES: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/heic': '.heic',
  'application/pdf': '.pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'text/plain': '.txt',
  'audio/webm': '.webm',
  'audio/ogg': '.ogg',
  'audio/mp4': '.m4a',
  'audio/mpeg': '.mp3',
  'audio/wav': '.wav',
};

/** Kontrola obsahu podle „magic bytes“ – nespoléháme jen na hlavičku Content-Type. */
function sniff(buf: Buffer, declared: string): boolean {
  const hex = buf.subarray(0, 12).toString('hex');
  switch (declared) {
    case 'image/jpeg':
      return hex.startsWith('ffd8ff');
    case 'image/png':
      return hex.startsWith('89504e47');
    case 'image/webp':
      return hex.startsWith('52494646') && buf.subarray(8, 12).toString() === 'WEBP';
    case 'image/heic':
      return buf.subarray(4, 8).toString() === 'ftyp';
    case 'application/pdf':
      return buf.subarray(0, 5).toString() === '%PDF-';
    case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
    case 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
      return hex.startsWith('504b0304');
    case 'audio/webm':
      return hex.startsWith('1a45dfa3');
    case 'audio/ogg':
      return buf.subarray(0, 4).toString() === 'OggS';
    case 'audio/mp4':
      return buf.subarray(4, 8).toString() === 'ftyp';
    case 'audio/mpeg':
      return hex.startsWith('494433') || hex.startsWith('fff');
    case 'audio/wav':
      return buf.subarray(0, 4).toString() === 'RIFF';
    case 'text/plain':
      return !buf.subarray(0, 512).includes(0);
    default:
      return false;
  }
}

export type FileAction = 'read' | 'upload' | 'delete';
type Access = (req: Request, linkId: ObjectId, action: FileAction, ctx: { file?: StoredFile; category?: StoredFile['category'] }) => Promise<void>;
const accessCheckers = new Map<FileLinkKind, Access>();

/** Moduly registrují, jak ověřit přístup k souborům svých entit. */
export function registerFileAccess(kind: FileLinkKind, check: Access) {
  accessCheckers.set(kind, check);
}

async function checkAccess(req: Request, kind: FileLinkKind, id: ObjectId, action: FileAction, ctx: { file?: StoredFile; category?: StoredFile['category'] } = {}) {
  const check = accessCheckers.get(kind);
  if (!check) throw badRequest('INVALID_LINK', 'Neznámý typ přílohy');
  await check(req, id, action, ctx);
}

function categoryFor(contentType: string, requested?: StoredFile['category']): StoredFile['category'] {
  if (requested) return requested;
  if (contentType.startsWith('image/')) return 'photo';
  if (contentType.startsWith('audio/')) return 'audio';
  return 'document';
}

/** Uloží nahraný soubor (sdíleno i s ostatními moduly, např. hlasové zápisy). */
export async function saveFile(req: Request, body: Buffer, contentType: string, name: string, link: StoredFile['link'], category?: StoredFile['category']) {
  const ct = contentType.split(';')[0].trim().toLowerCase();
  const ext = ALLOWED_TYPES[ct];
  if (!ext) throw badRequest('FILE_TYPE', 'Nepodporovaný typ souboru');
  if (!body.length) throw badRequest('FILE_EMPTY', 'Soubor je prázdný');
  if (body.length > config.storage.maxFileMb * 1024 * 1024) throw badRequest('FILE_TOO_LARGE', `Maximální velikost souboru je ${config.storage.maxFileMb} MB`);
  if (!sniff(body, ct)) throw badRequest('FILE_CONTENT', 'Obsah souboru neodpovídá jeho typu');
  // Limit úložiště z tarifu.
  const [used] = await req.scope!.aggregate<{ total: number }>('files', [{ $match: { deletedAt: null } }, { $group: { _id: null, total: { $sum: '$size' } } }]).toArray();
  if ((used?.total ?? 0) + body.length > req.tenant!.limits.storageMb * 1024 * 1024) throw forbidden('STORAGE_LIMIT', 'Bylo dosaženo limitu úložiště vašeho tarifu');
  const key = newKey(req.tenant!._id, ext);
  await storage().put(key, body, ct);
  const doc: StoredFile = {
    tenantId: req.tenant!._id,
    key,
    name: path.basename(name).replace(/[^\p{L}\p{N}._ -]/gu, '_').slice(0, 120) || `soubor${ext}`,
    contentType: ct,
    size: body.length,
    category: categoryFor(ct, category),
    link,
    uploadedBy: req.user!._id,
    createdAt: new Date(),
    deletedAt: null,
  };
  const r = await req.scope!.insertOne<StoredFile>('files', doc);
  return { ...doc, _id: r.insertedId };
}

export function publicFile(f: StoredFile, uploaderName?: string) {
  return {
    id: f._id!.toHexString(),
    name: f.name,
    contentType: f.contentType,
    size: f.size,
    category: f.category,
    link: { kind: f.link.kind, id: f.link.id.toHexString() },
    uploadedBy: f.uploadedBy.toHexString(),
    uploaderName: uploaderName ?? null,
    createdAt: f.createdAt,
    url: `/api/v1/company/files/${f._id!.toHexString()}`,
  };
}

const zLink = z.object({
  kind: z.enum(['project', 'expense', 'voice', 'worklog', 'ticket']),
  id: z.string().length(24),
  category: z.enum(['photo', 'document', 'receipt', 'audio', 'attachment']).optional(),
  name: z.string().max(200).optional(),
});

filesRouter.post('/files', express.raw({ type: () => true, limit: `${config.storage.maxFileMb}mb` }), async (req, res) => {
  const q = parse(zLink, req.query);
  const id = oidParam(q.id);
  const category = categoryFor((req.get('content-type') ?? '').split(';')[0].trim().toLowerCase(), q.category);
  await checkAccess(req, q.kind, id, 'upload', { category });
  if (!Buffer.isBuffer(req.body)) throw badRequest('FILE_EMPTY', 'Soubor je prázdný');
  const f = await saveFile(req, req.body, req.get('content-type') ?? '', decodeURIComponent(q.name ?? req.get('x-file-name') ?? 'soubor'), { kind: q.kind, id }, category);
  await audit(req.actor!, 'file.uploaded', { tenantId: req.tenant!._id, target: f._id.toHexString(), ip: req.ip, detail: { name: f.name, link: `${q.kind}:${q.id}`, size: f.size } });
  res.status(201).json(publicFile(f));
});

filesRouter.get('/files', async (req, res) => {
  const q = parse(zLink.pick({ kind: true, id: true }).extend({ category: z.string().optional() }), req.query);
  const id = oidParam(q.id);
  await checkAccess(req, q.kind, id, 'read');
  const f: Record<string, unknown> = { 'link.kind': q.kind, 'link.id': id, deletedAt: null };
  if (q.category) f.category = q.category;
  const files = await req.scope!.find<StoredFile>('files', f).sort({ createdAt: -1 }).limit(500).toArray();
  const users = await req.scope!.find<{ _id: ObjectId; firstName: string; lastName: string }>('users', { _id: { $in: files.map((x) => x.uploadedBy) } }).toArray();
  const names = new Map(users.map((u) => [u._id.toHexString(), `${u.firstName} ${u.lastName}`]));
  res.json({ items: files.map((x) => publicFile(x, names.get(x.uploadedBy.toHexString()))) });
});

async function loadFile(req: Request) {
  const f = await req.scope!.findOne<StoredFile>('files', { _id: oidParam(req.params.id), deletedAt: null });
  if (!f) throw notFound('Soubor nenalezen');
  return f;
}

filesRouter.get('/files/:id', async (req, res) => {
  const f = await loadFile(req);
  await checkAccess(req, f.link.kind, f.link.id, 'read', { file: f });
  const body = await storage().get(f.key);
  res.setHeader('Content-Type', f.contentType);
  res.setHeader('Content-Length', String(body.length));
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const inline = f.contentType.startsWith('image/') || f.contentType.startsWith('audio/') || f.contentType === 'application/pdf';
  res.setHeader('Content-Disposition', `${inline && req.query.download !== '1' ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.end(body);
});

filesRouter.delete('/files/:id', async (req, res) => {
  const f = await loadFile(req);
  await checkAccess(req, f.link.kind, f.link.id, 'delete', { file: f });
  // Soft delete – metadata zůstávají pro audit, data se odstraní z úložiště.
  await req.scope!.updateOne<StoredFile>('files', { _id: f._id }, { $set: { deletedAt: new Date() } });
  await storage().delete(f.key).catch(() => undefined);
  await audit(req.actor!, 'file.deleted', { tenantId: req.tenant!._id, target: f._id!.toHexString(), ip: req.ip, detail: { name: f.name, link: `${f.link.kind}:${f.link.id.toHexString()}` } });
  res.status(204).end();
});
