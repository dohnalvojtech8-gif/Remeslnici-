import { useState } from 'react';
import { Alert, Empty, Loading, PageHead, useToast } from '../../components/ui';
import { api, errorText } from '../../lib/api';
import { date, money } from '../../lib/format';
import { useApi } from '../../lib/useApi';

export interface Offer {
  id: string; title: string; description: string | null; category: string; categoryLabel: string; supplier: string;
  price: number | null; promoPrice: number | null; unit: string | null; url: string | null; imageUrl: string | null;
  regions: string[]; city: string | null; validFrom: string | null; validTo: string | null; sponsored: boolean; isPromo: boolean; nearby?: boolean;
  active?: boolean; clicks?: number; createdAt?: string;
}
export const OFFER_CATEGORIES = [
  { id: 'material', label: 'Stavební materiál' }, { id: 'tools', label: 'Nářadí' }, { id: 'equipment', label: 'Vybavení' },
  { id: 'safety', label: 'Ochranné pomůcky' }, { id: 'services', label: 'Služby' },
];

/**
 * Produkty a nabídky (sekce 14): samostatná záložka, kterou uživatel otevírá dobrovolně.
 * Žádná reklama na dashboardu, žádná vyskakovací okna ani vynucená upozornění.
 */
export function Offers() {
  const toast = useToast();
  const [f, setF] = useState({ category: '', nearby: false, promo: false, search: '' });
  const qs = new URLSearchParams();
  if (f.category) qs.set('category', f.category);
  if (f.nearby) qs.set('nearby', 'true');
  if (f.promo) qs.set('promo', 'true');
  if (f.search.trim()) qs.set('search', f.search.trim());
  const { data, error } = useApi<{ items: Offer[]; city: string }>(`/company/offers${qs.size ? `?${qs}` : ''}`);
  const open = async (o: Offer) => {
    try {
      const r = await api.post<{ url: string | null }>(`/company/offers/${o.id}/open`);
      if (r.url) window.open(r.url, '_blank', 'noopener,noreferrer');
    } catch (e) {
      toast(errorText(e), 'error');
    }
  };
  return (
    <>
      <PageHead eyebrow="Produkty a nabídky" title="Nabídky partnerů">
        <p className="muted small">Obchodní nabídky dodavatelů materiálu, nářadí a služeb. Všechny položky na této stránce jsou <strong>komerční sdělení</strong> partnerů platformy. Do vaší práce ani na přehled se nikdy nevkládají.</p>
      </PageHead>
      <div className="filters">
        <label className="sr-only" htmlFor="of-s">Hledat</label>
        <input id="of-s" type="search" placeholder="Hledat produkt nebo dodavatele…" value={f.search} onChange={(e) => setF({ ...f, search: e.target.value })} />
        <label className="sr-only" htmlFor="of-c">Kategorie</label>
        <select id="of-c" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
          <option value="">Všechny kategorie</option>
          {OFFER_CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>
        <label className="check"><input type="checkbox" checked={f.nearby} onChange={(e) => setF({ ...f, nearby: e.target.checked })} /> V okolí{data?.city ? ` (${data.city})` : ''}</label>
        <label className="check"><input type="checkbox" checked={f.promo} onChange={(e) => setF({ ...f, promo: e.target.checked })} /> Jen akce</label>
      </div>
      {error && <Alert kind="error">{error}</Alert>}
      {!data ? <Loading /> : !data.items.length ? <Empty>Pro zvolený filtr nejsou žádné nabídky.</Empty> : (
        <div className="offer-grid">
          {data.items.map((o) => (
            <article key={o.id} className="offer">
              <div className="offer-tag">{o.sponsored ? 'Komerční sdělení' : 'Nabídka partnera'} · {o.categoryLabel}</div>
              {o.imageUrl && <img src={o.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" />}
              <h3>{o.title}</h3>
              <div className="muted small">{o.supplier}{o.city ? ` · ${o.city}` : ''}{o.nearby ? ' · v okolí' : ''}</div>
              {o.description && <p className="small">{o.description}</p>}
              <div className="offer-price">
                {o.isPromo && o.promoPrice != null ? (
                  <><strong className="copper-text">{money(o.promoPrice)}</strong>{o.price != null && <s className="muted small">{money(o.price)}</s>}</>
                ) : o.price != null ? <strong>{money(o.price)}</strong> : <span className="muted small">Cena na dotaz</span>}
                {o.unit && <span className="muted small">/ {o.unit}</span>}
              </div>
              {o.validTo && <div className="small muted">Platí do {date(o.validTo)}</div>}
              {o.url && <button className="btn secondary small" onClick={() => void open(o)}>Zobrazit u dodavatele ↗</button>}
            </article>
          ))}
        </div>
      )}
    </>
  );
}
