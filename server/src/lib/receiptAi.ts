import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import { config } from '../config.js';

/**
 * Vytěžení údajů z fotky / PDF účtenky (sekce 12). Výsledek je jen NÁVRH:
 * zaměstnanec ho ve formuláři výdaje zkontroluje a teprve pak uloží.
 * Funguje jen s ANTHROPIC_API_KEY; bez něj se údaje vyplní ručně.
 */
const CATEGORIES = ['material', 'fuel', 'tools', 'transport', 'food', 'accommodation', 'services', 'other'] as const;

const Receipt = z.object({
  isReceipt: z.boolean().describe('true, pokud jde o účtenku, paragon nebo fakturu'),
  supplier: z.string().nullable().describe('Název obchodu / dodavatele'),
  supplierIco: z.string().nullable().describe('IČO dodavatele (8 číslic), pokud je uvedeno'),
  date: z.string().nullable().describe('Datum nákupu ve formátu YYYY-MM-DD'),
  total: z.number().nullable().describe('Celková zaplacená částka včetně DPH v Kč'),
  vatRate: z.number().nullable().describe('Převažující sazba DPH v procentech (21, 12 nebo 0), pokud je uvedena'),
  category: z.enum(CATEGORIES).describe('Kategorie výdaje: material = stavební materiál, fuel = pohonné hmoty, tools = nářadí, transport = doprava/parkování/mýto, food = jídlo, accommodation = ubytování, services = služby, other = ostatní'),
  description: z.string().nullable().describe('Stručný popis nákupu česky, max. 80 znaků'),
});
export type ReceiptExtraction = Omit<z.infer<typeof Receipt>, 'isReceipt'>;

const SYSTEM = `Čteš české účtenky, paragony a faktury řemeslníků. Vrať jen údaje, které na dokladu skutečně jsou – nic nedomýšlej.
Částky jsou v Kč. Pokud něco nelze přečíst, vrať null.`;

export const RECEIPT_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf'] as const;

let client: Anthropic | null = null;
export const receiptAiAvailable = () => !!config.ai.anthropicKey;

export async function extractReceipt(data: Buffer, contentType: (typeof RECEIPT_TYPES)[number]): Promise<ReceiptExtraction | null> {
  client ??= new Anthropic({ apiKey: config.ai.anthropicKey, timeout: 90_000, maxRetries: 2 });
  const b64 = data.toString('base64');
  const doc = contentType === 'application/pdf'
    ? { type: 'document' as const, source: { type: 'base64' as const, media_type: 'application/pdf' as const, data: b64 } }
    : { type: 'image' as const, source: { type: 'base64' as const, media_type: contentType, data: b64 } };
  const response = await client.beta.messages.parse({
    model: config.ai.model,
    max_tokens: 2000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low', format: betaZodOutputFormat(Receipt) },
    system: SYSTEM,
    messages: [{ role: 'user', content: [doc, { type: 'text', text: 'Vytěž údaje z tohoto dokladu.' }] }],
  });
  if (response.stop_reason === 'refusal') throw new Error('Model doklad odmítl zpracovat');
  const out = response.parsed_output;
  if (!out) throw new Error('Model nevrátil platný výsledek');
  if (!out.isReceipt) return null;
  return sanitizeReceipt(out);
}

/** Kontrola rozumnosti hodnot z modelu (nikdy nevěříme výstupu bez ověření). */
export function sanitizeReceipt(o: Omit<z.infer<typeof Receipt>, 'isReceipt'>): ReceiptExtraction {
  const d = o.date && /^\d{4}-\d{2}-\d{2}$/.test(o.date) ? new Date(`${o.date}T00:00:00Z`) : null;
  const dateOk = d && !Number.isNaN(d.getTime()) && d.getTime() <= Date.now() + 86_400_000 && d.getTime() > Date.now() - 400 * 86_400_000;
  return {
    supplier: o.supplier?.trim().slice(0, 120) || null,
    supplierIco: o.supplierIco && /^\d{8}$/.test(o.supplierIco.replace(/\s/g, '')) ? o.supplierIco.replace(/\s/g, '') : null,
    date: dateOk ? o.date : null,
    total: o.total != null && o.total > 0 && o.total < 10_000_000 ? Math.round(o.total * 100) / 100 : null,
    vatRate: o.vatRate != null && [0, 12, 21].includes(o.vatRate) ? o.vatRate : null,
    category: CATEGORIES.includes(o.category) ? o.category : 'other',
    description: o.description?.trim().slice(0, 80) || null,
  };
}
