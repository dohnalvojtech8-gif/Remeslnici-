import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { Alert, Badge, Empty, Field, Loading, Modal, PageHead, Section, Tabs, useToast } from '../../components/ui';
import { api, ApiError, errorText } from '../../lib/api';
import { useCompany } from '../../lib/company';
import { date } from '../../lib/format';
import { collisionText, isoDay, LEAVE_LABEL, type Collision } from '../../lib/projects';
import { useApi } from '../../lib/useApi';
import type { Employee } from './Employees';
import { AssignmentModal } from './ProjectDetail';

interface Plan {
  from: string;
  to: string;
  canEdit: boolean;
  users: { id: string; name: string; position: string | null }[];
  projects: { id: string; name: string; code: string | null; address: string }[];
  assignments: { id: string; userId: string; projectId: string | null; from: string; to: string; note: string | null; busyElsewhere: boolean }[];
  leaves: { id: string; userId: string; type: string; label: string; from: string; to: string; status: string }[];
  days: { date: string; assigned: number; absent: number; free: number }[];
  collisions: { userId: string; date: string; reason: string }[];
}

type View = 'day' | 'week' | 'month';
const DAY = 86_400_000;
const WD = ['Ne', 'Po', 'Út', 'St', 'Čt', 'Pá', 'So'];

function utcToday() {
  const n = new Date();
  return new Date(Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()));
}
function rangeFor(view: View, anchor: Date) {
  if (view === 'day') return { from: anchor, to: anchor };
  if (view === 'week') {
    const wd = (anchor.getUTCDay() + 6) % 7;
    const from = new Date(anchor.getTime() - wd * DAY);
    return { from, to: new Date(from.getTime() + 6 * DAY) };
  }
  const from = new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth(), 1));
  return { from, to: new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() + 1, 0)) };
}
function shift(view: View, anchor: Date, dir: number) {
  if (view === 'day') return new Date(anchor.getTime() + dir * DAY);
  if (view === 'week') return new Date(anchor.getTime() + dir * 7 * DAY);
  return new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() + dir, 1));
}
const covers = (x: { from: string; to: string }, day: string) => x.from.slice(0, 10) <= day && x.to.slice(0, 10) >= day;
const PALETTE = 8;
/** Krátké označení stavby do měsíčního pohledu (poslední část čísla zakázky nebo iniciály). */
const shortCode = (p?: { code: string | null; name: string } | null) => (p ? (p.code?.split(/[-/\s]/).pop() ?? p.name.split(/\s+/).map((w) => w[0]).join('').slice(0, 3)).slice(0, 4) : '?');
const colorIdx = (id: string) => parseInt(id.slice(-6), 16) % PALETTE;

export function Planning() {
  const { can } = useCompany();
  const toast = useToast();
  const [view, setView] = useState<View>(() => (typeof window !== 'undefined' && window.innerWidth < 720 ? 'day' : 'week'));
  const [anchor, setAnchor] = useState(utcToday());
  const { from, to } = rangeFor(view, anchor);
  const { data, error, loading, reload } = useApi<Plan>(`/company/planning?from=${isoDay(from)}&to=${isoDay(to)}`);
  const [edit, setEdit] = useState<{ id?: string; userId?: string; projectId?: string; from?: string; to?: string; note?: string | null } | null>(null);
  const [leave, setLeave] = useState<{ userId?: string; from?: string } | null>(null);
  const [drag, setDrag] = useState<{ id: string; userId: string; day: string } | null>(null);
  const [pendingMove, setPendingMove] = useState<{ body: Record<string, unknown>; collisions: Collision[] } | null>(null);

  const days = data?.days.map((d) => d.date) ?? [];
  const pName = useMemo(() => new Map(data?.projects.map((p) => [p.id, p]) ?? []), [data]);
  const collisionSet = useMemo(() => new Set(data?.collisions.map((c) => `${c.userId}|${c.date}`) ?? []), [data]);
  const title = view === 'month' ? from.toLocaleDateString('cs-CZ', { month: 'long', year: 'numeric', timeZone: 'UTC' }) : view === 'week' ? `${date(from)} – ${date(to)}` : from.toLocaleDateString('cs-CZ', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });

  const move = async (body: Record<string, unknown>) => {
    try {
      await api.post('/company/planning/move', body);
      toast('Plán upraven, zaměstnanec dostal upozornění');
      setPendingMove(null);
      void reload();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'COLLISION') setPendingMove({ body, collisions: e.details as Collision[] });
      else toast(errorText(e), 'error');
    }
  };
  const onDrop = (userId: string, day: string) => {
    if (!drag || !data) return;
    const a = data.assignments.find((x) => x.id === drag.id);
    setDrag(null);
    if (!a || (userId === drag.userId && day === drag.day)) return;
    const delta = (Date.parse(day) - Date.parse(drag.day)) / DAY;
    void move({ assignmentId: a.id, userId, from: isoDay(new Date(Date.parse(a.from) + delta * DAY)), to: isoDay(new Date(Date.parse(a.to.slice(0, 10)) + delta * DAY)) });
  };

  return (
    <>
      <PageHead
        eyebrow="Plánování"
        title="Plán práce"
        actions={data?.canEdit && <><button className="btn secondary" onClick={() => setLeave({})}>Zadat nepřítomnost</button><button className="btn" onClick={() => setEdit({ from: isoDay(from), to: isoDay(from) })}>Naplánovat</button></>}
      />
      <div className="plan-toolbar">
        <Tabs value={view} onChange={(v) => { setView(v); }} items={[{ id: 'day', label: 'Den' }, { id: 'week', label: 'Týden' }, { id: 'month', label: 'Měsíc' }]} />
        <div className="plan-nav">
          <button className="btn secondary small" onClick={() => setAnchor(shift(view, anchor, -1))} aria-label="Předchozí">‹</button>
          <button className="btn ghost small" onClick={() => setAnchor(utcToday())}>Dnes</button>
          <button className="btn secondary small" onClick={() => setAnchor(shift(view, anchor, 1))} aria-label="Další">›</button>
          <strong className="plan-title">{title}</strong>
        </div>
      </div>
      {error && <Alert kind="error">{error}</Alert>}
      {loading && !data && <Loading />}
      {data && data.collisions.length > 0 && (
        <Alert kind="warn"><strong>Kolize v plánu ({data.collisions.length}):</strong> {data.collisions.slice(0, 4).map((c) => `${data.users.find((u) => u.id === c.userId)?.name} ${date(c.date)} – ${c.reason}`).join(' · ')}{data.collisions.length > 4 ? ' …' : ''}</Alert>
      )}
      {data && !data.users.length && <Empty>Ve firmě nejsou aktivní zaměstnanci.</Empty>}
      {data && data.users.length > 0 && view !== 'day' && (
        <div className="plan-wrap">
          <table className={`plan ${view}`}>
            <thead>
              <tr>
                <th className="who">Zaměstnanec</th>
                {days.map((d) => {
                  const dt = new Date(d);
                  const we = dt.getUTCDay() === 0 || dt.getUTCDay() === 6;
                  return <th key={d} className={`${we ? 'we' : ''} ${d === isoDay(utcToday()) ? 'today' : ''}`}><span>{WD[dt.getUTCDay()]}</span><b>{dt.getUTCDate()}.</b></th>;
                })}
              </tr>
            </thead>
            <tbody>
              {data.users.map((u) => (
                <tr key={u.id}>
                  <th className="who"><strong>{u.name}</strong><span className="small muted">{u.position ?? ''}</span></th>
                  {days.map((d) => {
                    const asg = data.assignments.filter((a) => a.userId === u.id && covers(a, d));
                    const lv = data.leaves.filter((l) => l.userId === u.id && covers(l, d));
                    const clash = collisionSet.has(`${u.id}|${d}`);
                    const we = [0, 6].includes(new Date(d).getUTCDay());
                    return (
                      <td
                        key={d}
                        className={`${clash ? 'clash' : ''} ${we ? 'we' : ''} ${data.canEdit ? 'editable' : ''}`}
                        onDragOver={(e) => data.canEdit && e.preventDefault()}
                        onDrop={() => onDrop(u.id, d)}
                        onClick={() => data.canEdit && !asg.length && !lv.length && setEdit({ userId: u.id, from: d, to: d })}
                        title={clash ? 'Kolize' : undefined}
                      >
                        {lv.map((l) => <span key={l.id} className={`chip leave ${l.status}`} title={`${l.label}${l.status === 'requested' ? ' (žádost)' : ''}`}>{view === 'month' ? l.label[0] : l.label}</span>)}
                        {asg.map((a) => {
                          const p = a.projectId ? pName.get(a.projectId) : null;
                          return (
                            <span
                              key={a.id}
                              className={`chip ${a.busyElsewhere ? 'busy' : `c${colorIdx(a.projectId ?? '0')}`}`}
                              draggable={data.canEdit && !a.busyElsewhere}
                              onDragStart={() => setDrag({ id: a.id, userId: u.id, day: d })}
                              onClick={(e) => { e.stopPropagation(); if (data.canEdit && !a.busyElsewhere) setEdit({ id: a.id, userId: a.userId, projectId: a.projectId ?? undefined, from: a.from, to: a.to, note: a.note }); }}
                              title={p ? `${p.name} – ${p.address}${a.note ? ` (${a.note})` : ''}` : 'Na jiné stavbě'}
                            >
                              {a.busyElsewhere ? 'obsazeno' : view === 'month' ? shortCode(p) : (p?.code ?? p?.name ?? '?')}
                            </span>
                          );
                        })}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th className="who small">Vytížení</th>
                {data.days.map((d) => (
                  <td key={d.date} className="cap" title={`Přiřazeno ${d.assigned}, nepřítomno ${d.absent}, volno ${d.free}`}>
                    <div className="cap-bar"><span style={{ height: `${data.users.length ? (d.assigned / data.users.length) * 100 : 0}%` }} /></div>
                    <span className="small">{d.free}{view === 'week' ? ' vol.' : ''}</span>
                  </td>
                ))}
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      {data && view === 'day' && data.users.length > 0 && (
        <DayView plan={data} day={days[0]} pName={pName} onEdit={(a) => setEdit(a)} onAdd={(userId) => setEdit({ userId, from: days[0], to: days[0] })} />
      )}
      {data && data.projects.length > 0 && view !== 'day' && (
        <div className="plan-legend">
          {data.projects.filter((p) => data.assignments.some((a) => a.projectId === p.id)).map((p) => (
            <Link key={p.id} to={`/firma/stavby/${p.id}`} className={`chip c${colorIdx(p.id)}`}>{p.code ? `${p.code} · ` : ''}{p.name}</Link>
          ))}
          <span className="chip leave approved">Nepřítomnost</span>
          <span className="chip leave requested">Žádost o volno</span>
        </div>
      )}
      <LeaveRequests onChange={reload} canDecide={can('planning:update')} />
      {edit && data && (
        <AssignmentModal
          a={edit}
          projects={data.projects}
          onClose={() => setEdit(null)}
          onSaved={() => { setEdit(null); toast('Plán uložen'); void reload(); }}
        />
      )}
      {leave && <LeaveModal onClose={() => setLeave(null)} onSaved={() => { setLeave(null); toast('Nepřítomnost zapsána'); void reload(); }} />}
      {pendingMove && (
        <Modal title="Kolize v plánu" onClose={() => setPendingMove(null)}>
          <Alert kind="warn"><ul>{pendingMove.collisions.map((c, i) => <li key={i}>{collisionText(c)}</li>)}</ul></Alert>
          <div className="form-actions"><button className="btn" onClick={() => move({ ...pendingMove.body, confirm: true })}>Přesto přesunout</button><button className="btn ghost" onClick={() => setPendingMove(null)}>Zrušit</button></div>
        </Modal>
      )}
    </>
  );
}

function DayView({ plan, day, pName, onEdit, onAdd }: { plan: Plan; day: string; pName: Map<string, Plan['projects'][number]>; onEdit: (a: { id: string; userId: string; projectId?: string; from: string; to: string; note: string | null }) => void; onAdd: (userId: string) => void }) {
  return (
    <div className="day-list">
      {plan.users.map((u) => {
        const asg = plan.assignments.filter((a) => a.userId === u.id && covers(a, day));
        const lv = plan.leaves.filter((l) => l.userId === u.id && covers(l, day));
        return (
          <div key={u.id} className={`day-row ${plan.collisions.some((c) => c.userId === u.id) ? 'clash' : ''}`}>
            <div className="who"><strong>{u.name}</strong><span className="small muted">{u.position ?? ''}</span></div>
            <div className="what">
              {lv.map((l) => <span key={l.id} className={`chip leave ${l.status}`}>{l.label}</span>)}
              {asg.map((a) => {
                const p = a.projectId ? pName.get(a.projectId) : null;
                return a.busyElsewhere ? <span key={a.id} className="chip busy">Na jiné stavbě</span> : (
                  <button key={a.id} className={`chip c${colorIdx(a.projectId ?? '0')}`} onClick={() => plan.canEdit && onEdit({ ...a, projectId: a.projectId ?? undefined })}>
                    {p?.name}<span className="small"> · {p?.address}</span>
                  </button>
                );
              })}
              {!asg.length && !lv.length && <span className="muted small">Volno – bez přiřazení</span>}
            </div>
            {plan.canEdit && <button className="btn ghost small" onClick={() => onAdd(u.id)}>Přiřadit</button>}
          </div>
        );
      })}
    </div>
  );
}

interface LeaveItem { id: string; userId: string; userName: string | null; type: string; label: string; from: string; to: string; note: string | null; status: string; createdAt: string }

function LeaveRequests({ onChange, canDecide }: { onChange: () => void; canDecide: boolean }) {
  const toast = useToast();
  const { data, reload } = useApi<{ items: LeaveItem[] }>(`/company/leaves?from=${isoDay(new Date(Date.now() - 30 * DAY))}`);
  if (!data) return null;
  const pending = data.items.filter((l) => l.status === 'requested');
  const upcoming = data.items.filter((l) => l.status === 'approved').slice(0, 20);
  const decide = async (l: LeaveItem, decision: 'approved' | 'rejected') => {
    try {
      await api.post(`/company/leaves/${l.id}/decision`, { decision });
      toast(decision === 'approved' ? 'Schváleno' : 'Zamítnuto');
      void reload();
      onChange();
    } catch (e) {
      toast(errorText(e), 'error');
    }
  };
  const remove = async (l: LeaveItem) => {
    if (!window.confirm('Smazat nepřítomnost?')) return;
    try {
      await api.del(`/company/leaves/${l.id}`);
      void reload();
      onChange();
    } catch (e) {
      toast(errorText(e), 'error');
    }
  };
  return (
    <div className="cols-2" style={{ marginTop: 'var(--space-6)' }}>
      <Section title={`Žádosti o nepřítomnost (${pending.length})`}>
        {!pending.length ? <Empty>Žádné čekající žádosti</Empty> : (
          <ul className="plain-list">
            {pending.map((l) => (
              <li key={l.id}>
                <span><strong>{l.userName}</strong><br /><span className="small">{l.label} {date(l.from)} – {date(l.to)}{l.note ? ` · ${l.note}` : ''}</span></span>
                {canDecide && <span className="nowrap"><button className="btn small" onClick={() => decide(l, 'approved')}>Schválit</button> <button className="btn ghost small" onClick={() => decide(l, 'rejected')}>Zamítnout</button></span>}
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Nepřítomnosti">
        {!upcoming.length ? <Empty>Žádné zapsané nepřítomnosti</Empty> : (
          <ul className="plain-list">
            {upcoming.map((l) => (
              <li key={l.id}>
                <span><strong>{l.userName}</strong> <Badge status="skipped" label={l.label} /><br /><span className="small">{date(l.from)} – {date(l.to)}</span></span>
                {canDecide && <button className="btn ghost small" onClick={() => remove(l)}>Smazat</button>}
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}

function LeaveModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const emps = useApi<{ items: Employee[] }>('/company/employees?active=true');
  const today = isoDay(utcToday());
  const [f, setF] = useState({ userId: '', type: 'vacation', from: today, to: today, note: '' });
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    try {
      const r = await api.post<{ clashes: number }>('/company/leaves', f);
      if (r.clashes) window.alert(`Pozor: zaměstnanec má v tomto období ${r.clashes} přiřazení na stavbě. Upravte plán.`);
      onSaved();
    } catch (e) {
      setErr(errorText(e));
    }
  };
  return (
    <Modal title="Zadat nepřítomnost" onClose={onClose}>
      <Field label="Zaměstnanec"><select value={f.userId} onChange={(e) => setF({ ...f, userId: e.target.value })}><option value="">— vyberte —</option>{emps.data?.items.map((e) => <option key={e.id} value={e.id}>{e.firstName} {e.lastName}</option>)}</select></Field>
      <Field label="Typ"><select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>{Object.entries(LEAVE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
      <div className="form-row"><Field label="Od"><input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value, to: e.target.value > f.to ? e.target.value : f.to })} /></Field><Field label="Do"><input type="date" min={f.from} value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field></div>
      <Field label="Poznámka"><input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
      {err && <Alert kind="error">{err}</Alert>}
      <div className="form-actions"><button className="btn" disabled={!f.userId} onClick={save}>Uložit</button><button className="btn ghost" onClick={onClose}>Zrušit</button></div>
    </Modal>
  );
}
