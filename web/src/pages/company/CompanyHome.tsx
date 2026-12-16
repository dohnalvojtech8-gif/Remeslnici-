import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Alert, Empty, Loading, PageHead } from '../../components/ui';
import { useCompany } from '../../lib/company';
import { date, money } from '../../lib/format';
import { DEADLINE_LABEL, LEAVE_LABEL } from '../../lib/projects';
import { useApi } from '../../lib/useApi';
import { WIDGET_LABEL } from './CompanySettings';
import { MonthChart } from './Finance';

interface Dash {
  generatedAt: string;
  widgets: {
    projects?: { active: number; planned: number; completed: number; recent: { id: string; name: string; address: string; dueDate: string | null; deadline: string }[] };
    deadlines?: { id: string; name: string; dueDate: string; state: string; daysLeft: number | null }[];
    people?: { working: { name: string; project: string; since: string; onBreak: boolean }[]; onLeave: { name: string; type: string }[]; staff: number };
    tasks?: { open: number; overdue: number; mine: number; items: { id: string; title: string; project: string; projectId: string; assignee: string | null; dueDate: string | null; overdue: boolean }[] };
    materials?: { monthValue: number; top: { name: string; unit: string; qty: number; value: number }[]; low: { name: string; stock: number; min: number; unit: string }[] };
    expenses?: { approved: number; pending: number; pendingCount: number; toReimburse: number };
    revenue?: { months: { month: string; revenue: number; costs: number; profit: number }[]; totals: { revenue: number; costs: number; profit: number }; receivables: { outstanding: number; overdue: number; overdueCount: number } };
    approvals?: { kind: string; label: string; count: number; link: string }[];
    alerts?: { id: string; title: string; message: string; link: string | null; at: string }[];
  };
}

const time = (d: string) => new Date(d).toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit' });
const num = (n: number) => n.toLocaleString('cs-CZ', { maximumFractionDigits: 2 });

function Stat({ label, value, note, tone }: { label: string; value: ReactNode; note?: ReactNode; tone?: 'copper' | 'danger' }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className={`stat-value ${tone === 'copper' ? 'copper' : tone === 'danger' ? 'danger-text' : ''}`}>{value}</div>
      {note && <div className="stat-note">{note}</div>}
    </div>
  );
}

function render(id: string, w: Dash['widgets']): ReactNode {
  switch (id) {
    case 'projects': {
      const p = w.projects!;
      return (
        <>
          <div className="stats three">
            <Stat label="Probíhá" value={p.active} />
            <Stat label="Plánované" value={p.planned} />
            <Stat label="Dokončené" value={p.completed} />
          </div>
          {p.recent.length ? (
            <ul className="plain-list dash-list">
              {p.recent.map((x) => (
                <li key={x.id}>
                  <Link to={`/firma/stavby/${x.id}`}><strong>{x.name}</strong></Link>
                  <span className="muted small">{x.address}</span>
                  {x.dueDate && <span className={`badge dl-${x.deadline}`}>do {date(x.dueDate)}</span>}
                </li>
              ))}
            </ul>
          ) : <Empty>Žádná probíhající stavba</Empty>}
        </>
      );
    }
    case 'deadlines':
      return w.deadlines!.length ? (
        <ul className="plain-list dash-list">
          {w.deadlines!.map((d) => (
            <li key={d.id}>
              <Link to={`/firma/stavby/${d.id}`}><strong>{d.name}</strong></Link>
              <span className="num small">{date(d.dueDate)}</span>
              <span className={`badge dl-${d.state}`}>{d.state === 'overdue' ? `${DEADLINE_LABEL.overdue} (${-(d.daysLeft ?? 0)} d)` : d.daysLeft === 0 ? 'Dnes' : `za ${d.daysLeft} d`}</span>
            </li>
          ))}
        </ul>
      ) : <Empty>V příštích 14 dnech nekončí žádná stavba</Empty>;
    case 'people': {
      const p = w.people!;
      return (
        <>
          <div className="stats three">
            <Stat label="Právě v práci" value={p.working.length} note={`z ${p.staff} aktivních`} />
            <Stat label="Na pauze" value={p.working.filter((x) => x.onBreak).length} />
            <Stat label="Nepřítomní dnes" value={p.onLeave.length} />
          </div>
          {p.working.length ? (
            <ul className="plain-list dash-list">
              {p.working.map((x, i) => (
                <li key={i}><strong>{x.name}</strong><span className="muted small">{x.project}</span><span className="num small nowrap">od {time(x.since)}{x.onBreak ? ' · pauza' : ''}</span></li>
              ))}
            </ul>
          ) : <Empty>Nikdo není přihlášen v docházce</Empty>}
          {p.onLeave.length > 0 && <p className="small muted" style={{ marginTop: 8 }}>Nepřítomní: {p.onLeave.map((l) => `${l.name} (${LEAVE_LABEL[l.type] ?? l.type})`).join(', ')}</p>}
        </>
      );
    }
    case 'tasks': {
      const t = w.tasks!;
      return (
        <>
          <div className="stats three">
            <Stat label="Otevřené" value={t.open} />
            <Stat label="Po termínu" value={t.overdue} tone={t.overdue ? 'danger' : undefined} />
            <Stat label="Moje" value={t.mine} />
          </div>
          {t.items.length ? (
            <ul className="plain-list dash-list">
              {t.items.map((x) => (
                <li key={x.id}>
                  <Link to={`/firma/stavby/${x.projectId}`}><strong>{x.title}</strong></Link>
                  <span className="muted small">{x.project}{x.assignee ? ` · ${x.assignee}` : ''}</span>
                  {x.dueDate && <span className={`num small nowrap ${x.overdue ? 'danger-text' : ''}`}>{date(x.dueDate)}</span>}
                </li>
              ))}
            </ul>
          ) : <Empty>Žádné otevřené úkoly</Empty>}
        </>
      );
    }
    case 'materials': {
      const m = w.materials!;
      return (
        <>
          <div className="stats two">
            <Stat label="Spotřeba tento měsíc" value={money(m.monthValue)} />
            <Stat label="Pod minimem skladu" value={m.low.length} tone={m.low.length ? 'copper' : undefined} />
          </div>
          {m.top.length ? (
            <ul className="plain-list dash-list">
              {m.top.map((x) => <li key={x.name}><strong>{x.name}</strong><span className="num small">{num(x.qty)} {x.unit}</span><span className="num small">{money(x.value)}</span></li>)}
            </ul>
          ) : <Empty>Tento měsíc zatím žádná spotřeba</Empty>}
          {m.low.length > 0 && <p className="small" style={{ marginTop: 8 }}><span className="copper-text">Doplnit:</span> {m.low.map((l) => `${l.name} (${num(l.stock)}/${num(l.min)} ${l.unit})`).join(', ')}</p>}
        </>
      );
    }
    case 'expenses': {
      const e = w.expenses!;
      return (
        <>
          <div className="stats two">
            <Stat label="Schváleno tento měsíc" value={money(e.approved)} />
            <Stat label="Čeká na schválení" value={money(e.pending)} note={`${e.pendingCount} výdajů`} />
          </div>
          <div className="kv-line"><span>K proplacení zaměstnancům</span><strong className="num">{money(e.toReimburse)}</strong></div>
        </>
      );
    }
    case 'revenue': {
      const r = w.revenue!;
      return (
        <>
          <div className="stats three">
            <Stat label="Tržby (6 měsíců)" value={money(r.totals.revenue)} />
            <Stat label="Náklady" value={money(r.totals.costs)} />
            <Stat label="Výsledek" value={money(r.totals.profit)} tone={r.totals.profit < 0 ? 'danger' : undefined} />
          </div>
          <MonthChart months={r.months} />
          {r.receivables.overdueCount > 0 && <p className="small danger-text" style={{ marginTop: 8 }}>Po splatnosti: {money(r.receivables.overdue)} ({r.receivables.overdueCount} faktur)</p>}
        </>
      );
    }
    case 'approvals':
      return (
        <ul className="plain-list dash-list">
          {w.approvals!.map((a) => (
            <li key={a.kind}><Link to={a.link}>{a.label}</Link><span className={`badge ${a.count ? 'warn' : 'ok'}`}>{a.count ? `${a.count} čeká` : 'Vše vyřízeno'}</span></li>
          ))}
        </ul>
      );
    case 'alerts':
      return w.alerts!.length ? (
        <ul className="plain-list dash-list">
          {w.alerts!.map((a) => (
            <li key={a.id}>
              {a.link ? <Link to={a.link}><strong>{a.title}</strong></Link> : <strong>{a.title}</strong>}
              <span className="muted small">{a.message}</span>
            </li>
          ))}
        </ul>
      ) : <Empty>Žádná nepřečtená upozornění</Empty>;
    default:
      return null;
  }
}

/** Firemní přehled (sekce 6.2) – widgety podle nastavení firmy a oprávnění uživatele. */
export function CompanyHome() {
  const { me, can } = useCompany();
  const { data, error, loading } = useApi<Dash>('/company/dashboard');
  if (!me) return null;
  const layout = me.config.dashboard.filter((w) => !w.hidden && data?.widgets[w.id as keyof Dash['widgets']]);
  return (
    <>
      <PageHead
        eyebrow={new Date().toLocaleDateString('cs-CZ', { weekday: 'long', day: 'numeric', month: 'long' })}
        title={`Dobrý den, ${me.user.firstName}.`}
        actions={can('settings:update') ? <Link className="btn secondary small" to="/firma/nastaveni">Upravit přehled</Link> : undefined}
      />
      {error && <Alert kind="error">{error}</Alert>}
      {loading && !data && <Loading />}
      {data && (
        <div className="widgets">
          {layout.map((w, i) => (
            <section key={w.id} className={`widget ${w.size}`} aria-labelledby={`w-${w.id}`}>
              <div className="widget-head"><span className="n">{String(i + 1).padStart(2, '0')}</span><h3 id={`w-${w.id}`}>{WIDGET_LABEL[w.id] ?? w.id}</h3></div>
              {render(w.id, data.widgets)}
            </section>
          ))}
          <section className="widget S">
            <div className="widget-head"><span className="n">{String(layout.length + 1).padStart(2, '0')}</span><h3>Předplatné</h3></div>
            <div className="kv">
              <div>Tarif</div><div>{me.subscription?.planCode ?? '—'}</div>
              <div>Platnost do</div><div className="num">{date(me.subscription?.expiresAt)}</div>
            </div>
          </section>
          <section className="widget S">
            <div className="widget-head"><span className="n">{String(layout.length + 2).padStart(2, '0')}</span><h3>Zaměstnanecká aplikace</h3></div>
            <img src="/api/v1/public/qr/employee-app.svg" alt="QR kód pro stažení zaměstnanecké aplikace" width={120} height={120} />
            <p className="small muted" style={{ wordBreak: 'break-all' }}>{me.employeeAppUrl}</p>
          </section>
        </div>
      )}
    </>
  );
}
