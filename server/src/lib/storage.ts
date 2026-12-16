import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { config } from '../config.js';

/**
 * Objektové úložiště souborů. Klíče jsou vždy prefixované tenantId,
 * takže soubory jednotlivých firem jsou oddělené i na úrovni úložiště.
 * Ovladač „s3“ funguje s libovolným S3 kompatibilním úložištěm
 * (AWS S3, Cloudflare R2, MinIO, Wasabi…), „local“ ukládá na disk.
 */
export interface Storage {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
}

class LocalStorage implements Storage {
  constructor(private root: string) {}
  private file(key: string) {
    const p = path.resolve(this.root, key);
    if (!p.startsWith(path.resolve(this.root) + path.sep)) throw new Error('Neplatný klíč souboru');
    return p;
  }
  async put(key: string, body: Buffer) {
    const f = this.file(key);
    await fs.mkdir(path.dirname(f), { recursive: true });
    await fs.writeFile(f, body);
  }
  async get(key: string) {
    return fs.readFile(this.file(key));
  }
  async delete(key: string) {
    await fs.rm(this.file(key), { force: true });
  }
}

class S3Storage implements Storage {
  private client = new S3Client({
    region: config.storage.s3Region,
    endpoint: config.storage.s3Endpoint || undefined,
    forcePathStyle: !!config.storage.s3Endpoint,
    credentials: config.storage.s3AccessKey ? { accessKeyId: config.storage.s3AccessKey, secretAccessKey: config.storage.s3SecretKey } : undefined,
  });
  async put(key: string, body: Buffer, contentType: string) {
    await this.client.send(new PutObjectCommand({ Bucket: config.storage.s3Bucket, Key: key, Body: body, ContentType: contentType, ServerSideEncryption: 'AES256' }));
  }
  async get(key: string) {
    const r = await this.client.send(new GetObjectCommand({ Bucket: config.storage.s3Bucket, Key: key }));
    return Buffer.from(await r.Body!.transformToByteArray());
  }
  async delete(key: string) {
    await this.client.send(new DeleteObjectCommand({ Bucket: config.storage.s3Bucket, Key: key }));
  }
}

let instance: Storage | null = null;
export function storage(): Storage {
  instance ??= config.storage.driver === 's3' ? new S3Storage() : new LocalStorage(config.storage.localDir);
  return instance;
}

export function newKey(tenantId: string, ext: string) {
  return `${tenantId}/${new Date().toISOString().slice(0, 7)}/${crypto.randomUUID()}${ext}`;
}
