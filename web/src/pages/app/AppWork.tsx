import { useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { errorText } from '../../lib/api';
import { useCompany } from '../../lib/company';
import { sendOrQueue, useCachedApi, useOfflineQueue } from '../../lib/offline';
import { toInputDate } from '../../lib/format';
import { mergeSuggestion, useReceiptAi } from '../../lib/receipt';
import { Alert, Field, useToast } from '../../components/ui';
import { VoiceNote } from '../../components/VoiceNote';
import { CATEGORY, PAYMENT } from '../company/Expenses';

type Kind = 'hlas' | 'zapis' | 'material' | 'vydaj';

/** Rychlé zápisy z terénu. Vše kromě hlasového rozboru funguje i bez signálu. */
export function AppWork() {
  const { can, hasModule } = useCompany();
  const [sp, setSp] = useSearchParams();
  const kinds: { id: Kind; label: string; show: boolean }[] = [
    { id: 'hlas', label: 'Hlasem', show: can('worklogs:create') },
    { id: 'zapis', label: 'Zápis', show: can('worklogs:create') },
    { id: 'material', label: 'Materiál', show: hasModule('materials') && can('materials:create') },
    { id: 'vydaj', label: 'Účtenka', show: can('expenses:create') },
  ];
  const visible = kinds.filter((k) => k.show);
  const kind = (visible.find((k) => k.id === sp.get('typ'))?.id ?? visible[0]?.id) as Kind | undefined;
  const projectId = sp.get('stavba') ?? '';
  const projects = useCachedApi<{ items: { id: string; name: string }[] }>('/company/projects?status=open');
  const nav = useNavigate();
  const set = (k: Kind) => setSp((p) => { p.set('typ', k); return p; }, { replace: true });
  if (!kind) return <Alert kind="warn">Nemáte oprávnění k zápisům. Obraťte se na vedoucího.</Alert>;
  const list = projects.data?.items ?? [];
  const done = () => nav(projectId ? `/app/stavby/${projectId}` : '/app');
  return (
    <>
      <h1 className="app-title">Zapsat</h1>
      <div className="seg app-seg" role="tablist">
        {visible.map((k) => <button key={k.id} role="tab" aria-selected={kind === k.id} className={kind === k.id ? 'on' : ''} onClick={() => set(k.id)}>{k.label}</button>)}
      </div>
      {kind === 'hlas' && <VoiceTab projects={list} projectId={projectId} onDone={done} />}
      {kind === 'zapis' && <WorklogForm projects={list} projectId={projectId} onDone={done} />}
      {kind === 'material' && <MaterialForm projects={list} projectId={projectId} onDone={done} />}
      {kind === 'vydaj' && <ExpenseForm projects={list} projectId={projectId} onDone={done} />}
    </>
  );
}

type P = { projects: { id: string; name: string }[]; projectId: string; onDone: () => void };

function ProjectSelect({ projects, value, onChange, optional }: { projects: P['projects']; value: string; onChange: (v: string) => void; optional?: string }) {
  return (
    <Field label="Stavba">
      <select value={value} onChange={(e) => onChange(e.target.value)} required={!optional}>
        <option value="">{optional ?? '— vyberte stavbu —'}</option>
        {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
    </Field>
  );
}

function VoiceTab({ projects, projectId, onDone }: P) {
  const { online } = useOfflineQueue();
  if (!online) return <Alert kind="warn">Hlasový rozbor potřebuje signál. Bez signálu použijte „Zápis“ – text můžete nadiktovat klávesnicí telefonu (ikona mikrofonu) a odešle se sám po připojení.</Alert>;
  return <div className="app-card"><VoiceNote projects={projects} defaultProjectId={projectId || undefined} onDone={onDone} /></div>;
}

function useSubmit(onDone: () => void) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = async (fn: () => Promise<{ queued: boolean }>, ok: string) => {
    setBusy(true);
    setErr(null);
    try {
      const r = await fn();
      toast(r.queued ? 'Bez signálu – uloženo v telefonu, odešle se samo' : ok, 'ok');
      onDone();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, err, run };
}

function WorklogForm({ projects, projectId, onDone }: P) {
  const [f, setF] = useState({ projectId, date: toInputDate(new Date()), hours: '', text: '', issues: '' });
  const s = useSubmit(onDone);
  return (
    <form className="app-card app-form" onSubmit={(e) => {
      e.preventDefault();
      void s.run(() => sendOrQueue('POST', '/company/worklogs', { projectId: f.projectId, date: f.date, hours: f.hours ? Number(f.hours.replace(',', '.')) : null, text: f.text, issues: f.issues || null }, `Pracovní zápis ${f.date}`), 'Zápis uložen');
    }}>
      <ProjectSelect projects={projects} value={f.projectId} onChange={(v) => setF({ ...f, projectId: v })} />
      <div className="app-two">
        <Field label="Datum"><input type="date" value={f.date} max={toInputDate(new Date())} onChange={(e) => setF({ ...f, date: e.target.value })} required /></Field>
        <Field label="Hodin"><input inputMode="decimal" value={f.hours} onChange={(e) => setF({ ...f, hours: e.target.value })} placeholder="např. 8" /></Field>
      </div>
      <Field label="Co jsem udělal"><textarea rows={4} value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} required minLength={2} placeholder="např. vyzděna příčka v 1. NP" /></Field>
      <Field label="Problémy / co chybí" hint="Nepovinné – uvidí to vedoucí"><textarea rows={2} value={f.issues} onChange={(e) => setF({ ...f, issues: e.target.value })} /></Field>
      {s.err && <Alert kind="error">{s.err}</Alert>}
      <button className="btn huge block" disabled={s.busy || !f.projectId}>Uložit zápis</button>
    </form>
  );
}

function MaterialForm({ projects, projectId, onDone }: P) {
  const mats = useCachedApi<{ items: { id: string; name: string; unit: string }[] }>('/company/materials/options');
  const [f, setF] = useState({ projectId, materialId: '', qty: '', type: 'consumption' as 'consumption' | 'return', note: '' });
  const s = useSubmit(onDone);
  const m = mats.data?.items.find((x) => x.id === f.materialId);
  return (
    <form className="app-card app-form" onSubmit={(e) => {
      e.preventDefault();
      void s.run(() => sendOrQueue('POST', '/company/material-movements', { projectId: f.projectId, materialId: f.materialId, type: f.type, qty: Number(f.qty.replace(',', '.')), note: f.note || null, date: new Date().toISOString() }, `${f.type === 'consumption' ? 'Spotřeba' : 'Vrácení'}: ${m?.name ?? ''} ${f.qty} ${m?.unit ?? ''}`), 'Materiál zapsán');
    }}>
      <div className="seg">
        <button type="button" className={f.type === 'consumption' ? 'on' : ''} onClick={() => setF({ ...f, type: 'consumption' })}>Spotřeba</button>
        <button type="button" className={f.type === 'return' ? 'on' : ''} onClick={() => setF({ ...f, type: 'return' })}>Vrácení do skladu</button>
      </div>
      <ProjectSelect projects={projects} value={f.projectId} onChange={(v) => setF({ ...f, projectId: v })} />
      <Field label="Materiál">
        <select value={f.materialId} onChange={(e) => setF({ ...f, materialId: e.target.value })} required>
          <option value="">— vyberte —</option>
          {mats.data?.items.map((x) => <option key={x.id} value={x.id}>{x.name} ({x.unit})</option>)}
        </select>
      </Field>
      {mats.data && !mats.data.items.length && <Alert kind="warn">Katalog materiálu je prázdný – materiál zakládá vedoucí.</Alert>}
      <Field label={`Množství${m ? ` (${m.unit})` : ''}`}><input inputMode="decimal" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} required pattern="[0-9]+([.,][0-9]+)?" /></Field>
      <Field label="Poznámka"><input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
      {s.err && <Alert kind="error">{s.err}</Alert>}
      <button className="btn huge block" disabled={s.busy || !f.projectId || !f.materialId}>Zapsat materiál</button>
    </form>
  );
}

function ExpenseForm({ projects, projectId, onDone }: P) {
  const [f, setF] = useState({ projectId, date: toInputDate(new Date()), amount: '', category: 'material', description: '', supplier: '', paymentMethod: 'own_money' });
  const [photos, setPhotos] = useState<File[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const s = useSubmit(onDone);
  const ai = useReceiptAi();
  const pick = async (list: File[]) => {
    setPhotos((p) => [...p, ...list]);
    if (!photos.length && list[0]) {
      const sug = await ai.read(list[0]);
      if (sug) setF((cur) => mergeSuggestion(cur, sug, toInputDate(new Date())));
    }
  };
  return (
    <form className="app-card app-form" onSubmit={(e) => {
      e.preventDefault();
      const amount = Number(f.amount.replace(/\s/g, '').replace(',', '.'));
      void s.run(() => sendOrQueue('POST', '/company/expenses', {
        projectId: f.projectId || null, date: f.date, amount, category: f.category, description: f.description, supplier: f.supplier || null, paymentMethod: f.paymentMethod, submit: true,
      }, `Výdaj ${f.description} (${f.amount} Kč)`, photos.length ? { files: photos, url: '/company/files?kind=expense&id={id}&category=receipt' } : undefined), 'Výdaj odeslán ke schválení');
    }}>
      <input ref={input} type="file" accept="image/*,application/pdf" capture="environment" hidden multiple onChange={(e) => { void pick(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
      <button type="button" className="btn secondary huge block" onClick={() => input.current?.click()}>{photos.length ? `Účtenky: ${photos.length} – přidat další` : ai.available ? 'Vyfotit účtenku (údaje se vyplní samy)' : 'Vyfotit účtenku'}</button>
      {ai.state === 'reading' && <div className="app-hint" aria-live="polite">Čtu údaje z účtenky…</div>}
      {ai.message && <Alert kind={ai.state === 'done' ? 'ok' : 'warn'}>{ai.message}</Alert>}
      {photos.length > 0 && <div className="app-thumbs">{photos.map((p, i) => <span key={i}>{p.name} <button type="button" className="link-btn" onClick={() => setPhotos(photos.filter((_, j) => j !== i))}>odebrat</button></span>)}</div>}
      <div className="app-two">
        <Field label="Částka (Kč)"><input inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} required pattern="[0-9 ]+([.,][0-9]{1,2})?" /></Field>
        <Field label="Datum"><input type="date" value={f.date} max={toInputDate(new Date())} onChange={(e) => setF({ ...f, date: e.target.value })} required /></Field>
      </div>
      <Field label="Za co"><input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} required minLength={2} placeholder="např. lepidlo na obklady" /></Field>
      <div className="app-two">
        <Field label="Kategorie"><select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{Object.entries(CATEGORY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="Zaplaceno"><select value={f.paymentMethod} onChange={(e) => setF({ ...f, paymentMethod: e.target.value })}>{Object.entries(PAYMENT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
      </div>
      <Field label="Obchod"><input value={f.supplier} onChange={(e) => setF({ ...f, supplier: e.target.value })} /></Field>
      <ProjectSelect projects={projects} value={f.projectId} onChange={(v) => setF({ ...f, projectId: v })} optional="Režie (bez stavby)" />
      {s.err && <Alert kind="error">{s.err}</Alert>}
      <button className="btn huge block" disabled={s.busy}>Odeslat ke schválení</button>
    </form>
  );
}
