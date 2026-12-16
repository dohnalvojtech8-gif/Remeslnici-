import { useState } from 'react';
import { api, errorText } from '../../lib/api';
import { useCompany } from '../../lib/company';
import { useCachedApi } from '../../lib/offline';
import { date, money, toInputDate } from '../../lib/format';
import { LEAVE_LABEL } from '../../lib/projects';
import { Alert, Empty, Field, Loading, useToast } from '../../components/ui';
import { ATT_STATUS, hm, type AttRecord } from '../company/Attendance';
import type { ExpenseItem } from '../company/Expenses';

type Tab = 'dochazka' | 'zapisy' | 'vydaje' | 'volno';

const monthStart = (offset = 0) => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth() - offset, 1); };
const time = (d: string) => new Date(d).toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit' });

/** Přehled vlastních zápisů zaměstnance – vždy jen jeho data. */
export function AppRecords() {
  const { can, hasModule } = useCompany();
  const tabs: { id: Tab; label: string; show: boolean }[] = [
    { id: 'dochazka', label: 'Docházka', show: hasModule('attendance') },
    { id: 'zapisy', label: 'Práce', show: can('worklogs:create') },
    { id: 'vydaje', label: 'Výdaje', show: can('expenses:create') },
    { id: 'volno', label: 'Volno', show: hasModule('attendance') || hasModule('planning') },
  ];
  const visible = tabs.filter((t) => t.show);
  const [tab, setTab] = useState<Tab | undefined>(visible[0]?.id);
  return (
    <>
      <h1 className="app-title">Moje zápisy</h1>
      <div className="seg app-seg" role="tablist">
        {visible.map((t) => <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)}>{t.label}</button>)}
      </div>
      {tab === 'dochazka' && <MyAttendance />}
      {tab === 'zapisy' && <MyLogs />}
      {tab === 'vydaje' && <MyExpenses />}
      {tab === 'volno' && <MyLeaves />}
    </>
  );
}

function MyAttendance() {
  const { me } = useCompany();
  const [offset, setOffset] = useState(0);
  const from = monthStart(offset);
  const to = new Date(from.getFullYear(), from.getMonth() + 1, 0);
  const { data, loading, error } = useCachedApi<{ items: AttRecord[] }>(`/company/attendance?from=${toInputDate(from)}&to=${toInputDate(to)}&userId=${me!.user.id}`);
  const total = data?.items.reduce((s, r) => s + (r.status === 'rejected' ? 0 : r.workedMinutes), 0) ?? 0;
  return (
    <>
      <div className="app-month">
        <button className="btn ghost" onClick={() => setOffset(offset + 1)} aria-label="Předchozí měsíc">←</button>
        <strong>{from.toLocaleDateString('cs-CZ', { month: 'long', year: 'numeric' })}</strong>
        <button className="btn ghost" disabled={offset === 0} onClick={() => setOffset(offset - 1)} aria-label="Další měsíc">→</button>
      </div>
      <div className="app-card app-total"><span>Odpracováno</span><strong>{hm(total)} h</strong><span className="small muted">{data?.items.length ?? 0} směn</span></div>
      {error && <Alert kind="error">{error}</Alert>}
      {loading && !data ? <Loading /> : !data?.items.length ? <Empty>V tomto měsíci žádná docházka.</Empty> : data.items.map((r) => (
        <div key={r.id} className={`app-card rec-row st-${r.status}`}>
          <div>
            <strong>{date(r.start)}</strong>
            <div className="small muted">{time(r.start)} – {r.end ? time(r.end) : '…'}{r.projectName ? ` · ${r.projectName}` : ''}</div>
            {r.status === 'rejected' && r.decisionNote && <div className="small danger-text">{r.decisionNote}</div>}
          </div>
          <div className="rec-right"><strong>{hm(r.workedMinutes)}</strong><span className="small">{ATT_STATUS[r.status][0]}</span></div>
        </div>
      ))}
      <p className="small muted">Chybu v docházce opraví vedoucí – napište mu důvod.</p>
    </>
  );
}

interface Log { id: string; date: string; projectName: string | null; hours: number | null; text: string; status: string; source: string }

function MyLogs() {
  const { me } = useCompany();
  const from = toInputDate(monthStart(1));
  const { data, loading, error } = useCachedApi<{ items: Log[] }>(`/company/worklogs?from=${from}&userId=${me!.user.id}`);
  if (error) return <Alert kind="error">{error}</Alert>;
  if (loading && !data) return <Loading />;
  if (!data?.items.length) return <Empty>Zatím žádné pracovní zápisy.</Empty>;
  return <>{data.items.map((w) => (
    <div key={w.id} className="app-card">
      <div className="kv-line"><strong>{date(w.date)} · {w.projectName}</strong><span className="small">{w.hours != null ? `${w.hours} h` : ''}</span></div>
      <div className="small">{w.text}</div>
      <div className="small muted">{w.source === 'voice' ? 'Hlasový zápis · ' : ''}{w.status === 'approved' ? 'Schváleno' : 'Odesláno'}</div>
    </div>
  ))}</>;
}

function MyExpenses() {
  const { data, loading, error } = useCachedApi<{ items: ExpenseItem[] }>('/company/expenses?mine=true');
  if (error) return <Alert kind="error">{error}</Alert>;
  if (loading && !data) return <Loading />;
  if (!data?.items.length) return <Empty>Zatím žádné výdaje.</Empty>;
  return <>{data.items.map((e) => (
    <div key={e.id} className={`app-card rec-row exp-${e.status}`}>
      <div>
        <strong>{e.description}</strong>
        <div className="small muted">{date(e.date)}{e.projectName ? ` · ${e.projectName}` : ''} · účtenek {e.receipts}</div>
        {e.status === 'returned' && <div className="small danger-text">Vráceno k doplnění – doplňte v plné verzi nebo se zeptejte vedoucího.</div>}
      </div>
      <div className="rec-right"><strong>{money(e.amount)}</strong><span className="small">{e.statusLabel}</span></div>
    </div>
  ))}</>;
}

interface LeaveItem { id: string; userId: string; type: string; from: string; to: string; status: string; note: string | null }
const LEAVE_STATUS: Record<string, string> = { requested: 'Čeká na schválení', approved: 'Schváleno', rejected: 'Zamítnuto' };

function MyLeaves() {
  const { me } = useCompany();
  const toast = useToast();
  const { data, loading, reload } = useCachedApi<{ items: LeaveItem[] }>('/company/leaves');
  const [f, setF] = useState({ type: 'vacation', from: '', to: '', note: '' });
  const [busy, setBusy] = useState(false);
  const mine = data?.items.filter((l) => l.userId === me!.user.id) ?? [];
  return (
    <>
      <form className="app-card app-form" onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          await api.post('/company/leaves', { type: f.type, from: f.from, to: f.to || f.from, note: f.note || null });
          toast('Žádost odeslána', 'ok');
          setF({ type: 'vacation', from: '', to: '', note: '' });
          await reload();
        } catch (er) { toast(errorText(er), 'error'); } finally { setBusy(false); }
      }}>
        <h3>Žádost o volno</h3>
        <Field label="Druh"><select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>{Object.entries(LEAVE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <div className="app-two">
          <Field label="Od"><input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} required /></Field>
          <Field label="Do"><input type="date" value={f.to} min={f.from} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
        </div>
        <Field label="Poznámka"><input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
        <button className="btn big block" disabled={busy || !navigator.onLine}>{navigator.onLine ? 'Odeslat žádost' : 'Žádost lze poslat jen se signálem'}</button>
      </form>
      {loading && !data ? <Loading /> : mine.map((l) => (
        <div key={l.id} className="app-card rec-row">
          <div><strong>{LEAVE_LABEL[l.type]}</strong><div className="small muted">{date(l.from)} – {date(l.to)}{l.note ? ` · ${l.note}` : ''}</div></div>
          <div className="rec-right"><span className="small">{LEAVE_STATUS[l.status]}</span></div>
        </div>
      ))}
    </>
  );
}
