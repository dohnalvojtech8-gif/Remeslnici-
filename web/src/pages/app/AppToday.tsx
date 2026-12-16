import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { errorText } from '../../lib/api';
import { useCompany } from '../../lib/company';
import { cacheSet, sendOrQueue, useCachedApi } from '../../lib/offline';
import { date } from '../../lib/format';
import { LEAVE_LABEL, isoDay } from '../../lib/projects';
import { Alert, Loading, useToast } from '../../components/ui';
import { hm, type AttRecord } from '../company/Attendance';

export interface ScheduleItem {
  id: string; from: string; to: string; note: string | null;
  project: { id: string; name: string; code: string | null; address: string; gps: { lat: number; lng: number } | null; status: string; dueDate: string | null; deadline: string; customer: string };
}
export interface MySchedule { assignments: ScheduleItem[]; leaves: { id: string; type: string; from: string; to: string; status: string; note: string | null }[] }
export interface MyTask { id: string; projectId: string; projectName: string | null; title: string; description: string | null; dueDate: string | null; priority: string; status: string }

export function navUrl(p: { address: string; gps: { lat: number; lng: number } | null }) {
  const dest = p.gps ? `${p.gps.lat},${p.gps.lng}` : p.address;
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(dest)}`;
}

const time = (d: string) => new Date(d).toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit' });

export function AppToday() {
  const { me, hasModule, can } = useCompany();
  const today = isoDay(new Date());
  const schedule = useCachedApi<MySchedule>(`/company/schedule/mine?from=${today}&to=${today}`);
  const tasks = useCachedApi<{ items: MyTask[] }>(can('tasks:view') ? '/company/tasks/mine' : null);
  const todays = schedule.data?.assignments ?? [];
  const leave = schedule.data?.leaves.find((l) => l.status === 'approved');
  const hour = new Date().getHours();
  const hello = hour < 10 ? 'Dobré ráno' : hour < 18 ? 'Dobrý den' : 'Dobrý večer';
  return (
    <>
      <div className="app-hello">
        <div className="eyebrow">{new Date().toLocaleDateString('cs-CZ', { weekday: 'long', day: 'numeric', month: 'long' })}</div>
        <h1>{hello}, {me?.user.firstName}</h1>
      </div>

      {hasModule('attendance') && can('attendance:create') && <AppClock suggestedProjectId={todays[0]?.project.id} />}

      <h3 className="app-h">Dnes pracuji</h3>
      {schedule.loading && !schedule.data ? <Loading /> : leave ? (
        <div className="app-card"><strong>{LEAVE_LABEL[leave.type] ?? 'Nepřítomnost'}</strong><div className="small muted">{date(leave.from)} – {date(leave.to)}</div></div>
      ) : todays.length === 0 ? (
        <div className="app-card muted">Na dnešek nemáte naplánovanou stavbu. Pokud nevíte kam, zavolejte vedoucímu.</div>
      ) : todays.map((a) => (
        <div key={a.id} className="app-card site-card">
          <Link to={`/app/stavby/${a.project.id}`} className="site-name">{a.project.name}</Link>
          <div className="site-addr">{a.project.address}</div>
          {a.note && <div className="small">{a.note}</div>}
          <div className="small muted">Přiřazení {date(a.from)} – {date(a.to)}</div>
          <div className="app-row">
            <a className="btn secondary" href={navUrl(a.project)} target="_blank" rel="noreferrer">Navigovat</a>
            <Link className="btn" to={`/app/stavby/${a.project.id}`}>Otevřít stavbu</Link>
          </div>
        </div>
      ))}

      <h3 className="app-h">Rychlý zápis</h3>
      <div className="quick-grid">
        {can('worklogs:create') && <Link className="quick" to="/app/prace?typ=hlas"><b>Hlasový zápis</b><span>Nadiktujte, co jste udělali</span></Link>}
        {can('worklogs:create') && <Link className="quick" to="/app/prace?typ=zapis"><b>Pracovní zápis</b><span>Hodiny a popis práce</span></Link>}
        {hasModule('materials') && can('materials:create') && <Link className="quick" to="/app/prace?typ=material"><b>Materiál</b><span>Spotřeba na stavbě</span></Link>}
        {can('expenses:create') && <Link className="quick" to="/app/prace?typ=vydaj"><b>Účtenka</b><span>Vyfotit a odeslat výdaj</span></Link>}
      </div>

      {tasks.data && tasks.data.items.length > 0 && (
        <>
          <h3 className="app-h">Moje úkoly</h3>
          {tasks.data.items.slice(0, 6).map((t) => <TaskRow key={t.id} t={t} onChange={tasks.reload} />)}
        </>
      )}
      {(schedule.stale || tasks.stale) && <p className="small muted">Zobrazena poslední uložená data ({new Date(schedule.stale ?? tasks.stale!).toLocaleString('cs-CZ')}).</p>}
    </>
  );
}

const TASK_NEXT: Record<string, [string, string]> = { open: ['in_progress', 'Začít'], in_progress: ['done', 'Hotovo'] };

export function TaskRow({ t, onChange }: { t: MyTask; onChange: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const next = TASK_NEXT[t.status];
  const overdue = t.dueDate && new Date(t.dueDate) < new Date(isoDay(new Date()));
  return (
    <div className={`app-card task-row ${t.priority === 'high' ? 'prio' : ''}`}>
      <div>
        <strong>{t.title}</strong>
        <div className="small muted">{t.projectName}{t.dueDate ? <> · <span className={overdue ? 'danger-text' : ''}>do {date(t.dueDate)}</span></> : null}{t.status === 'in_progress' ? ' · rozpracováno' : ''}</div>
      </div>
      {next && (
        <button className={`btn ${t.status === 'in_progress' ? '' : 'secondary'}`} disabled={busy} onClick={async () => {
          setBusy(true);
          try {
            const r = await sendOrQueue('PATCH', `/company/tasks/${t.id}`, { status: next[0] }, `Úkol „${t.title}“: ${next[1]}`);
            toast(r.queued ? 'Uloženo v telefonu, odešle se po připojení' : 'Uloženo', 'ok');
            onChange();
          } catch (e) { toast(errorText(e), 'error'); } finally { setBusy(false); }
        }}>{next[1]}</button>
      )}
    </div>
  );
}

/** Píchačka s podporou práce bez signálu – stav směny se drží i v telefonu. */
export function AppClock({ suggestedProjectId }: { suggestedProjectId?: string }) {
  const toast = useToast();
  const { hasModule } = useCompany();
  const cur = useCachedApi<{ record: AttRecord | null; local?: boolean }>('/company/attendance/current');
  const projects = useCachedApi<{ items: { id: string; name: string }[] }>('/company/projects?status=open');
  const [projectId, setProjectId] = useState('');
  const [busy, setBusy] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (suggestedProjectId && !projectId) setProjectId(suggestedProjectId);
  }, [suggestedProjectId, projectId]);
  const position = () =>
    new Promise<{ lat: number; lng: number; accuracy: number } | null>((res) => {
      if (!hasModule('gps') || !navigator.geolocation) return res(null);
      navigator.geolocation.getCurrentPosition((p) => res({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: Math.round(p.coords.accuracy) }), () => res(null), { timeout: 8000, maximumAge: 60000 });
    });
  const r = cur.data?.record ?? null;
  /** Lokální (optimistický) stav směny pro offline režim. */
  const setLocal = (record: AttRecord | null) => {
    const v = { record, local: true };
    cur.setData(v);
    void cacheSet('/company/attendance/current', v);
  };
  const act = async (kind: 'clock-in' | 'break-start' | 'break-end' | 'clock-out') => {
    setBusy(true);
    const at = new Date().toISOString();
    try {
      const gps = kind === 'clock-in' || kind === 'clock-out' ? await position() : null;
      const base = { at, ...(gps ? { gps } : {}) };
      let res: { queued: boolean };
      if (kind === 'clock-in') {
        res = await sendOrQueue('POST', '/company/attendance/clock-in', { ...base, ...(projectId ? { projectId } : {}) }, 'Příchod');
        if (res.queued) setLocal({ id: 'local', userId: '', userName: '', projectId: projectId || null, projectName: projects.data?.items.find((p) => p.id === projectId)?.name ?? null, start: at, end: null, breaks: [], onBreak: false, status: 'open' } as unknown as AttRecord);
      } else if (kind === 'clock-out') {
        res = await sendOrQueue('POST', '/company/attendance/clock-out', base, 'Odchod');
        if (res.queued) setLocal(null);
      } else {
        const action = kind === 'break-start' ? 'start' : 'end';
        res = await sendOrQueue('POST', '/company/attendance/break', { action, at }, action === 'start' ? 'Začátek přestávky' : 'Konec přestávky');
        if (res.queued && r) {
          const breaks = action === 'start' ? [...r.breaks, { start: at, end: null }] : r.breaks.map((b) => (b.end ? b : { ...b, end: at }));
          setLocal({ ...r, breaks, onBreak: action === 'start' });
        }
      }
      if (res.queued) toast('Bez signálu – uloženo v telefonu, odešle se samo', 'ok');
      else await cur.reload();
    } catch (e) {
      toast(errorText(e), 'error');
      await cur.reload();
    } finally {
      setBusy(false);
    }
  };
  const worked = r ? Math.round((Date.now() - Date.parse(r.start) - r.breaks.reduce((s, b) => s + ((b.end ? Date.parse(b.end) : Date.now()) - Date.parse(b.start)), 0)) / 60000) : 0;
  if (cur.error) return <Alert kind="error">{cur.error}</Alert>;
  return (
    <div className={`app-clock ${r ? (r.onBreak ? 'break' : 'on') : ''}`}>
      {!cur.data ? <Loading /> : r ? (
        <>
          <div className="clock-state"><span className={`dot ${r.onBreak ? 'break' : 'on'}`} />{r.onBreak ? 'Přestávka' : 'V práci'} od {time(r.start)}{r.projectName ? ` · ${r.projectName}` : ''}</div>
          <div className="clock-time">{hm(Math.max(0, worked))}</div>
          <div className="clock-actions">
            <button className="btn secondary huge" disabled={busy} onClick={() => act(r.onBreak ? 'break-end' : 'break-start')}>{r.onBreak ? 'Konec přestávky' : 'Přestávka'}</button>
            <button className="btn huge" disabled={busy} onClick={() => act('clock-out')}>Odchod</button>
          </div>
          {cur.data.local && <div className="small muted">Čeká na odeslání – čas je zaznamenán.</div>}
        </>
      ) : (
        <>
          <div className="clock-state"><span className="dot" />Mimo práci</div>
          <select value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label="Stavba">
            <option value="">Bez stavby (dílna, kancelář)</option>
            {projects.data?.items.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <button className="btn huge block" disabled={busy} onClick={() => act('clock-in')}>Příchod</button>
          {hasModule('gps') && <span className="small muted">Při příchodu a odchodu se uloží poloha, pokud ji povolíte.</span>}
        </>
      )}
    </div>
  );
}

