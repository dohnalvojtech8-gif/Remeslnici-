import { useEffect, useState } from 'react';
import { api } from '../lib/api';

interface Win { id: string; from: string; to: string; message: string; readOnly: boolean; active: boolean }

const fmt = (d: string) => new Date(d).toLocaleString('cs-CZ', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Upozornění na plánovanou nebo probíhající servisní odstávku (kontrola každých 5 minut). */
export function MaintenanceBanner({ app = false }: { app?: boolean }) {
  const [items, setItems] = useState<Win[]>([]);
  const [hidden, setHidden] = useState<string[]>(() => JSON.parse(sessionStorage.getItem('maint-hidden') ?? '[]'));
  useEffect(() => {
    let alive = true;
    const load = () => api.get<{ items: Win[] }>('/public/maintenance').then((r) => alive && setItems(r.items)).catch(() => null);
    void load();
    const t = window.setInterval(load, 5 * 60_000);
    return () => { alive = false; window.clearInterval(t); };
  }, []);
  const w = items.find((x) => x.active || !hidden.includes(x.id));
  if (!w) return null;
  const hide = () => { const n = [...hidden, w.id]; setHidden(n); sessionStorage.setItem('maint-hidden', JSON.stringify(n)); };
  return (
    <div className={`maint-banner ${w.active ? 'active' : ''} ${app ? 'in-app' : ''}`} role="status">
      <div>
        <strong>{w.active ? 'Probíhá servisní odstávka' : 'Plánovaná servisní odstávka'}</strong> {fmt(w.from)} – {fmt(w.to)}. {w.message}
        {w.readOnly && <span> {w.active ? (app ? 'Zápisy se uloží v telefonu a odešlou se po skončení.' : 'Změny teď nelze ukládat.') : 'Během ní bude systém jen pro čtení.'}</span>}
      </div>
      {!w.active && <button className="btn ghost small" onClick={hide} aria-label="Skrýt upozornění">Skrýt</button>}
    </div>
  );
}
