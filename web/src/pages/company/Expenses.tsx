import { useRef, useState } from 'react';
import { Alert, Badge, DataTable, Field, Loading, Modal, PageHead, Tabs, useToast } from '../../components/ui';
import { api, download, errorText, upload } from '../../lib/api';
import { useCompany } from '../../lib/company';
import { date, dateTime, money } from '../../lib/format';
import { mergeSuggestion, useReceiptAi } from '../../lib/receipt';
import { isoDay, type Project } from '../../lib/projects';
import { useApi } from '../../lib/useApi';

export interface ExpenseItem {
  id: string; userId: string; userName: string | null; projectId: string | null; projectName: string | null; date: string; amount: number; vatRate: number | null; category: string;
  supplier: string | null; description: string; paymentMethod: string; status: string; statusLabel: string; receipts: number;
  history: { at: string; byName: string; from: string | null; to: string; note: string | null }[];
  can: { edit: boolean; submit: boolean; decide: boolean; pay: boolean; delete: boolean };
}
export const CATEGORY: Record<string, string> = { material: 'Materiál', fuel: 'Pohonné hmoty', tools: 'Nářadí', transport: 'Doprava', food: 'Stravné', accommodation: 'Ubytování', services: 'Služby', other: 'Ostatní' };
export const PAYMENT: Record<string, string> = { own_money: 'Vlastní peníze', company_card: 'Firemní karta', cash: 'Hotovost z pokladny', invoice: 'Na fakturu' };
export const EXP_BADGE: Record<string, string> = { new: 'skipped', pending: 'pending_activation', approved: 'ok', rejected: 'failed', returned: 'warn', paid: 'paid' };

export function Expenses() {
  const { can } = useCompany();
  const toast = useToast();
  const [tab, setTab] = useState<'mine' | 'decide' | 'all'>(can('expenses:approve') ? 'decide' : 'mine');
  const qs = tab === 'mine' ? 'mine=true' : tab === 'decide' ? 'status=to_decide' : '';
  const { data, error, reload } = useApi<{ items: ExpenseItem[]; approvalLimit: number | null }>(`/company/expenses?${qs}`);
  const [open, setOpen] = useState<Partial<ExpenseItem> | null>(null);
  const total = data?.items.reduce((s, e) => s + e.amount, 0) ?? 0;
  return (
    <>
      <PageHead
        eyebrow="Provoz"
        title="Výdaje a účtenky"
        actions={<>
          {can('expenses:export') && <button className="btn secondary" onClick={() => download('GET', `/company/expenses-export?from=${isoDay(new Date(Date.now() - 92 * 86_400_000))}&to=${isoDay(new Date())}`, 'vydaje.csv').catch((e) => toast(errorText(e), 'error'))}>Export CSV (3 měsíce)</button>}
          {can('expenses:create') && <button className="btn" onClick={() => setOpen({ paymentMethod: 'own_money', category: 'material' })}>Nový výdaj</button>}
        </>}
      />
      <Tabs value={tab} onChange={setTab} items={[
        ...(can('expenses:approve') ? [{ id: 'decide' as const, label: 'Ke schválení' }] : []),
        { id: 'mine', label: 'Moje výdaje' },
        ...(can('expenses:view') ? [{ id: 'all' as const, label: 'Všechny' }] : []),
      ]} />
      {tab === 'decide' && data && <p className="small muted">Váš limit pro schvalování: {data.approvalLimit == null ? 'bez omezení' : money(data.approvalLimit)}. Vyšší částky schvaluje vedení.</p>}
      {error && <Alert kind="error">{error}</Alert>}
      {!data ? <Loading /> : (
        <>
          <DataTable rows={data.items} rowKey={(r) => r.id} onRowClick={(r) => setOpen(r)} empty={tab === 'decide' ? 'Nic nečeká na vaše schválení' : 'Žádné výdaje'}
            columns={[
              { head: 'Datum', cell: (r) => date(r.date) },
              { head: 'Popis', cell: (r) => <><strong>{r.description}</strong><div className="small muted">{CATEGORY[r.category]}{r.supplier ? ` · ${r.supplier}` : ''}</div></> },
              { head: 'Zaměstnanec', cell: (r) => r.userName },
              { head: 'Stavba', cell: (r) => r.projectName ?? '—' },
              { head: 'Platba', cell: (r) => PAYMENT[r.paymentMethod] },
              { head: 'Účtenky', num: true, cell: (r) => (r.receipts ? r.receipts : <span className="danger-text">0</span>) },
              { head: 'Částka', num: true, cell: (r) => <strong>{money(r.amount)}</strong> },
              { head: 'Stav', cell: (r) => <Badge status={EXP_BADGE[r.status]} label={r.statusLabel} /> },
            ]}
            mobile={(r) => ({ title: <>{r.description} · {money(r.amount)}</>, meta: [<><span>{r.userName}</span><span>{date(r.date)}</span></>, <><span>{r.statusLabel}</span><span>{r.receipts} účtenek</span></>] })} />
          {data.items.length > 0 && <p className="right"><span className="muted">Celkem: </span><strong>{money(total)}</strong></p>}
        </>
      )}
      {open && <ExpenseModal e={open} onClose={() => setOpen(null)} onChanged={() => { void reload(); }} onDone={() => { setOpen(null); void reload(); }} />}
    </>
  );
}

export function ExpenseModal({ e, onClose, onChanged, onDone }: { e: Partial<ExpenseItem>; onClose: () => void; onChanged: () => void; onDone: () => void }) {
  const toast = useToast();
  const projects = useApi<{ items: Project[] }>('/company/projects?status=open');
  const [cur, setCur] = useState<Partial<ExpenseItem>>(e);
  const isNew = !cur.id;
  const editable = isNew || !!cur.can?.edit;
  const [f, setF] = useState({ date: (e.date ?? new Date().toISOString()).slice(0, 10), amount: e.amount?.toString() ?? '', vatRate: e.vatRate?.toString() ?? '', category: e.category ?? 'material', supplier: e.supplier ?? '', description: e.description ?? '', paymentMethod: e.paymentMethod ?? 'own_money', projectId: e.projectId ?? '' });
  const [pending, setPending] = useState<File[]>([]);
  const [note, setNote] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [clientId] = useState(() => `exp-${crypto.randomUUID()}`);
  const files = useApi<{ items: { id: string; name: string; url: string; contentType: string }[] }>(cur.id ? `/company/files?kind=expense&id=${cur.id}` : null);
  const input = useRef<HTMLInputElement>(null);
  const ai = useReceiptAi();
  const readReceipt = async (file: File | undefined) => {
    if (!file || !editable) return;
    const sug = await ai.read(file);
    if (sug) setF((cur) => mergeSuggestion(cur, sug, new Date().toISOString().slice(0, 10)));
  };

  const body = () => ({ date: f.date, amount: Number(f.amount), vatRate: f.vatRate ? Number(f.vatRate) : null, category: f.category, supplier: f.supplier || null, description: f.description, paymentMethod: f.paymentMethod, projectId: f.projectId || null });
  const run = async (fn: () => Promise<unknown>, msg?: string, close = false) => {
    setBusy(true);
    setErr(null);
    try {
      await fn();
      if (msg) toast(msg);
      if (close) onDone();
      else onChanged();
    } catch (x) {
      setErr(errorText(x));
    } finally {
      setBusy(false);
    }
  };
  const saveNew = (submit: boolean) => run(async () => {
    const created = await api.post<ExpenseItem>('/company/expenses', { ...body(), clientId, submit: false });
    for (const file of pending) await upload(`/company/files?kind=expense&id=${created.id}&category=receipt`, file);
    if (submit) await api.post(`/company/expenses/${created.id}/submit`, {});
  }, submit ? 'Výdaj odeslán ke schválení' : 'Uloženo jako rozpracované', true);
  const refresh = async () => setCur(await api.get<ExpenseItem>(`/company/expenses/${cur.id}`));

  return (
    <Modal title={isNew ? 'Nový výdaj' : cur.description} onClose={onClose}>
      {!isNew && <p><Badge status={EXP_BADGE[cur.status!]} label={cur.statusLabel} /> <span className="small muted">{cur.userName}</span></p>}
      <fieldset disabled={!editable} className="plain">
        <div className="form-row">
          <Field label="Částka (Kč)"><input type="number" inputMode="decimal" min={0} step="0.01" value={f.amount} onChange={(x) => setF({ ...f, amount: x.target.value })} autoFocus={isNew} /></Field>
          <Field label="DPH"><select value={f.vatRate} onChange={(x) => setF({ ...f, vatRate: x.target.value })}><option value="">—</option><option value="21">21 %</option><option value="12">12 %</option><option value="0">0 %</option></select></Field>
          <Field label="Datum"><input type="date" value={f.date} onChange={(x) => setF({ ...f, date: x.target.value })} /></Field>
        </div>
        <Field label="Popis"><input value={f.description} onChange={(x) => setF({ ...f, description: x.target.value })} placeholder="např. lepidlo na obklady" /></Field>
        <div className="form-row">
          <Field label="Kategorie"><select value={f.category} onChange={(x) => setF({ ...f, category: x.target.value })}>{Object.entries(CATEGORY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
          <Field label="Zaplaceno"><select value={f.paymentMethod} onChange={(x) => setF({ ...f, paymentMethod: x.target.value })}>{Object.entries(PAYMENT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        </div>
        <div className="form-row">
          <Field label="Dodavatel / obchod"><input value={f.supplier} onChange={(x) => setF({ ...f, supplier: x.target.value })} /></Field>
          <Field label="Stavba"><select value={f.projectId} onChange={(x) => setF({ ...f, projectId: x.target.value })}><option value="">Režie (bez stavby)</option>{projects.data?.items.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}{cur.projectId && !projects.data?.items.some((p) => p.id === cur.projectId) && <option value={cur.projectId}>{cur.projectName}</option>}</select></Field>
        </div>
      </fieldset>
      <h3 className="form-sub">Účtenky</h3>
      <div className="receipts">
        {files.data?.items.map((x) => <a key={x.id} href={x.url} target="_blank" rel="noreferrer" className="receipt">{x.contentType.startsWith('image/') ? <img src={x.url} alt={x.name} /> : <span>{x.name}</span>}</a>)}
        {pending.map((p, i) => <span key={i} className="receipt pending">{p.name}</span>)}
        {(isNew || ['new', 'returned', 'pending'].includes(cur.status ?? '')) && (isNew || cur.can?.edit || cur.status === 'pending') && (
          <>
            <input ref={input} type="file" hidden accept="image/*,application/pdf" capture="environment" multiple onChange={async (x) => {
              const list = Array.from(x.target.files ?? []);
              x.target.value = '';
              if (!pending.length && !files.data?.items.length) void readReceipt(list[0]);
              if (isNew) setPending([...pending, ...list]);
              else await run(async () => { for (const file of list) await upload(`/company/files?kind=expense&id=${cur.id}&category=receipt`, file); await files.reload(); }, 'Účtenka nahrána');
            }} />
            <button type="button" className="btn secondary small" onClick={() => input.current?.click()}>{ai.available && editable ? 'Vyfotit účtenku a vyčíst údaje' : 'Vyfotit / přidat účtenku'}</button>
          </>
        )}
      </div>
      {ai.state === 'reading' && <p className="small muted" aria-live="polite">Čtu údaje z účtenky…</p>}
      {ai.message && <Alert kind={ai.state === 'done' ? 'ok' : 'warn'}>{ai.message}</Alert>}
      {cur.history && cur.history.length > 0 && (
        <>
          <h3 className="form-sub">Průběh</h3>
          <ol className="timeline">{cur.history.map((h, i) => <li key={i}><div className="small muted">{dateTime(h.at)} · {h.byName}</div><strong>{STATUS_TEXT[h.to]}</strong>{h.note && <div className="small">{h.note}</div>}</li>)}</ol>
        </>
      )}
      {cur.can?.decide && <Field label="Poznámka ke schválení" hint="Povinná při zamítnutí nebo vrácení"><input value={note} onChange={(x) => setNote(x.target.value)} /></Field>}
      {err && <Alert kind="error">{err}</Alert>}
      <div className="form-actions">
        {isNew && <><button className="btn" disabled={busy || !(Number(f.amount) > 0) || f.description.trim().length < 2} onClick={() => saveNew(true)}>Odeslat ke schválení</button><button className="btn secondary" disabled={busy || !(Number(f.amount) > 0) || f.description.trim().length < 2} onClick={() => saveNew(false)}>Uložit rozpracované</button></>}
        {!isNew && cur.can?.edit && <button className="btn secondary" disabled={busy} onClick={() => run(async () => { await api.patch(`/company/expenses/${cur.id}`, body()); await refresh(); }, 'Uloženo')}>Uložit změny</button>}
        {!isNew && cur.can?.submit && <button className="btn" disabled={busy} onClick={() => run(async () => { await api.patch(`/company/expenses/${cur.id}`, body()); await api.post(`/company/expenses/${cur.id}/submit`, {}); }, 'Odesláno ke schválení', true)}>Odeslat ke schválení</button>}
        {cur.can?.decide && <>
          <button className="btn" disabled={busy} onClick={() => run(() => api.post(`/company/expenses/${cur.id}/decision`, { decision: 'approved', note: note || undefined }), 'Schváleno', true)}>Schválit</button>
          <button className="btn secondary" disabled={busy || note.trim().length < 3} onClick={() => run(() => api.post(`/company/expenses/${cur.id}/decision`, { decision: 'returned', note }), 'Vráceno k doplnění', true)}>Vrátit k doplnění</button>
          <button className="btn ghost" disabled={busy || note.trim().length < 3} onClick={() => run(() => api.post(`/company/expenses/${cur.id}/decision`, { decision: 'rejected', note }), 'Zamítnuto', true)}>Zamítnout</button>
        </>}
        {cur.can?.pay && <button className="btn" disabled={busy} onClick={() => run(() => api.post(`/company/expenses/${cur.id}/pay`, {}), 'Označeno jako proplacené', true)}>Proplaceno</button>}
        {cur.can?.delete && <button className="btn ghost" disabled={busy} onClick={() => window.confirm('Smazat rozpracovaný výdaj?') && run(() => api.del(`/company/expenses/${cur.id}`), 'Smazáno', true)}>Smazat</button>}
        <button className="btn ghost" onClick={onClose}>Zavřít</button>
      </div>
    </Modal>
  );
}

const STATUS_TEXT: Record<string, string> = { new: 'Vytvořeno', pending: 'Odesláno ke schválení', approved: 'Schváleno', rejected: 'Zamítnuto', returned: 'Vráceno k doplnění', paid: 'Proplaceno' };
