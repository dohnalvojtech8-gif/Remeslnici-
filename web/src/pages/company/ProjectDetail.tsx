import { useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Alert, Badge, Empty, Field, Loading, Modal, PageHead, Section, Tabs, useToast } from '../../components/ui';
import { api, ApiError, errorText, upload } from '../../lib/api';
import { useCompany } from '../../lib/company';
import { date, dateTime, money, toInputDate } from '../../lib/format';
import { collisionText, PROJECT_STATUS, type Assignment, type Collision, type ProjectDetail as PD } from '../../lib/projects';
import { useApi } from '../../lib/useApi';
import type { Employee } from './Employees';
import { DeadlineBadge, ProjectForm } from './Projects';
import { MaterialsTab, WorklogsTab } from './ProjectOps';

type Tab = 'overview' | 'team' | 'tasks' | 'logs' | 'materials' | 'photos' | 'documents' | 'history';

export function ProjectDetail() {
  const { id } = useParams();
  const { can, hasModule } = useCompany();
  const nav = useNavigate();
  const toast = useToast();
  const [tab, setTab] = useState<Tab>('overview');
  const [editing, setEditing] = useState(false);
  const { data: p, error, loading, reload } = useApi<PD>(`/company/projects/${id}`);
  if (loading && !p) return <Loading />;
  if (error || !p) return <Alert kind="error">{error ?? 'Stavba nenalezena'}</Alert>;
  const closed = p.status === 'completed' || p.status === 'cancelled';

  const setStatus = async (status: string, confirmText?: string) => {
    if (confirmText && !window.confirm(confirmText)) return;
    try {
      await api.post(`/company/projects/${p.id}/status`, { status });
      toast(status === 'completed' ? 'Stavba uzavřena' : status === 'cancelled' ? 'Stavba zrušena' : 'Stavba otevřena');
      void reload();
    } catch (e) {
      toast(errorText(e), 'error');
    }
  };
  const remove = async () => {
    if (!window.confirm('Opravdu stavbu smazat? Smazat lze jen stavbu bez navázaných dat.')) return;
    try {
      await api.del(`/company/projects/${p.id}`);
      toast('Stavba smazána');
      nav('/firma/stavby');
    } catch (e) {
      toast(errorText(e), 'error');
    }
  };

  const tabs: { id: Tab; label: string }[] = [
    { id: 'overview', label: 'Přehled' },
    { id: 'team', label: `Tým (${new Set(p.assignments.map((a) => a.userId)).size})` },
    ...(can('tasks:view') ? [{ id: 'tasks' as const, label: `Úkoly (${(p.taskCounts.open ?? 0) + (p.taskCounts.in_progress ?? 0)})` }] : []),
    { id: 'logs', label: 'Zápisy' },
    ...(hasModule('materials') ? [{ id: 'materials' as const, label: 'Materiál' }] : []),
    ...(hasModule('photos') ? [{ id: 'photos' as const, label: `Fotky (${p.fileCounts.photo ?? 0})` }] : []),
    { id: 'documents', label: `Dokumenty (${p.fileCounts.document ?? 0})` },
    { id: 'history', label: 'Historie' },
  ];

  return (
    <>
      <div className="crumbs"><Link to="/firma/stavby">Stavby</Link> / {p.code ?? p.name}</div>
      <PageHead
        eyebrow={PROJECT_STATUS[p.status]}
        title={<span className={`dl-stripe dl-${p.deadline}`}>{p.name}</span>}
        actions={p.canEdit && (
          <>
            {!closed && <button className="btn secondary" onClick={() => setEditing(true)}>Upravit</button>}
            {p.status === 'planned' && <button className="btn secondary" onClick={() => setStatus('active')}>Zahájit</button>}
            {!closed && <button className="btn" onClick={() => setStatus('completed', 'Uzavřít stavbu jako dokončenou?')}>Uzavřít stavbu</button>}
            {closed && <button className="btn secondary" onClick={() => setStatus('active')}>Znovu otevřít</button>}
          </>
        )}
      >
        <div className="head-meta"><DeadlineBadge p={p} /><span className="muted">{p.address}</span></div>
      </PageHead>
      <Tabs value={tab} onChange={setTab} items={tabs} />
      {tab === 'overview' && (
        <div className="split">
          <div>
            <Section n="01" title="Zakázka">
              <div className="kv">
                <><div>Zákazník</div><div>{p.customer.name}{p.customer.contact ? `, ${p.customer.contact}` : ''}</div></>
                <><div>Telefon</div><div>{p.customer.phone ? <a href={`tel:${p.customer.phone.replace(/\s/g, '')}`}>{p.customer.phone}</a> : '—'}</div></>
                <><div>E-mail</div><div>{p.customer.email ? <a href={`mailto:${p.customer.email}`}>{p.customer.email}</a> : '—'}</div></>
                <><div>Adresa</div><div>{p.address}</div></>
                {p.gps && <><div>GPS</div><div><a href={`https://www.openstreetmap.org/?mlat=${p.gps.lat}&mlon=${p.gps.lng}#map=17/${p.gps.lat}/${p.gps.lng}`} target="_blank" rel="noreferrer">{p.gps.lat.toFixed(5)}, {p.gps.lng.toFixed(5)}</a> · <a href={`https://mapy.cz/zakladni?q=${p.gps.lat},${p.gps.lng}`} target="_blank" rel="noreferrer">Navigovat</a></div></>}
                <><div>Zahájení</div><div>{date(p.startDate)}</div></>
                <><div>Termín</div><div>{date(p.dueDate)}</div></>
                {can('finance:view') && <><div>Rozpočet</div><div>{money(p.budget)}</div></>}
                <><div>Stavbyvedoucí</div><div>{p.managerName ?? '—'}</div></>
                {p.completedAt && <><div>Uzavřeno</div><div>{dateTime(p.completedAt)}</div></>}
              </div>
            </Section>
            {(p.description || p.conditions || p.requirements) && (
              <Section n="02" title="Popis a podmínky">
                {p.description && <><h3 className="form-sub">Popis práce</h3><p className="prewrap">{p.description}</p></>}
                {p.conditions && <><h3 className="form-sub">Podmínky</h3><p className="prewrap">{p.conditions}</p></>}
                {p.requirements && <><h3 className="form-sub">Požadavky zákazníka</h3><p className="prewrap">{p.requirements}</p></>}
              </Section>
            )}
          </div>
          <aside>
            <Section title="Potřebný materiál">
              {p.requiredMaterials.length ? (
                <ul className="plain-list">{p.requiredMaterials.map((m, i) => <li key={i}><span>{m.name}</span><span className="mono">{m.qty} {m.unit}</span></li>)}</ul>
              ) : <Empty>Bez seznamu materiálu</Empty>}
            </Section>
            <Section title="Tým na stavbě">
              {p.assignments.length ? (
                <ul className="plain-list">{p.assignments.map((a) => <li key={a.id}><span>{a.userName}</span><span className="small muted">{date(a.from)} – {date(a.to)}</span></li>)}</ul>
              ) : <Empty>Nikdo není přiřazen</Empty>}
            </Section>
            {p.canEdit && can('projects:delete') && <button className="btn ghost small danger-text" onClick={remove}>Smazat stavbu</button>}
          </aside>
        </div>
      )}
      {tab === 'team' && <TeamTab p={p} closed={closed} onChange={reload} />}
      {tab === 'tasks' && <TasksTab p={p} />}
      {tab === 'logs' && <WorklogsTab p={p} />}
      {tab === 'materials' && <MaterialsTab p={p} />}
      {tab === 'photos' && <FilesTab p={p} category="photo" />}
      {tab === 'documents' && <FilesTab p={p} category="document" />}
      {tab === 'history' && <HistoryTab id={p.id} />}
      {editing && <ProjectForm project={p} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); toast('Uloženo'); void reload(); }} />}
    </>
  );
}

// ---------------------------------------------------------------- tým

function TeamTab({ p, closed, onChange }: { p: PD; closed: boolean; onChange: () => void }) {
  const toast = useToast();
  const [edit, setEdit] = useState<Partial<Assignment> | null>(null);
  const remove = async (a: Assignment) => {
    if (!window.confirm(`Odebrat ${a.userName} ze stavby?`)) return;
    try {
      await api.del(`/company/assignments/${a.id}`);
      toast('Odebráno');
      onChange();
    } catch (e) {
      toast(errorText(e), 'error');
    }
  };
  return (
    <Section title="Přiřazení zaměstnanci" aside={p.canAssign && !closed && <button className="btn small" onClick={() => setEdit({})}>Přiřadit zaměstnance</button>}>
      {p.assignments.length ? (
        <table className="data">
          <thead><tr><th>Zaměstnanec</th><th>Od</th><th>Do</th><th>Poznámka</th><th /></tr></thead>
          <tbody>
            {p.assignments.map((a) => (
              <tr key={a.id}>
                <td><strong>{a.userName}</strong></td><td>{date(a.from)}</td><td>{date(a.to)}</td><td className="small">{a.note ?? ''}</td>
                <td className="right nowrap">{p.canAssign && !closed && <><button className="btn ghost small" onClick={() => setEdit(a)}>Upravit</button><button className="btn ghost small" onClick={() => remove(a)}>Odebrat</button></>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <Empty>Na stavbu zatím nikdo není přiřazen.</Empty>}
      {edit && <AssignmentModal projectId={p.id} a={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); toast('Uloženo'); onChange(); }} />}
    </Section>
  );
}

export function AssignmentModal({ projectId, a, projects, onClose, onSaved }: { projectId?: string; a: Partial<Assignment>; projects?: { id: string; name: string }[]; onClose: () => void; onSaved: () => void }) {
  const emps = useApi<{ items: Employee[] }>('/company/employees?active=true');
  const today = new Date().toISOString().slice(0, 10);
  const [f, setF] = useState({ userId: a.userId ?? '', projectId: a.projectId ?? projectId ?? '', from: a.from ? toInputDate(a.from) : today, to: a.to ? toInputDate(a.to) : today, note: a.note ?? '' });
  const [collisions, setCollisions] = useState<Collision[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const save = async (confirm = false) => {
    setErr(null);
    try {
      if (a.id) await api.patch(`/company/assignments/${a.id}`, { userId: f.userId, projectId: f.projectId, from: f.from, to: f.to, note: f.note, confirm });
      else await api.post(`/company/projects/${f.projectId}/assignments`, { userId: f.userId, from: f.from, to: f.to, note: f.note, confirm });
      onSaved();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'COLLISION') setCollisions(e.details as Collision[]);
      else setErr(errorText(e));
    }
  };
  const remove = async () => {
    if (!window.confirm('Odebrat zaměstnance z plánu? Dostane upozornění.')) return;
    try {
      await api.del(`/company/assignments/${a.id}`);
      onSaved();
    } catch (e) {
      setErr(errorText(e));
    }
  };
  return (
    <Modal title={a.id ? 'Upravit přiřazení' : 'Přiřadit zaměstnance'} onClose={onClose}>
      <Field label="Zaměstnanec">
        <select value={f.userId} onChange={(e) => { setF({ ...f, userId: e.target.value }); setCollisions(null); }}>
          <option value="">— vyberte —</option>
          {emps.data?.items.map((e) => <option key={e.id} value={e.id}>{e.firstName} {e.lastName}{e.position ? ` (${e.position})` : ''}</option>)}
        </select>
      </Field>
      {projects && (
        <Field label="Stavba">
          <select value={f.projectId} onChange={(e) => { setF({ ...f, projectId: e.target.value }); setCollisions(null); }}>
            <option value="">— vyberte —</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Field>
      )}
      <div className="form-row">
        <Field label="Od"><input type="date" value={f.from} onChange={(e) => { setF({ ...f, from: e.target.value, to: e.target.value > f.to ? e.target.value : f.to }); setCollisions(null); }} /></Field>
        <Field label="Do"><input type="date" value={f.to} min={f.from} onChange={(e) => { setF({ ...f, to: e.target.value }); setCollisions(null); }} /></Field>
      </div>
      <Field label="Poznámka"><input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="např. sraz 7:00 na stavbě" /></Field>
      {collisions && (
        <Alert kind="warn">
          <strong>Kolize v plánu:</strong>
          <ul>{collisions.map((c, i) => <li key={i}>{collisionText(c)}</li>)}</ul>
          Zaměstnance můžete přesto přiřadit – kolize zůstane v plánu zvýrazněná.
        </Alert>
      )}
      {err && <Alert kind="error">{err}</Alert>}
      <div className="form-actions">
        {collisions ? <button className="btn" onClick={() => save(true)}>Přesto přiřadit</button> : <button className="btn" disabled={!f.userId || !f.projectId} onClick={() => save(false)}>Uložit</button>}
        {a.id && <button className="btn ghost" onClick={remove}>Odebrat z plánu</button>}
        <button className="btn ghost" onClick={onClose}>Zrušit</button>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- úkoly

interface TaskItem { id: string; title: string; description: string | null; assigneeId: string | null; assigneeName: string | null; dueDate: string | null; priority: 'low' | 'normal' | 'high'; status: 'open' | 'in_progress' | 'done'; doneAt: string | null }
const TASK_STATUS: Record<string, string> = { open: 'K řešení', in_progress: 'Rozpracováno', done: 'Hotovo' };
const PRIORITY: Record<string, string> = { low: 'Nízká', normal: 'Běžná', high: 'Vysoká' };

function TasksTab({ p }: { p: PD }) {
  const { can, me } = useCompany();
  const toast = useToast();
  const { data, error, reload } = useApi<{ items: TaskItem[] }>(`/company/projects/${p.id}/tasks`);
  const [edit, setEdit] = useState<Partial<TaskItem> | null>(null);
  const setStatus = async (t: TaskItem, status: TaskItem['status']) => {
    try {
      await api.patch(`/company/tasks/${t.id}`, { status });
      void reload();
    } catch (e) {
      toast(errorText(e), 'error');
    }
  };
  const canChange = (t: TaskItem) => can('tasks:update') || t.assigneeId === me?.user.id;
  return (
    <Section title="Úkoly" aside={can('tasks:create') && <button className="btn small" onClick={() => setEdit({ priority: 'normal' })}>Nový úkol</button>}>
      {error && <Alert kind="error">{error}</Alert>}
      {data && !data.items.length && <Empty>Na stavbě nejsou žádné úkoly.</Empty>}
      <div className="task-list">
        {data?.items.map((t) => (
          <div key={t.id} className={`task ${t.status} prio-${t.priority}`}>
            <label className="check">
              <input type="checkbox" checked={t.status === 'done'} disabled={!canChange(t)} onChange={(e) => setStatus(t, e.target.checked ? 'done' : 'open')} aria-label="Hotovo" />
            </label>
            <div className="task-body" onClick={() => can('tasks:update') && setEdit(t)} role={can('tasks:update') ? 'button' : undefined}>
              <strong>{t.title}</strong>
              {t.description && <div className="small muted prewrap">{t.description}</div>}
              <div className="small task-meta">
                <span>{t.assigneeName ?? 'Nepřiřazeno'}</span>
                {t.dueDate && <span>do {date(t.dueDate)}</span>}
                {t.priority !== 'normal' && <span className={`pill prio-${t.priority}`}>{PRIORITY[t.priority]}</span>}
              </div>
            </div>
            {canChange(t) && t.status !== 'done' && (
              <select className="small-select" value={t.status} onChange={(e) => setStatus(t, e.target.value as TaskItem['status'])} aria-label="Stav úkolu">
                {Object.entries(TASK_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            )}
          </div>
        ))}
      </div>
      {edit && <TaskModal projectId={p.id} t={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void reload(); }} />}
    </Section>
  );
}

function TaskModal({ projectId, t, onClose, onSaved }: { projectId: string; t: Partial<TaskItem>; onClose: () => void; onSaved: () => void }) {
  const { can } = useCompany();
  const emps = useApi<{ items: Employee[] }>(can('employees:view') ? '/company/employees?active=true' : null);
  const [f, setF] = useState({ title: t.title ?? '', description: t.description ?? '', assigneeId: t.assigneeId ?? '', dueDate: toInputDate(t.dueDate), priority: t.priority ?? 'normal' });
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    try {
      const body = { ...f, assigneeId: f.assigneeId || null, dueDate: f.dueDate || null };
      if (t.id) await api.patch(`/company/tasks/${t.id}`, body);
      else await api.post(`/company/projects/${projectId}/tasks`, body);
      onSaved();
    } catch (e) {
      setErr(errorText(e));
    }
  };
  const remove = async () => {
    if (!window.confirm('Smazat úkol?')) return;
    try {
      await api.del(`/company/tasks/${t.id}`);
      onSaved();
    } catch (e) {
      setErr(errorText(e));
    }
  };
  return (
    <Modal title={t.id ? 'Upravit úkol' : 'Nový úkol'} onClose={onClose}>
      <Field label="Úkol"><input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} autoFocus /></Field>
      <Field label="Popis"><textarea rows={3} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
      <div className="form-row">
        {emps.data && <Field label="Řešitel"><select value={f.assigneeId} onChange={(e) => setF({ ...f, assigneeId: e.target.value })}><option value="">— nepřiřazeno —</option>{emps.data.items.map((e) => <option key={e.id} value={e.id}>{e.firstName} {e.lastName}</option>)}</select></Field>}
        <Field label="Termín"><input type="date" value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></Field>
        <Field label="Priorita"><select value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value as 'normal' })}>{Object.entries(PRIORITY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
      </div>
      {err && <Alert kind="error">{err}</Alert>}
      <div className="form-actions">
        <button className="btn" disabled={!f.title.trim()} onClick={save}>Uložit</button>
        {t.id && can('tasks:delete') && <button className="btn ghost" onClick={remove}>Smazat</button>}
        <button className="btn ghost" onClick={onClose}>Zrušit</button>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- soubory

interface FileItem { id: string; name: string; contentType: string; size: number; category: string; uploadedBy: string; uploaderName: string | null; createdAt: string; url: string }

function FilesTab({ p, category }: { p: PD; category: 'photo' | 'document' }) {
  const { me } = useCompany();
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const { data, error, reload } = useApi<{ items: FileItem[] }>(`/company/files?kind=project&id=${p.id}&category=${category}`);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<FileItem | null>(null);
  const canUpload = category === 'photo' || p.canManageDocuments;
  const onFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    let ok = 0;
    for (const f of Array.from(files)) {
      try {
        await upload(`/company/files?kind=project&id=${p.id}&category=${category}`, f);
        ok++;
      } catch (e) {
        toast(`${f.name}: ${errorText(e)}`, 'error');
      }
    }
    setBusy(false);
    if (ok) toast(`Nahráno: ${ok}`);
    if (input.current) input.current.value = '';
    void reload();
  };
  const remove = async (f: FileItem) => {
    if (!window.confirm(`Smazat ${f.name}?`)) return;
    try {
      await api.del(`/company/files/${f.id}`);
      setView(null);
      void reload();
    } catch (e) {
      toast(errorText(e), 'error');
    }
  };
  const canDelete = (f: FileItem) => p.canManageDocuments || f.uploadedBy === me?.user.id;
  return (
    <Section
      title={category === 'photo' ? 'Fotodokumentace' : 'Dokumenty'}
      aside={canUpload && (
        <>
          <input ref={input} type="file" hidden multiple accept={category === 'photo' ? 'image/*' : '.pdf,.docx,.xlsx,.txt,image/*'} capture={category === 'photo' ? 'environment' : undefined} onChange={(e) => onFiles(e.target.files)} />
          <button className="btn small" disabled={busy} onClick={() => input.current?.click()}>{busy ? 'Nahrávám…' : category === 'photo' ? 'Přidat fotky' : 'Nahrát dokument'}</button>
        </>
      )}
    >
      {error && <Alert kind="error">{error}</Alert>}
      {data && !data.items.length && <Empty>{category === 'photo' ? 'Zatím žádné fotky ze stavby.' : 'Zatím žádné dokumenty.'}</Empty>}
      {category === 'photo' ? (
        <div className="photo-grid">
          {data?.items.map((f) => (
            <button key={f.id} className="photo" onClick={() => setView(f)}>
              <img src={f.url} alt={f.name} loading="lazy" />
              <span className="small">{dateTime(f.createdAt)} · {f.uploaderName}</span>
            </button>
          ))}
        </div>
      ) : (
        data && data.items.length > 0 && (
          <table className="data">
            <thead><tr><th>Soubor</th><th>Nahrál</th><th>Datum</th><th className="num">Velikost</th><th /></tr></thead>
            <tbody>
              {data.items.map((f) => (
                <tr key={f.id}>
                  <td><a href={f.url} target="_blank" rel="noreferrer">{f.name}</a></td>
                  <td>{f.uploaderName}</td>
                  <td>{dateTime(f.createdAt)}</td>
                  <td className="num">{(f.size / 1024).toFixed(0)} kB</td>
                  <td className="right nowrap"><a className="btn ghost small" href={`${f.url}?download=1`}>Stáhnout</a>{canDelete(f) && <button className="btn ghost small" onClick={() => remove(f)}>Smazat</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )
      )}
      {view && (
        <Modal title={view.name} onClose={() => setView(null)}>
          <img src={view.url} alt={view.name} style={{ width: '100%', height: 'auto' }} />
          <p className="small muted">{dateTime(view.createdAt)} · {view.uploaderName}</p>
          <div className="form-actions"><a className="btn secondary" href={`${view.url}?download=1`}>Stáhnout</a>{canDelete(view) && <button className="btn ghost" onClick={() => remove(view)}>Smazat</button>}</div>
        </Modal>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------- historie

const HISTORY_ACTION: Record<string, string> = {
  'project.created': 'Stavba založena',
  'project.updated': 'Údaje stavby upraveny',
  'project.completed': 'Stavba uzavřena',
  'project.cancelled': 'Stavba zrušena',
  'project.reopened': 'Stav stavby změněn',
  'project.assigned': 'Zaměstnanec přiřazen',
  'project.unassigned': 'Zaměstnanec odebrán',
  'project.assignment_changed': 'Přiřazení změněno',
  'task.created': 'Úkol vytvořen',
  'task.updated': 'Úkol upraven',
  'task.deleted': 'Úkol smazán',
  'file.uploaded': 'Soubor nahrán',
  'file.deleted': 'Soubor smazán',
};

function HistoryTab({ id }: { id: string }) {
  const { data, error } = useApi<{ items: { id: string; at: string; action: string; actor: string; detail: Record<string, unknown> | null }[] }>(`/company/projects/${id}/history`);
  if (error) return <Alert kind="error">{error}</Alert>;
  if (!data) return <Loading />;
  const describe = (d: Record<string, unknown> | null) => {
    if (!d) return '';
    if (d.title) return String(d.title);
    if (d.name) return String(d.name);
    if (d.user) return String(d.user);
    if (Array.isArray(d.fields)) return `Změněno: ${(d.fields as string[]).join(', ')}`;
    if (d.status) return TASK_STATUS[String(d.status)] ?? '';
    if (d.to && typeof d.to === 'string' && PROJECT_STATUS[d.to]) return `${PROJECT_STATUS[String(d.from)]} → ${PROJECT_STATUS[d.to]}`;
    return '';
  };
  return (
    <Section title="Historie změn">
      {!data.items.length ? <Empty>Bez záznamů</Empty> : (
        <ol className="timeline">
          {data.items.map((h) => (
            <li key={h.id}>
              <div className="small muted">{dateTime(h.at)} · {h.actor}</div>
              <strong>{HISTORY_ACTION[h.action] ?? h.action}</strong>
              <div className="small">{describe(h.detail)}</div>
            </li>
          ))}
        </ol>
      )}
    </Section>
  );
}

export { Badge };
