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
export const zMoney = z.number().min(0).max(10_000_000);

export function escapeRegex(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
