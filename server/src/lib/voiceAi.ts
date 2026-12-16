import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import { config } from '../config.js';
import type { VoiceExtraction } from '../types.js';

/**
 * Zpracování hlasového zápisu ze stavby: z přepisu řeči vytáhne shrnutí práce,
 * hodiny, spotřebovaný materiál a problémy. Výsledek je vždy jen NÁVRH –
 * zaměstnanec ho v aplikaci zkontroluje a potvrdí, teprve pak se uloží.
 *
 * S ANTHROPIC_API_KEY použije Claude (strukturovaný výstup), jinak
 * jednoduchý pravidlový parser. Chyba AI nikdy nezablokuje zápis.
 */

const Extraction = z.object({
  summary: z.string().describe('Stručný věcný popis provedené práce v češtině, 1–3 věty'),
  hours: z.number().nullable().describe('Odpracované hodiny, pokud zazněly, jinak null'),
  materials: z
    .array(z.object({ name: z.string(), qty: z.number(), unit: z.string().describe('jednotka, např. ks, m, m2, m3, kg, pytel, l') }))
    .describe('Spotřebovaný materiál, jen pokud zazněl s množstvím'),
  issues: z.string().nullable().describe('Problémy, vady, chybějící věci nebo potřeby; jinak null'),
});

const SYSTEM = `Zpracováváš hlasové zápisy řemeslníků ze stavby (přepis řeči do textu, může obsahovat chyby rozpoznávání).
Vrať jen to, co v zápisu skutečně zaznělo – nic nedomýšlej. Číslovky převeď na čísla.
Pokud je v seznamu známých materiálů odpovídající položka, použij přesně její název a jednotku.`;

let client: Anthropic | null = null;

export function aiAvailable() {
  return !!config.ai.anthropicKey;
}

export async function extractWithAi(transcript: string, knownMaterials: { name: string; unit: string }[]): Promise<VoiceExtraction> {
  client ??= new Anthropic({ apiKey: config.ai.anthropicKey, timeout: 60_000, maxRetries: 2 });
  const known = knownMaterials.slice(0, 300).map((m) => `- ${m.name} (${m.unit})`).join('\n') || '(žádné)';
  const response = await client.beta.messages.parse({
    model: config.ai.model,
    max_tokens: 4000,
    // Při odmítnutí odpovědi bezpečnostním filtrem API automaticky zkusí záložní model.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low', format: betaZodOutputFormat(Extraction) },
    system: SYSTEM,
    messages: [{ role: 'user', content: `Známé materiály firmy:\n${known}\n\nPřepis hlasového zápisu:\n"""${transcript}"""` }],
  });
  if (response.stop_reason === 'refusal') throw new Error('Model zápis odmítl zpracovat');
  const out = response.parsed_output;
  if (!out) throw new Error('Model nevrátil platný výsledek');
  return {
    summary: out.summary.trim().slice(0, 3000),
    hours: out.hours != null && out.hours > 0 && out.hours <= 24 ? Math.round(out.hours * 4) / 4 : null,
    materials: out.materials.filter((m) => m.name.trim() && m.qty > 0 && m.qty < 1_000_000).slice(0, 50).map((m) => ({ name: m.name.trim().slice(0, 120), qty: m.qty, unit: m.unit.trim().slice(0, 20) || 'ks' })),
    issues: out.issues?.trim().slice(0, 2000) || null,
  };
}

const NUM_WORDS: Record<string, number> = {
  jeden: 1, jedna: 1, jedno: 1, dva: 2, dvě: 2, tři: 3, čtyři: 4, pět: 5, šest: 6, sedm: 7, osm: 8, devět: 9, deset: 10,
  jedenáct: 11, dvanáct: 12, patnáct: 15, dvacet: 20, třicet: 30, padesát: 50, sto: 100, půl: 0.5,
};
const UNITS: [RegExp, string][] = [
  [/^(ks|kus|kusy|kusů|kusu)$/, 'ks'],
  [/^(m|metr|metry|metrů|metru)$/, 'm'],
  [/^(m2|metrů čtverečních|čtverečních|čtverečních metrů)$/, 'm2'],
  [/^(m3|kubík|kubíky|kubíků|kubíku)$/, 'm3'],
  [/^(kg|kilo|kila|kil)$/, 'kg'],
  [/^(pytel|pytle|pytlů|pytlu)$/, 'pytel'],
  [/^(l|litr|litry|litrů|litru)$/, 'l'],
  [/^(bal|balení)$/, 'bal'],
];

function num(s: string) {
  const n = Number(s.replace(',', '.'));
  return Number.isFinite(n) ? n : (NUM_WORDS[s.toLowerCase()] ?? null);
}

/** Shoda názvu materiálu i v jiném pádě (malta / malty / maltu). */
function sameWord(a: string, b: string) {
  const x = a.toLowerCase().trim();
  const y = b.toLowerCase().trim();
  if (x.includes(y) || y.includes(x)) return true;
  const stem = (w: string) => w.slice(0, Math.max(3, w.length - 2));
  return stem(x) === stem(y) || x.startsWith(stem(y)) || y.startsWith(stem(x));
}

/** Záložní pravidlový parser (bez AI): hodiny, „X jednotek materiálu“, problémy. */
export function extractWithRules(transcript: string, knownMaterials: { name: string; unit: string }[]): VoiceExtraction {
  const text = transcript.replace(/\s+/g, ' ').trim();
  let hours: number | null = null;
  const h = text.match(/(\d+(?:[.,]\d+)?|\p{L}+)\s*(?:a půl\s*)?(?:hodin|hodiny|hodinu|h)\b/iu);
  if (h) {
    const n = num(h[1]);
    if (n != null && n > 0 && n <= 24) hours = n + (/a půl/i.test(h[0]) ? 0.5 : 0);
  }
  const materials: VoiceExtraction['materials'] = [];
  const rx = /(\d+(?:[.,]\d+)?|\p{L}+)\s+(ks|kus\p{L}*|metr\p{L}*|m2|m3|m|kubík\p{L}*|kg|kil\p{L}*|pyt\p{L}*|litr\p{L}*|l|balení)\s+([\p{L}\d][\p{L}\d .\-]{1,60}?)(?=[,.;]|\s+a\s|\s+(?:a|pak|potom|taky|také)\b|$)/giu;
  for (const m of text.matchAll(rx)) {
    const qty = num(m[1]);
    if (qty == null || qty <= 0) continue;
    const unit = UNITS.find(([r]) => r.test(m[2].toLowerCase()))?.[1] ?? m[2].toLowerCase();
    const raw = m[3].trim();
    const known = knownMaterials.find((k) => sameWord(raw, k.name));
    materials.push({ name: known?.name ?? raw, qty, unit: known?.unit ?? unit });
  }
  const issue = text.match(/(?:problém|chybí|chybělo|vada|poškozen\p{L}*|nefunguje|potřebujeme|došl\p{L}*)[^.]*\.?/iu);
  return { summary: text.slice(0, 3000), hours, materials: materials.slice(0, 50), issues: issue ? issue[0].trim() : null };
}

export async function extract(transcript: string, knownMaterials: { name: string; unit: string }[]) {
  if (aiAvailable()) {
    try {
      return { extracted: await extractWithAi(transcript, knownMaterials), processor: 'ai' as const, error: null };
    } catch (e) {
      console.error('voice AI failed', e);
      return { extracted: extractWithRules(transcript, knownMaterials), processor: 'rules' as const, error: 'AI zpracování selhalo, použit jednoduchý rozbor – zkontrolujte údaje' };
    }
  }
  return { extracted: extractWithRules(transcript, knownMaterials), processor: 'rules' as const, error: null };
}
