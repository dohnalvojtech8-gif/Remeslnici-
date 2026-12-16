import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ObjectId } from '../lib/docstore.js';
import { getDb } from '../db.js';
import { recordEvent } from '../lib/metrics.js';

/**
 * Verze a historie nasazení (sekce 3.12). Při každém startu serveru se porovná
 * verze + commit s posledním záznamem; změna = nové nasazení (zapíše se i do
 * systémových událostí monitoringu).
 */
export interface Deployment { _id?: ObjectId; version: string; gitSha: string | null; node: string; startedAt: Date; host: string | null }
export const deploymentsCol = () => getDb().collection<Deployment>('deployments');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

export function appVersion(): string {
  if (process.env.APP_VERSION) return process.env.APP_VERSION;
  try {
    return (JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string }).version;
  } catch {
    return '0.0.0';
  }
}

export async function recordDeployment(now = new Date()) {
  const version = appVersion();
  const gitSha = (process.env.GIT_SHA ?? process.env.RENDER_GIT_COMMIT ?? process.env.SOURCE_VERSION ?? '').slice(0, 40) || null;
  const last = await deploymentsCol().find({}).sort({ startedAt: -1 }).limit(1).next();
  if (last && last.version === version && last.gitSha === gitSha) return null;
  const d: Deployment = { version, gitSha, node: process.version, startedAt: now, host: process.env.HOSTNAME ?? null };
  await deploymentsCol().insertOne(d);
  await recordEvent({ type: 'deploy', message: `Nasazena verze ${version}${gitSha ? ` (${gitSha.slice(0, 7)})` : ''}${last ? `, předchozí ${last.version}` : ''}` });
  return d;
}

export interface ChangelogEntry { version: string; date: string | null; title: string | null; sections: { name: string; items: string[] }[] }

/** Záznam změn z CHANGELOG.md (Keep a Changelog) pro přehled verzí v Superadminu. */
export function readChangelog(file = path.join(root, 'CHANGELOG.md')): ChangelogEntry[] {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const out: ChangelogEntry[] = [];
  let cur: ChangelogEntry | null = null;
  let sec: { name: string; items: string[] } | null = null;
  for (const line of text.split('\n')) {
    const h2 = /^## \[([^\]]+)\](?:\s*[–-]\s*(\d{4}-\d{2}-\d{2}))?(?:\s*·\s*(.+))?/.exec(line);
    if (h2) {
      cur = { version: h2[1], date: h2[2] ?? null, title: h2[3]?.trim() ?? null, sections: [] };
      out.push(cur);
      sec = null;
      continue;
    }
    const h3 = /^### (.+)/.exec(line);
    if (h3 && cur) {
      sec = { name: h3[1].trim(), items: [] };
      cur.sections.push(sec);
      continue;
    }
    const li = /^- (.+)/.exec(line);
    if (li && sec) sec.items.push(li[1].replace(/\*\*/g, '').replace(/`/g, '').trim());
  }
  return out;
}
