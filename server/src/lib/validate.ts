import { z } from 'zod';
import { badRequest } from './errors.js';

export function parse<S extends z.ZodType>(schema: S, data: unknown): z.infer<S> {
  const r = schema.safeParse(data);
  if (!r.success) {
    throw badRequest(
      'VALIDATION',
      'Neplatné údaje',
      r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    );
  }
  return r.data;
}

/** Kontrola IČO (8 číslic, kontrolní součet dle ARES). */
export function isValidIco(ico: string): boolean {
  if (!/^\d{8}$/.test(ico)) return false;
  let sum = 0;
  for (let i = 0; i < 7; i++) sum += Number(ico[i]) * (8 - i);
  const mod = sum % 11;
  const check = mod === 0 ? 1 : mod === 1 ? 0 : 11 - mod;
  return check === Number(ico[7]);
}

export const zEmail = z.string().trim().toLowerCase().pipe(z.email({ message: 'Neplatný e-mail' }));
export const zPassword = z
  .string()
  .min(10, 'Heslo musí mít alespoň 10 znaků')
  .max(200)
  .refine((p) => /[A-Za-z]/.test(p) && /\d/.test(p), 'Heslo musí obsahovat písmena i číslice');
export const zColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Barva ve formátu #RRGGBB');
export const zDate = z.coerce.date();

/** Z libovolného textu udělá kód: bez diakritiky, malá písmena, ostatní znaky → „-“. */
export function slugify(s: string, max = 30) {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/, '');
}
/** Kód zadaný uživatelem se tiše upraví (žádná chyba kvůli „/“, mezerám, diakritice…). */
export const zSlug = z.string().transform((s) => slugify(s));
/** Telefon: povolí mezery, pomlčky, závorky – uloží se jen číslice (a případné + na začátku). */
export const zPhone = z
  .string()
  .transform((s) => s.trim().replace(/(?!^\+)[^\d]/g, ''))
  .pipe(z.string().regex(/^\+?\d{9,15}$/, 'Telefon musí mít alespoň 9 číslic'));
/** PSČ: „46001“, „460 01“ i „460-01“ → „460 01“. */
export const zZip = z
  .string()
  .transform((s) => s.replace(/\D/g, ''))
  .pipe(z.string().regex(/^\d{5}$/, 'PSČ má 5 číslic'))
  .transform((s) => `${s.slice(0, 3)} ${s.slice(3)}`);
/** IČO: mezery se ignorují. */
export const zIcoInput = z.string().transform((s) => s.replace(/\s/g, ''));
export const zMoney = z.number().min(0).max(10_000_000);

export function escapeRegex(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
