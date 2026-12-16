import { useEffect, useState } from 'react';
import { api, upload } from './api';

export interface ReceiptSuggestion {
  supplier: string | null; supplierIco: string | null; date: string | null; total: number | null;
  vatRate: number | null; category: string; description: string | null;
}

const TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf'];
let cached: boolean | null = null;

/**
 * Automatické vytěžení údajů z fotky účtenky (Claude na serveru).
 * Funguje jen online a jen když má server zapnuté AI; jinak se údaje vyplní ručně.
 * Výsledek je vždy jen návrh – zaměstnanec ho zkontroluje před odesláním.
 */
export function useReceiptAi() {
  const [available, setAvailable] = useState(cached ?? false);
  const [state, setState] = useState<'idle' | 'reading' | 'done' | 'failed'>('idle');
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    if (cached !== null) return;
    api.get<{ available: boolean }>('/company/receipts/extract').then((r) => { cached = r.available; setAvailable(r.available); }).catch(() => null);
  }, []);
  const read = async (file: File): Promise<ReceiptSuggestion | null> => {
    if (!available || !navigator.onLine || !TYPES.includes(file.type)) return null;
    setState('reading');
    setMessage(null);
    try {
      const r = await upload<{ suggestion: ReceiptSuggestion }>('/company/receipts/extract', file);
      setState('done');
      setMessage('Údaje jsme vyčetli z účtenky – před odesláním je prosím zkontrolujte.');
      return r.suggestion;
    } catch (e) {
      setState('failed');
      setMessage(e instanceof Error ? e.message : 'Účtenku se nepodařilo přečíst – vyplňte údaje ručně.');
      return null;
    }
  };
  return { available, state, message, read };
}

/** Doplní jen prázdná pole formuláře (co už uživatel napsal, se nepřepisuje). */
export function mergeSuggestion<T extends { amount: string; date: string; description: string; supplier: string; category: string; vatRate?: string }>(f: T, s: ReceiptSuggestion, today: string): T {
  return {
    ...f,
    amount: f.amount || (s.total != null ? String(s.total) : ''),
    date: s.date && (!f.date || f.date === today) ? s.date : f.date,
    description: f.description || s.description || '',
    supplier: f.supplier || s.supplier || '',
    category: s.category && s.category !== 'other' && f.category === 'material' ? s.category : f.category,
    ...(f.vatRate !== undefined ? { vatRate: f.vatRate || (s.vatRate != null ? String(s.vatRate) : '') } : {}),
  };
}
