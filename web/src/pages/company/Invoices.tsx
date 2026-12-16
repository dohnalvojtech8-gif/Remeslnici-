import { useState } from 'react';
import { api, download, errorText } from '../../lib/api';
import { useApi } from '../../lib/useApi';
import { date, dateTime, money, toInputDate } from '../../lib/format';
import { Alert, DataTable, Field, Loading, Modal, useToast } from '../../components/ui';
import type { Project } from '../../lib/projects';

type Vat = 0 | 12 | 21;
interface Item { text: string; qty: number; unit: string; unitPrice: number; vatRate: Vat }
export interface InvoiceRow {
  id: string; number: string | null; variableSymbol: string | null; status: 'draft' | 'issued' | 'paid' | 'cancelled'; state: string; stateLabel: string;
  customer: { name: string; ico: string | null; dic?: string | null; address?: string | null; email?: string | null };
  projectId: string | null; projectName: string | null; issueDate: string; taxableDate: string; dueDate: string; items: Item[]; vatPayer: boolean;
  totals: { base: number; vat: number; total: number; byRate: { rate: number; base: number; vat: number }[] };
  payments: { id: string; at: string; amount: number; method: string; note: string | null; byName: string }[]; paid: number; remaining: number; note: string | null; cancelReason: string | null;
  history: { at: string; byName: string; action: string; note: string | null }[];
}
interface ListResp { items: InvoiceRow[]; summary: { invoiced: number; paid: number; outstanding: number; overdue: number }; can: { create: boolean; update: boolean; export: boolean } }

const STATE_BADGE: Record<string, string> = { draft: 'skipped', issued: 'pending_activation', overdue: 'failed', paid: 'ok', cancelled: 'skipped' };
const ACTION: Record<string, string> = { created: 'Vytvořeno', updated: 'Upraveno', issued: 'Vystaveno', payment: 'Částečná platba', paid: 'Uhrazeno', cancelled: 'Stornováno' };
const METHOD: Record<string, string> = { transfer: 'Převodem', cash: 'Hotově', card: 'Kartou' };
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Stejný výpočet jako na serveru – jen pro náhled; částky vždy počítá server. */
function previewTotals(items: Item[], vatPayer: boolean) {
  const by = new Map<number, number>();
  for (const it of items) { const rate = vatPayer ? it.vatRate : 0; by.set(rate, r2((by.get(rate) ?? 0) + r2((it.qty || 0) * (it.unitPrice || 0)))); }
  const base = r2([...by.values()].reduce((s, x) => s + x, 0));
  const vat = r2([...by.entries()].reduce((s, [rate, b]) => s + r2((b * rate) / 100), 0));
  return { base, vat, total: r2(base + vat) };
}

export function InvoicesTab({ projectId }: { projectId?: string }) {
  const toast = useToast();
  const [state, setState] = useState('');
  const [search, setSearch] = useState('');
  const qs = new URLSearchParams({ ...(state ? { state } : {}), ...(search ? { search } : {}), ...(projectId ? { projectId } : {}) }).toString();
  const { data, error, loading, reload } = useApi<ListResp>(`/company/invoices?${qs}`);
  const [open, setOpen] = useState<Partial<InvoiceRow> | null>(null);
  const now = new Date();
  const from = toInputDate(new Date(now.getFullYear(), 0, 1));
  return (
    <>
      <div className="row-between">
        <div className="form-row filters" style={{ flex: 1 }}>
          <Field label="Stav"><select value={state} onChange={(e) => setState(e.target.value)}>
            <option value="">Všechny</option><option value="draft">Koncepty</option><option value="unpaid">Neuhrazené</option><option value="overdue">Po splatnosti</option><option value="paid">Uhrazené</option><option value="cancelled">Stornované</option>
          </select></Field>
          <Field label="Hledat"><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="číslo, odběratel, IČO" /></Field>
        </div>
        <div className="actions">
          {data?.can.export && <button className="btn secondary" onClick={() => download('GET', `/company/invoices-export?from=${from}&to=${toInputDate(now)}`, `faktury-${now.getFullYear()}.csv`).catch((e) => toast(errorText(e), 'error'))}>Export CSV (letos)</button>}
          {data?.can.export && <button className="btn secondary" title="XML pro import vydaných faktur do účetnictví POHODA" onClick={() => download('GET', `/company/accounting-export?format=pohoda&from=${from}&to=${toInputDate(now)}`, `pohoda-faktury-${now.getFullYear()}.xml`).catch((e) => toast(errorText(e), 'error'))}>Export Pohoda (letos)</button>}
          {data?.can.create && <button className="btn" onClick={() => setOpen({ projectId: projectId ?? null })}>Nová faktura</button>}
        </div>
      </div>
      {error && <Alert kind="error">{error}</Alert>}
      {loading && !data ? <Loading /> : data && (
        <>
          <div className="stats">
            <div className="stat"><div className="stat-label">Fakturováno</div><div className="stat-value num">{money(data.summary.invoiced)}</div></div>
            <div className="stat"><div className="stat-label">Uhrazeno</div><div className="stat-value num">{money(data.summary.paid)}</div></div>
            <div className="stat"><div className="stat-label">Neuhrazeno</div><div className="stat-value num">{money(data.summary.outstanding)}</div></div>
            <div className="stat"><div className="stat-label">Po splatnosti</div><div className={`stat-value num ${data.summary.overdue ? 'copper' : ''}`}>{money(data.summary.overdue)}</div></div>
          </div>
          <DataTable rows={data.items} rowKey={(i) => i.id} onRowClick={(i) => setOpen(i)} empty="Zatím žádné faktury."
            columns={[
              { head: 'Číslo', cell: (i) => <span className="mono">{i.number ?? 'koncept'}</span> },
              { head: 'Odběratel', cell: (i) => <><strong>{i.customer.name}</strong>{i.projectName && <div className="small muted">{i.projectName}</div>}</> },
              { head: 'Vystaveno', cell: (i) => date(i.issueDate) },
              { head: 'Splatnost', cell: (i) => <span className={i.state === 'overdue' ? 'danger-text' : ''}>{date(i.dueDate)}</span> },
              { head: 'Celkem', num: true, cell: (i) => <strong>{money(i.totals.total)}</strong> },
              { head: 'Zbývá', num: true, cell: (i) => (i.status === 'issued' ? money(i.remaining) : '—') },
              { head: 'Stav', cell: (i) => <span className={`badge ${STATE_BADGE[i.state]}`}>{i.stateLabel}</span> },
            ]}
            mobile={(i) => ({ title: <>{i.number ?? 'Koncept'} · {i.customer.name}</>, meta: [<><span>{money(i.totals.total)}</span><span>{i.stateLabel}</span></>, <><span>Splatnost {date(i.dueDate)}</span></>] })} />
        </>
      )}
      {open && <InvoiceModal inv={open} canEdit={!!data?.can.update || !!data?.can.create} onClose={() => setOpen(null)} onChanged={(i) => { void reload(); if (i) setOpen(i); }} />}
    </>
  );
}

function InvoiceModal({ inv, canEdit, onClose, onChanged }: { inv: Partial<InvoiceRow>; canEdit: boolean; onClose: () => void; onChanged: (i: InvoiceRow | null) => void }) {
  const toast = useToast();
  const projects = useApi<{ items: Project[] }>('/company/projects?status=all');
  const billing = useApi<{ billing: { vatPayer: boolean; dueDays: number } }>('/company/billing');
  const isNew = !inv.id;
  const editable = isNew || inv.status === 'draft';
  const vatPayer = inv.vatPayer ?? billing.data?.billing.vatPayer ?? true;
  const [f, setF] = useState({
    customer: { name: inv.customer?.name ?? '', ico: inv.customer?.ico ?? '', dic: inv.customer?.dic ?? '', address: inv.customer?.address ?? '', email: inv.customer?.email ?? '' },
    projectId: inv.projectId ?? '',
    issueDate: toInputDate(inv.issueDate ?? new Date()),
    taxableDate: toInputDate(inv.taxableDate ?? inv.issueDate ?? new Date()),
    dueDate: inv.dueDate ? toInputDate(inv.dueDate) : '',
    note: inv.note ?? '',
    items: (inv.items ?? [{ text: '', qty: 1, unit: 'ks', unitPrice: 0, vatRate: 21 }]).map((i) => ({ ...i, qtyS: String(i.qty), priceS: String(i.unitPrice) })),
  });
  const [pay, setPay] = useState({ amount: '', at: toInputDate(new Date()), method: 'transfer', note: '' });
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const items: Item[] = f.items.map((i) => ({ text: i.text, unit: i.unit, vatRate: i.vatRate, qty: Number(i.qtyS.replace(',', '.')) || 0, unitPrice: Number(i.priceS.replace(/\s/g, '').replace(',', '.')) || 0 }));
  const t = previewTotals(items, vatPayer);
  const run = async (fn: () => Promise<InvoiceRow | null>, ok: string, close = false) => {
    setBusy(true); setErr(null);
    try { const r = await fn(); toast(ok, 'ok'); onChanged(close ? null : r); if (close) onClose(); } catch (e) { setErr(errorText(e)); } finally { setBusy(false); }
  };
  const body = () => ({
    customer: { name: f.customer.name, ico: f.customer.ico || null, dic: f.customer.dic || null, address: f.customer.address || null, email: f.customer.email || null },
    projectId: f.projectId || null, issueDate: f.issueDate, taxableDate: f.taxableDate, ...(f.dueDate ? { dueDate: f.dueDate } : {}), note: f.note || null, items,
  });
  const setItem = (idx: number, p: Partial<(typeof f.items)[number]>) => setF({ ...f, items: f.items.map((x, i) => (i === idx ? { ...x, ...p } : x)) });
  const title = isNew ? 'Nová faktura' : inv.number ? `Faktura ${inv.number}` : 'Koncept faktury';
  return (
    <Modal title={title} onClose={onClose}>
      {!isNew && <p><span className={`badge ${STATE_BADGE[inv.state!]}`}>{inv.stateLabel}</span>{inv.cancelReason && <span className="small muted"> · {inv.cancelReason}</span>}</p>}
      <fieldset disabled={!editable || !canEdit} className="plain">
        <h3 className="form-sub">Odběratel</h3>
        <div className="form-row">
          <Field label="Název / jméno"><input value={f.customer.name} onChange={(e) => setF({ ...f, customer: { ...f.customer, name: e.target.value } })} required /></Field>
          <Field label="IČO"><input value={f.customer.ico ?? ''} inputMode="numeric" maxLength={8} onChange={(e) => setF({ ...f, customer: { ...f.customer, ico: e.target.value } })} /></Field>
          <Field label="DIČ"><input value={f.customer.dic ?? ''} onChange={(e) => setF({ ...f, customer: { ...f.customer, dic: e.target.value } })} /></Field>
        </div>
        <div className="form-row">
          <Field label="Adresa"><input value={f.customer.address ?? ''} onChange={(e) => setF({ ...f, customer: { ...f.customer, address: e.target.value } })} /></Field>
          <Field label="E-mail"><input type="email" value={f.customer.email ?? ''} onChange={(e) => setF({ ...f, customer: { ...f.customer, email: e.target.value } })} /></Field>
        </div>
        <div className="form-row">
          <Field label="Stavba"><select value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value })}><option value="">— bez stavby —</option>{projects.data?.items.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
          <Field label="Vystaveno"><input type="date" value={f.issueDate} onChange={(e) => setF({ ...f, issueDate: e.target.value })} /></Field>
          <Field label="DUZP"><input type="date" value={f.taxableDate} onChange={(e) => setF({ ...f, taxableDate: e.target.value })} /></Field>
          <Field label="Splatnost" hint={f.dueDate ? undefined : `+${billing.data?.billing.dueDays ?? 14} dní`}><input type="date" value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></Field>
        </div>
        <h3 className="form-sub">Položky</h3>
        <div className="inv-items">
          <div className="inv-item head"><span>Popis</span><span>Množství</span><span>Jedn.</span><span>Cena/j. bez DPH</span>{vatPayer && <span>DPH</span>}<span className="num">Celkem</span><span /></div>
          {f.items.map((it, idx) => (
            <div key={idx} className="inv-item">
              <input aria-label="Popis položky" value={it.text} onChange={(e) => setItem(idx, { text: e.target.value })} placeholder="např. Zdění příček" />
              <input aria-label="Množství" inputMode="decimal" value={it.qtyS} onChange={(e) => setItem(idx, { qtyS: e.target.value })} />
              <input aria-label="Jednotka" value={it.unit} onChange={(e) => setItem(idx, { unit: e.target.value })} maxLength={12} />
              <input aria-label="Cena za jednotku" inputMode="decimal" value={it.priceS} onChange={(e) => setItem(idx, { priceS: e.target.value })} />
              {vatPayer && <select aria-label="Sazba DPH" value={it.vatRate} onChange={(e) => setItem(idx, { vatRate: Number(e.target.value) as Vat })}><option value={21}>21 %</option><option value={12}>12 %</option><option value={0}>0 %</option></select>}
              <span className="num">{money(items[idx].qty * items[idx].unitPrice)}</span>
              {editable && f.items.length > 1 ? <button type="button" className="btn ghost small" aria-label="Odebrat položku" onClick={() => setF({ ...f, items: f.items.filter((_, i) => i !== idx) })}>×</button> : <span />}
            </div>
          ))}
          {editable && canEdit && <button type="button" className="btn ghost small" onClick={() => setF({ ...f, items: [...f.items, { text: '', qty: 1, qtyS: '1', unit: 'ks', unitPrice: 0, priceS: '', vatRate: 21 }] })}>+ Přidat položku</button>}
        </div>
        <div className="inv-totals">
          <div><span>Základ</span><strong>{money(editable ? t.base : inv.totals!.base)}</strong></div>
          {vatPayer && <div><span>DPH</span><strong>{money(editable ? t.vat : inv.totals!.vat)}</strong></div>}
          <div className="grand"><span>Celkem</span><strong>{money(editable ? t.total : inv.totals!.total)}</strong></div>
        </div>
        <Field label="Poznámka"><textarea rows={2} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
      </fieldset>
      {err && <Alert kind="error">{err}</Alert>}

      {canEdit && editable && (
        <div className="modal-actions">
          {isNew
            ? <button className="btn" disabled={busy} onClick={() => run(() => api.post<InvoiceRow>('/company/invoices', body()), 'Koncept uložen')}>Uložit koncept</button>
            : <>
              <button className="btn" disabled={busy} onClick={() => run(async () => { await api.patch(`/company/invoices/${inv.id}`, body()); return api.post<InvoiceRow>(`/company/invoices/${inv.id}/issue`); }, 'Faktura vystavena')}>Vystavit fakturu</button>
              <button className="btn secondary" disabled={busy} onClick={() => run(() => api.patch<InvoiceRow>(`/company/invoices/${inv.id}`, body()), 'Uloženo')}>Uložit koncept</button>
              <button className="btn ghost" disabled={busy} onClick={() => run(async () => { await api.del(`/company/invoices/${inv.id}`); return null; }, 'Koncept smazán', true)}>Smazat koncept</button>
            </>}
        </div>
      )}

      {!isNew && inv.status !== 'draft' && (
        <>
          <div className="modal-actions"><button className="btn secondary" onClick={() => download('GET', `/company/invoices/${inv.id}/pdf`, `faktura-${inv.number}.pdf`).catch((e) => toast(errorText(e), 'error'))}>Stáhnout PDF</button>{inv.status !== 'cancelled' && <button className="btn secondary" title="Elektronická faktura ISDOC – import do většiny českých účetních programů" onClick={() => download('GET', `/company/invoices/${inv.id}/isdoc`, `faktura-${inv.number}.isdoc`).catch((e) => toast(errorText(e), 'error'))}>Stáhnout ISDOC</button>}</div>
          <h3 className="form-sub">Platby</h3>
          {!inv.payments!.length ? <p className="small muted">Zatím žádná platba.</p> : inv.payments!.map((p) => <div key={p.id} className="kv-line"><span>{date(p.at)} · {METHOD[p.method]}{p.note ? ` · ${p.note}` : ''} <span className="muted">({p.byName})</span></span><strong>{money(p.amount)}</strong></div>)}
          {inv.status === 'issued' && canEdit && (
            <>
              <div className="form-row">
                <Field label={`Částka (zbývá ${money(inv.remaining)})`}><input inputMode="decimal" value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} placeholder={String(inv.remaining)} /></Field>
                <Field label="Datum úhrady"><input type="date" value={pay.at} onChange={(e) => setPay({ ...pay, at: e.target.value })} /></Field>
                <Field label="Způsob"><select value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value })}>{Object.entries(METHOD).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
              </div>
              <div className="modal-actions">
                <button className="btn" disabled={busy} onClick={() => run(() => api.post<InvoiceRow>(`/company/invoices/${inv.id}/payments`, { amount: Number((pay.amount || String(inv.remaining)).replace(/\s/g, '').replace(',', '.')), at: pay.at, method: pay.method, note: pay.note || null }), 'Platba zapsána')}>Zapsat platbu</button>
              </div>
              {inv.paid === 0 && (
                <div className="form-row align-end">
                  <Field label="Důvod storna"><input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
                  <button className="btn ghost danger" disabled={busy || reason.trim().length < 3} onClick={() => run(() => api.post<InvoiceRow>(`/company/invoices/${inv.id}/cancel`, { reason }), 'Faktura stornována')}>Stornovat</button>
                </div>
              )}
            </>
          )}
        </>
      )}
      {!isNew && (
        <>
          <h3 className="form-sub">Historie</h3>
          <ol className="timeline">{inv.history!.map((h, i) => <li key={i}><div className="small muted">{dateTime(h.at)} · {h.byName}</div><strong>{ACTION[h.action] ?? h.action}</strong>{h.note && <div className="small">{h.note}</div>}</li>)}</ol>
        </>
      )}
    </Modal>
  );
}
