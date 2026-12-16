import { useState, type FormEvent } from 'react';
import { Alert, Badge, DataTable, Field, Loading, Modal, PageHead, useToast } from '../../components/ui';
import { api, errorText } from '../../lib/api';
import { date, money, toInputDate } from '../../lib/format';
import { useApi } from '../../lib/useApi';
import { OFFER_CATEGORIES, type Offer } from '../company/Offers';

/** SUPERADMIN – správa nabídek partnerů (sekce 14). */
export function OffersAdmin() {
  const { data, error, reload } = useApi<{ items: Offer[] }>('/admin/offers');
  const [edit, setEdit] = useState<Partial<Offer> | null>(null);
  const now = Date.now();
  const state = (o: Offer) => {
    if (!o.active) return ['skipped', 'Neaktivní'];
    if (o.validTo && new Date(o.validTo).getTime() < now) return ['expired', 'Prošlá'];
    if (o.validFrom && new Date(o.validFrom).getTime() > now) return ['warn', 'Naplánovaná'];
    return ['ok', 'Zobrazuje se'];
  };
  return (
    <>
      <PageHead eyebrow="Obsah" title="Nabídky partnerů" actions={<button className="btn" onClick={() => setEdit({ category: 'material', sponsored: true, active: true, regions: [] })}>Nová nabídka</button>}>
        <p className="muted small">Nabídky se firmám zobrazují jen v samostatné záložce „Produkty a nabídky“ (modul partner_offers), nikdy na přehledu ani formou vyskakovacích oken. Prokliky se počítají anonymně.</p>
      </PageHead>
      {error && <Alert kind="error">{error}</Alert>}
      {!data ? <Loading /> : (
        <DataTable
          rows={data.items}
          rowKey={(o) => o.id}
          onRowClick={setEdit}
          empty="Zatím nejsou žádné nabídky."
          columns={[
            { head: 'Nabídka', cell: (o) => <><strong>{o.title}</strong><div className="muted small">{o.supplier} · {o.categoryLabel}</div></> },
            { head: 'Cena', num: true, cell: (o) => o.promoPrice != null ? <><span className="copper-text">{money(o.promoPrice)}</span>{o.price != null && <div className="muted small"><s>{money(o.price)}</s></div>}</> : o.price != null ? money(o.price) : '—' },
            { head: 'Lokalita', cell: (o) => <span className="small">{[o.city, ...o.regions].filter(Boolean).join(', ') || 'celá ČR'}</span> },
            { head: 'Platnost', cell: (o) => <span className="small num">{o.validFrom ? date(o.validFrom) : '—'} – {o.validTo ? date(o.validTo) : '—'}</span> },
            { head: 'Stav', cell: (o) => { const [c, l] = state(o); return <Badge status={c} label={l} />; } },
            { head: 'Prokliky', num: true, cell: (o) => o.clicks ?? 0 },
          ]}
          mobile={(o) => ({ title: o.title, meta: [<span key="s">{o.supplier}</span>, <><Badge status={state(o)[0]} label={state(o)[1]} /><span className="num">{o.clicks ?? 0} prokliků</span></>] })}
        />
      )}
      {edit && <OfferModal offer={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void reload(); }} />}
    </>
  );
}

function OfferModal({ offer, onClose, onSaved }: { offer: Partial<Offer>; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const isNew = !offer.id;
  const [f, setF] = useState({
    title: offer.title ?? '', supplier: offer.supplier ?? '', category: offer.category ?? 'material', description: offer.description ?? '',
    price: offer.price?.toString() ?? '', promoPrice: offer.promoPrice?.toString() ?? '', unit: offer.unit ?? '', url: offer.url ?? '', imageUrl: offer.imageUrl ?? '',
    city: offer.city ?? '', regions: (offer.regions ?? []).join(', '), validFrom: toInputDate(offer.validFrom), validTo: toInputDate(offer.validTo),
    active: offer.active ?? true, sponsored: offer.sponsored ?? true,
  });
  const [err, setErr] = useState<string | null>(null);
  const n = (v: string) => (v.trim() === '' ? null : Number(v.replace(',', '.')));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body = {
      title: f.title, supplier: f.supplier, category: f.category, description: f.description || null, price: n(f.price), promoPrice: n(f.promoPrice), unit: f.unit || null,
      url: f.url, imageUrl: f.imageUrl, city: f.city || null, regions: f.regions.split(',').map((x) => x.trim()).filter(Boolean),
      validFrom: f.validFrom || null, validTo: f.validTo || null, active: f.active, sponsored: f.sponsored,
    };
    try {
      if (isNew) await api.post('/admin/offers', body);
      else await api.patch(`/admin/offers/${offer.id}`, body);
      onSaved();
    } catch (e2) {
      setErr(errorText(e2));
    }
  };
  const remove = async () => {
    try {
      await api.del(`/admin/offers/${offer.id}`);
      toast('Nabídka smazána');
      onSaved();
    } catch (e) {
      setErr(errorText(e));
    }
  };
  return (
    <Modal title={isNew ? 'Nová nabídka' : offer.title} onClose={onClose}>
      {err && <Alert kind="error">{err}</Alert>}
      <form onSubmit={submit}>
        <Field label="Název"><input type="text" required minLength={3} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <div className="form-row">
          <Field label="Dodavatel"><input type="text" required value={f.supplier} onChange={(e) => setF({ ...f, supplier: e.target.value })} /></Field>
          <Field label="Kategorie"><select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{OFFER_CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select></Field>
        </div>
        <Field label="Popis"><textarea rows={3} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        <div className="form-row">
          <Field label="Běžná cena (Kč)"><input type="text" inputMode="decimal" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} /></Field>
          <Field label="Akční cena (Kč)"><input type="text" inputMode="decimal" value={f.promoPrice} onChange={(e) => setF({ ...f, promoPrice: e.target.value })} /></Field>
          <Field label="Jednotka"><input type="text" placeholder="ks, m², bal." value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })} /></Field>
        </div>
        <Field label="Odkaz na nabídku" hint="https:// – otevře se v nové kartě"><input type="url" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} /></Field>
        <Field label="Obrázek (https URL)"><input type="url" value={f.imageUrl} onChange={(e) => setF({ ...f, imageUrl: e.target.value })} /></Field>
        <div className="form-row">
          <Field label="Město dodavatele" hint="Pro filtr „v okolí“"><input type="text" value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })} /></Field>
          <Field label="Další města / regiony" hint="oddělte čárkou"><input type="text" value={f.regions} onChange={(e) => setF({ ...f, regions: e.target.value })} /></Field>
        </div>
        <div className="form-row">
          <Field label="Platí od"><input type="date" value={f.validFrom} onChange={(e) => setF({ ...f, validFrom: e.target.value })} /></Field>
          <Field label="Platí do"><input type="date" value={f.validTo} onChange={(e) => setF({ ...f, validTo: e.target.value })} /></Field>
        </div>
        <label className="check"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Aktivní</label>
        <label className="check"><input type="checkbox" checked={f.sponsored} onChange={(e) => setF({ ...f, sponsored: e.target.checked })} /> Placená spolupráce (označí se jako „Komerční sdělení“)</label>
        <div className="form-actions">
          {!isNew && <button type="button" className="btn danger secondary" onClick={() => void remove()}>Smazat</button>}
          <button className="btn">{isNew ? 'Vytvořit nabídku' : 'Uložit'}</button>
        </div>
      </form>
    </Modal>
  );
}
