import { useEffect, useState } from 'react';
import { Alert, Badge, DataTable, Field, Loading, Modal, PageHead, Section, Tabs, useToast } from '../../components/ui';
import { api, download, errorText } from '../../lib/api';
import { useCompany } from '../../lib/company';
import { dateTime } from '../../lib/format';
import { isoDay, type Project } from '../../lib/projects';
import { useApi } from '../../lib/useApi';
import type { Employee } from './Employees';

export interface AttRecord {
  id: string; userId: string; userName: string | null; projectId: string | null; projectName: string | null; start: string; end: string | null;
  breaks: { start: string; end: string | null }[]; onBreak: boolean; workedMinutes: number; note: string | null; status: 'open' | 'submitted' | 'approved' | 'rejected';
  source: 'app' | 'manual'; decisionNote: string | null; corrections: { at: string; byName: string; reason: string; before: Record<string, unknown>; after: Record<string, unknown> }[];
}
interface Summary { userId: string; name: string; daysWorked: number; minutes: number; overtimeMinutes: number; pending: number; onShift: boolean; absenceDays: number }

export const ATT_STATUS: Record<string, [string, string]> = { open: ['Probíhá', 'warn'], submitted: ['Ke schválení', 'pending_activation'], approved: ['Schváleno', 'ok'], rejected: ['Zamítnuto', 'failed'] };
export const hm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
const time = (d: string | null) => (d ? new Date(d).toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit' }) : '—');
const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

/** Karta příchodu / odchodu – sdílená s mobilní aplikací. */
export function ClockCard({ onChange }: { onChange?: () => void }) {
  const toast = useToast();
  const { hasModule } = useCompany();
  const cur = useApi<{ record: AttRecord | null }>('/company/attendance/current');
  const projects = useApi<{ items: Project[] }>('/company/projects?status=open');
  const [projectId, setProjectId] = useState('');
  const [busy, setBusy] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  const position = () =>
    new Promise<{ lat: number; lng: number; accuracy: number } | null>((res) => {
      if (!hasModule('gps') || !navigator.geolocation) return res(null);
      navigator.geolocation.getCurrentPosition((p) => res({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: Math.round(p.coords.accuracy) }), () => res(null), { timeout: 8000, maximumAge: 60000 });
    });
  const act = async (path: string, body: Record<string, unknown> = {}) => {
    setBusy(true);
    try {
      const gps = path.includes('clock') ? await position() : null;
      await api.post(`/company/attendance/${path}`, { ...body, ...(gps ? { gps } : {}), ...(path === 'clock-in' ? { clientId: `att-${crypto.randomUUID()}` } : {}) });
      await cur.reload();
      onChange?.();
    } catch (e) {
      toast(errorText(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  const r = cur.data?.record;
  const worked = r ? Math.round((Date.now() - Date.parse(r.start) - r.breaks.reduce((s, b) => s + ((b.end ? Date.parse(b.end) : Date.now()) - Date.parse(b.start)), 0)) / 60000) : 0;
  return (
    <div className="clock-card">
      {!cur.data ? <Loading /> : r ? (
        <>
          <div className="clock-state"><span className={`dot ${r.onBreak ? 'break' : 'on'}`} />{r.onBreak ? 'Přestávka' : 'V práci'} od {time(r.start)}{r.projectName ? ` · ${r.projectName}` : ''}</div>
          <div className="clock-time">{hm(Math.max(0, worked))}</div>
          <div className="clock-actions">
            <button className="btn secondary big" disabled={busy} onClick={() => act('break', { action: r.onBreak ? 'end' : 'start' })}>{r.onBreak ? 'Konec přestávky' : 'Přestávka'}</button>
            <button className="btn big" disabled={busy} onClick={() => act('clock-out')}>Odchod</button>
          </div>
        </>
      ) : (
        <>
          <div className="clock-state"><span className="dot" />Mimo práci</div>
          <select value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label="Stavba">
            <option value="">Bez stavby (dílna, kancelář)</option>
            {projects.data?.items.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <button className="btn big" disabled={busy} onClick={() => act('clock-in', projectId ? { projectId } : {})}>Příchod</button>
          {hasModule('gps') && <span className="small muted">Při příchodu a odchodu se uloží poloha, pokud ji povolíte.</span>}
        </>
      )}
    </div>
  );
}

export function Attendance() {
  const { can, me } = useCompany();
  const toast = useToast();
  const [tab, setTab] = useState<'records' | 'summary'>('records');
  const now = new Date();
  const [from, setFrom] = useState(isoDay(new Date(Date.UTC(now.getFullYear(), now.getMonth(), 1))));
  const [to, setTo] = useState(isoDay(now));
  const [status, setStatus] = useState('');
  const [userId, setUserId] = useState('');
  const qs = new URLSearchParams({ from, to, ...(status ? { status } : {}), ...(userId ? { userId } : {}) });
  const list = useApi<{ items: AttRecord[]; canApprove: boolean; canEditOthers: boolean }>(`/company/attendance?${qs}`);
  const summary = useApi<{ items: Summary[]; workdayHours: number }>(tab === 'summary' ? `/company/attendance/summary?from=${from}&to=${to}` : null);
  const emps = useApi<{ items: Employee[] }>(can('attendance:view') && can('employees:view') ? '/company/employees?active=true' : null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [edit, setEdit] = useState<Partial<AttRecord> | null>(null);
  const [reject, setReject] = useState(false);
  const decide = async (decision: 'approved' | 'rejected', note?: string) => {
    try {
      const r = await api.post<{ updated: number; skipped: string[] }>('/company/attendance/decision', { ids: [...sel], decision, note });
      toast(`${decision === 'approved' ? 'Schváleno' : 'Zamítnuto'}: ${r.updated}${r.skipped.length ? ` (vlastní záznamy přeskočeny: ${r.skipped.length})` : ''}`);
      setSel(new Set());
      setReject(false);
      void list.reload();
    } catch (e) {
      toast(errorText(e), 'error');
    }
  };
  const items = list.data?.items ?? [];
  const canApprove = !!list.data?.canApprove;
  return (
    <>
      <PageHead
        eyebrow="Provoz"
        title="Docházka"
        actions={<>
          {can('attendance:export') && <button className="btn secondary" onClick={() => download('GET', `/company/attendance/export?from=${from}&to=${to}`, `dochazka-${from}.csv`).catch((e) => toast(errorText(e), 'error'))}>Export CSV</button>}
          {can('attendance:create') && <button className="btn secondary" onClick={() => setEdit({})}>Ruční zápis</button>}
        </>}
      />
      {can('attendance:create') && <Section title="Moje směna"><ClockCard onChange={list.reload} /></Section>}
      <div className="form-row">
        <Field label="Od"><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="Do"><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        {emps.data && <Field label="Zaměstnanec"><select value={userId} onChange={(e) => setUserId(e.target.value)}><option value="">Všichni</option>{emps.data.items.map((e) => <option key={e.id} value={e.id}>{e.firstName} {e.lastName}</option>)}</select></Field>}
        <Field label="Stav"><select value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Vše</option>{Object.entries(ATT_STATUS).map(([k, v]) => <option key={k} value={k}>{v[0]}</option>)}</select></Field>
      </div>
      <Tabs value={tab} onChange={setTab} items={[{ id: 'records', label: 'Záznamy' }, { id: 'summary', label: 'Souhrn a přesčasy' }]} />
      {list.error && <Alert kind="error">{list.error}</Alert>}
      {tab === 'records' && (
        <>
          {canApprove && sel.size > 0 && (
            <div className="bulk-bar">
              <span>Vybráno: {sel.size}</span>
              <button className="btn small" onClick={() => decide('approved')}>Schválit</button>
              <button className="btn secondary small" onClick={() => setReject(true)}>Zamítnout</button>
              <button className="btn ghost small" onClick={() => setSel(new Set())}>Zrušit výběr</button>
            </div>
          )}
          {list.loading && !list.data ? <Loading /> : (
            <DataTable
              rows={items}
              rowKey={(r) => r.id}
              onRowClick={(r) => setEdit(r)}
              empty="V tomto období nejsou žádné záznamy"
              columns={[
                ...(canApprove ? [{
                  head: '✓', cell: (r: AttRecord) => r.status !== 'open' && r.userId !== me?.user.id ? (
                    <input type="checkbox" aria-label="Vybrat" checked={sel.has(r.id)} onClick={(e) => e.stopPropagation()} onChange={(e) => { const s = new Set(sel); if (e.target.checked) s.add(r.id); else s.delete(r.id); setSel(s); }} />
                  ) : null,
                }] : []),
                { head: 'Datum', cell: (r) => new Date(r.start).toLocaleDateString('cs-CZ', { weekday: 'short', day: 'numeric', month: 'numeric' }) },
                { head: 'Zaměstnanec', cell: (r) => r.userName },
                { head: 'Stavba', cell: (r) => r.projectName ?? <span className="muted">—</span> },
                { head: 'Příchod – odchod', cell: (r) => `${time(r.start)} – ${time(r.end)}` },
                { head: 'Odpracováno', num: true, cell: (r) => hm(r.workedMinutes) },
                { head: 'Stav', cell: (r) => <><Badge status={ATT_STATUS[r.status][1]} label={ATT_STATUS[r.status][0]} />{r.corrections.length > 0 && <span className="pill small">opraveno</span>}{r.source === 'manual' && <span className="pill small">ruční</span>}</> },
              ]}
              mobile={(r) => ({ title: `${new Date(r.start).toLocaleDateString('cs-CZ')} · ${r.userName}`, meta: [<><span>{time(r.start)} – {time(r.end)}</span><strong>{hm(r.workedMinutes)}</strong></>, <><span>{r.projectName ?? ''}</span><span>{ATT_STATUS[r.status][0]}</span></>] })}
            />
          )}
        </>
      )}
      {tab === 'summary' && (summary.data ? (
        <DataTable
          rows={summary.data.items}
          rowKey={(r) => r.userId}
          empty="Žádná data"
          columns={[
            { head: 'Zaměstnanec', cell: (r) => <>{r.name}{r.onShift && <span className="pill small">v práci</span>}</> },
            { head: 'Dní', num: true, cell: (r) => r.daysWorked },
            { head: 'Odpracováno', num: true, cell: (r) => hm(r.minutes) },
            { head: `Přesčasy (nad ${summary.data.workdayHours} h/den)`, num: true, cell: (r) => (r.overtimeMinutes ? <strong className="copper">{hm(r.overtimeMinutes)}</strong> : '0:00') },
            { head: 'Nepřítomnost (dny)', num: true, cell: (r) => r.absenceDays },
            { head: 'Ke schválení', num: true, cell: (r) => r.pending || '' },
          ]}
          mobile={(r) => ({ title: r.name, meta: [<><span>Odpracováno</span><strong>{hm(r.minutes)}</strong></>, <><span>Přesčasy</span><span>{hm(r.overtimeMinutes)}</span></>] })}
        />
      ) : <Loading />)}
      {edit && <RecordModal r={edit} canEditOthers={!!list.data?.canEditOthers} employees={emps.data?.items} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); toast('Uloženo'); void list.reload(); }} />}
      {reject && <RejectModal onClose={() => setReject(false)} onConfirm={(note) => decide('rejected', note)} />}
    </>
  );
}

function RejectModal({ onClose, onConfirm }: { onClose: () => void; onConfirm: (note: string) => void }) {
  const [note, setNote] = useState('');
  return (
    <Modal title="Zamítnout záznamy" onClose={onClose}>
      <Field label="Důvod (uvidí zaměstnanec)"><textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} autoFocus /></Field>
      <div className="form-actions"><button className="btn" disabled={note.trim().length < 3} onClick={() => onConfirm(note)}>Zamítnout</button><button className="btn ghost" onClick={onClose}>Zrušit</button></div>
    </Modal>
  );
}

function RecordModal({ r, canEditOthers, employees, onClose, onSaved }: { r: Partial<AttRecord>; canEditOthers: boolean; employees?: Employee[]; onClose: () => void; onSaved: () => void }) {
  const { me } = useCompany();
  const projects = useApi<{ items: Project[] }>('/company/projects?status=open');
  const isNew = !r.id;
  const own = r.userId === me?.user.id;
  const editable = isNew || r.status !== 'open' && (canEditOthers || (own && r.status !== 'approved'));
  const breakMin = r.breaks?.reduce((s, b) => s + (b.end ? (Date.parse(b.end) - Date.parse(b.start)) / 60000 : 0), 0) ?? 0;
  const today = new Date();
  today.setHours(7, 0, 0, 0);
  const [f, setF] = useState({
    userId: r.userId ?? '',
    projectId: r.projectId ?? '',
    start: localInput(r.start ? new Date(r.start) : today),
    end: localInput(r.end ? new Date(r.end) : new Date(today.getTime() + 8.5 * 3600_000)),
    breakMinutes: String(Math.round(breakMin) || (isNew ? 30 : 0)),
    note: r.note ?? '',
    reason: '',
  });
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    try {
      const body = { projectId: f.projectId || null, start: new Date(f.start).toISOString(), end: new Date(f.end).toISOString(), breakMinutes: Number(f.breakMinutes) || 0, note: f.note || null, reason: f.reason };
      if (isNew) await api.post('/company/attendance', { ...body, ...(f.userId ? { userId: f.userId } : {}) });
      else await api.patch(`/company/attendance/${r.id}`, body);
      onSaved();
    } catch (e) {
      setErr(errorText(e));
    }
  };
  return (
    <Modal title={isNew ? 'Ruční zápis docházky' : `Docházka – ${r.userName}`} onClose={onClose}>
      {!isNew && r.status && <p><Badge status={ATT_STATUS[r.status][1]} label={ATT_STATUS[r.status][0]} />{r.decisionNote && <span className="small"> · {r.decisionNote}</span>}</p>}
      {isNew && canEditOthers && employees && (
        <Field label="Zaměstnanec"><select value={f.userId} onChange={(e) => setF({ ...f, userId: e.target.value })}><option value="">Já</option>{employees.map((e) => <option key={e.id} value={e.id}>{e.firstName} {e.lastName}</option>)}</select></Field>
      )}
      <fieldset disabled={!editable} className="plain">
        <Field label="Stavba"><select value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value })}><option value="">Bez stavby</option>{projects.data?.items.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}{r.projectId && !projects.data?.items.some((p) => p.id === r.projectId) && <option value={r.projectId}>{r.projectName}</option>}</select></Field>
        <div className="form-row">
          <Field label="Příchod"><input type="datetime-local" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /></Field>
          <Field label="Odchod"><input type="datetime-local" value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></Field>
          <Field label="Přestávky (min)"><input type="number" min={0} value={f.breakMinutes} onChange={(e) => setF({ ...f, breakMinutes: e.target.value })} /></Field>
        </div>
        <Field label="Poznámka"><input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
        {editable && <Field label={isNew ? 'Důvod ručního zápisu' : 'Důvod opravy'} hint="Ukládá se do historie změn"><input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder={isNew ? 'např. zapomenutý příchod' : 'např. chybně zadaný odchod'} /></Field>}
      </fieldset>
      {!editable && <Alert kind="info">{r.status === 'open' ? 'Směna ještě probíhá.' : 'Schválený záznam může opravit jen oprávněná osoba.'}</Alert>}
      {r.corrections && r.corrections.length > 0 && (
        <>
          <h3 className="form-sub">Historie oprav</h3>
          <ol className="timeline">
            {r.corrections.map((c, i) => (
              <li key={i}><div className="small muted">{dateTime(c.at)} · {c.byName}</div><strong>{c.reason}</strong>
                <div className="small">{Object.keys(c.after).map((k) => `${k}: ${fmtVal(c.before[k])} → ${fmtVal(c.after[k])}`).join(' · ')}</div></li>
            ))}
          </ol>
        </>
      )}
      {err && <Alert kind="error">{err}</Alert>}
      <div className="form-actions">{editable && <button className="btn" disabled={f.reason.trim().length < 3} onClick={save}>Uložit</button>}<button className="btn ghost" onClick={onClose}>Zavřít</button></div>
    </Modal>
  );
}

export function fmtVal(v: unknown): string {
  if (v == null) return '—';
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) return dateTime(v);
  if (Array.isArray(v)) return `${v.length} ×`;
  return String(v);
}
