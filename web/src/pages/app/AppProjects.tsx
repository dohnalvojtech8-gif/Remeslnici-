import { useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { errorText, upload } from '../../lib/api';
import { useCompany } from '../../lib/company';
import { useCachedApi } from '../../lib/offline';
import { date } from '../../lib/format';
import { DEADLINE_LABEL, PROJECT_STATUS, type Project, type ProjectDetail } from '../../lib/projects';
import { Alert, Empty, Loading, useToast } from '../../components/ui';
import { navUrl, TaskRow, type MyTask } from './AppToday';

export function AppProjects() {
  const { data, error, loading, stale } = useCachedApi<{ items: Project[] }>('/company/projects?status=open');
  return (
    <>
      <h1 className="app-title">Moje stavby</h1>
      {error && <Alert kind="error">{error}</Alert>}
      {loading && !data ? <Loading /> : !data?.items.length ? <Empty>Nejste přiřazeni na žádnou otevřenou stavbu.</Empty> : data.items.map((p) => (
        <Link key={p.id} to={`/app/stavby/${p.id}`} className={`app-card site-card link deadline-${p.deadline}`}>
          <div className="site-name">{p.name}</div>
          <div className="site-addr">{p.address}</div>
          <div className="small muted">{PROJECT_STATUS[p.status]}{p.dueDate ? ` · termín ${date(p.dueDate)}` : ''}{p.deadline === 'warning' || p.deadline === 'overdue' ? ` · ${DEADLINE_LABEL[p.deadline]}` : ''}</div>
        </Link>
      ))}
      {stale && <p className="small muted">Bez signálu – poslední uložený seznam.</p>}
    </>
  );
}

export function AppProject() {
  const { id } = useParams();
  const { can, hasModule } = useCompany();
  const toast = useToast();
  const p = useCachedApi<ProjectDetail>(`/company/projects/${id}`);
  const tasks = useCachedApi<{ items: MyTask[] }>(can('tasks:view') ? `/company/projects/${id}/tasks` : null);
  const photos = useCachedApi<{ items: { id: string; name: string; url: string; createdAt: string }[] }>(`/company/files?kind=project&id=${id}&category=photo`);
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  if (p.loading && !p.data) return <Loading />;
  if (p.error || !p.data) return <Alert kind="error">{p.error ?? 'Stavba nenalezena'}</Alert>;
  const s = p.data;
  const open = s.status === 'planned' || s.status === 'active';
  const onFiles = async (list: FileList | null) => {
    if (!list?.length) return;
    if (!navigator.onLine) return toast('Fotky lze nahrát jen se signálem', 'error');
    setBusy(true);
    let ok = 0;
    for (const f of Array.from(list)) {
      try { await upload(`/company/files?kind=project&id=${s.id}&category=photo`, f); ok++; } catch (e) { toast(`${f.name}: ${errorText(e)}`, 'error'); }
    }
    setBusy(false);
    if (ok) toast(`Nahráno fotek: ${ok}`, 'ok');
    await photos.reload();
  };
  return (
    <>
      <Link to="/app/stavby" className="app-back">← Stavby</Link>
      <h1 className="app-title">{s.name}</h1>
      <div className={`app-card deadline-${s.deadline}`}>
        <div className="site-addr">{s.address}</div>
        <div className="small muted">{PROJECT_STATUS[s.status]}{s.dueDate ? ` · termín ${date(s.dueDate)}` : ''} · {DEADLINE_LABEL[s.deadline]}</div>
        {s.managerName && <div className="small">Stavbyvedoucí: <strong>{s.managerName}</strong></div>}
        <div className="app-row">
          <a className="btn secondary" href={navUrl(s)} target="_blank" rel="noreferrer">Navigovat</a>
          {s.customer.phone && <a className="btn secondary" href={`tel:${s.customer.phone.replace(/\s/g, '')}`}>Volat zákazníkovi</a>}
        </div>
      </div>

      {open && (
        <div className="quick-grid">
          {can('worklogs:create') && <Link className="quick" to={`/app/prace?typ=hlas&stavba=${s.id}`}><b>Hlasový zápis</b></Link>}
          {can('worklogs:create') && <Link className="quick" to={`/app/prace?typ=zapis&stavba=${s.id}`}><b>Pracovní zápis</b></Link>}
          {hasModule('materials') && can('materials:create') && <Link className="quick" to={`/app/prace?typ=material&stavba=${s.id}`}><b>Materiál</b></Link>}
          {can('expenses:create') && <Link className="quick" to={`/app/prace?typ=vydaj&stavba=${s.id}`}><b>Účtenka</b></Link>}
        </div>
      )}

      {(s.description || s.requirements || s.conditions) && (
        <>
          <h3 className="app-h">Co se dělá</h3>
          <div className="app-card pre">
            {s.description && <p>{s.description}</p>}
            {s.requirements && <p><strong>Požadavky zákazníka:</strong> {s.requirements}</p>}
            {s.conditions && <p><strong>Podmínky:</strong> {s.conditions}</p>}
          </div>
        </>
      )}

      {s.requiredMaterials.length > 0 && (
        <>
          <h3 className="app-h">Potřebný materiál</h3>
          <div className="app-card">{s.requiredMaterials.map((m, i) => <div key={i} className="kv-line"><span>{m.name}</span><strong>{m.qty} {m.unit}</strong></div>)}</div>
        </>
      )}

      {tasks.data && (
        <>
          <h3 className="app-h">Úkoly</h3>
          {tasks.data.items.filter((t) => t.status !== 'done').length === 0 ? <div className="app-card muted">Žádné otevřené úkoly.</div>
            : tasks.data.items.filter((t) => t.status !== 'done').map((t) => <TaskRow key={t.id} t={{ ...t, projectName: null }} onChange={tasks.reload} />)}
        </>
      )}

      <h3 className="app-h">Fotky ze stavby</h3>
      <div className="app-card">
        <input ref={input} type="file" accept="image/*" capture="environment" multiple hidden onChange={(e) => { void onFiles(e.target.files); e.target.value = ''; }} />
        {open && <button className="btn big block" disabled={busy} onClick={() => input.current?.click()}>{busy ? 'Nahrávám…' : 'Vyfotit'}</button>}
        <div className="app-photos">
          {photos.data?.items.slice(0, 12).map((f) => <a key={f.id} href={f.url} target="_blank" rel="noreferrer"><img src={f.url} alt={f.name} loading="lazy" /></a>)}
        </div>
        {photos.data && !photos.data.items.length && <div className="small muted">Zatím žádné fotky.</div>}
      </div>
    </>
  );
}
