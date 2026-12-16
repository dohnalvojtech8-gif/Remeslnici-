import { useApi } from '../../lib/useApi';
import { money } from '../../lib/format';
import { Alert, DataTable, Field, Loading, PageHead } from '../../components/ui';
import type { Project } from '../../lib/projects';
import { ExportButtons, useFinFilter } from './Finance';

interface Row { userId: string; name: string; position: string | null; hours: number; days: number; overtimeHours: number; projects: number; worklogs: number; worklogHours: number; materialEntries: number; expenses: number; expenseCount: number; labourCost?: number }

const h = (n: number) => n.toLocaleString('cs-CZ', { maximumFractionDigits: 1 });

/** Výkonnost zaměstnanců: odpracované hodiny, přesčasy, zápisy, materiál, výdaje (náklad práce jen s oprávněním financí). */
export function Statistics() {
  const { f, setF, qs } = useFinFilter(1);
  const projects = useApi<{ items: Project[] }>('/company/projects?status=all');
  const { data, error, loading } = useApi<{ items: Row[]; showCost: boolean }>(`/company/statistics/employees?${qs}`);
  const maxH = Math.max(1, ...(data?.items.map((r) => r.hours) ?? [1]));
  const total = data?.items.reduce((s, r) => s + r.hours, 0) ?? 0;
  return (
    <>
      <PageHead eyebrow="PŘEHLEDY" title="Statistiky" actions={<ExportButtons report="employees" qs={qs} perm="statistics:export" />} />
      <div className="form-row filters">
        <Field label="Od"><input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
        <Field label="Do"><input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
        <Field label="Stavba"><select value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value })}><option value="">Všechny</option>{projects.data?.items.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
      </div>
      {error && <Alert kind="error">{error}</Alert>}
      {loading && !data ? <Loading /> : data && (
        <>
          <div className="stats">
            <div className="stat"><div className="stat-label">Odpracováno celkem</div><div className="stat-value num">{h(total)} h</div></div>
            <div className="stat"><div className="stat-label">Přesčasy</div><div className="stat-value num">{h(data.items.reduce((s, r) => s + r.overtimeHours, 0))} h</div></div>
            <div className="stat"><div className="stat-label">Pracovní zápisy</div><div className="stat-value num">{data.items.reduce((s, r) => s + r.worklogs, 0)}</div></div>
            {data.showCost && <div className="stat"><div className="stat-label">Náklad práce</div><div className="stat-value num">{money(data.items.reduce((s, r) => s + (r.labourCost ?? 0), 0))}</div></div>}
          </div>
          <h3 className="sub-h">Výkonnost zaměstnanců</h3>
          <DataTable rows={data.items} rowKey={(r) => r.userId} empty="V období nejsou žádné záznamy."
            columns={[
              { head: 'Zaměstnanec', cell: (r) => <><strong>{r.name}</strong>{r.position && <div className="small muted">{r.position}</div>}</> },
              { head: 'Odpracováno', num: true, cell: (r) => <div className="hbar"><span style={{ width: `${Math.round((r.hours / maxH) * 80)}px` }} /><b>{h(r.hours)} h</b></div> },
              { head: 'Dní', num: true, cell: (r) => r.days },
              { head: 'Přesčasy', num: true, cell: (r) => (r.overtimeHours ? <span className="copper-text">{h(r.overtimeHours)} h</span> : '—') },
              { head: 'Staveb', num: true, cell: (r) => r.projects },
              { head: 'Zápisů', num: true, cell: (r) => r.worklogs },
              { head: 'Materiál', num: true, cell: (r) => r.materialEntries },
              { head: 'Výdaje', num: true, cell: (r) => money(r.expenses) },
              ...(data.showCost ? [{ head: 'Náklad práce', num: true, cell: (r: Row) => money(r.labourCost ?? 0) }] : []),
            ]}
            mobile={(r) => ({ title: r.name, meta: [<><span>Odpracováno</span><strong>{h(r.hours)} h</strong></>, <><span>Přesčasy {h(r.overtimeHours)} h</span><span>{r.days} dní</span></>] })} />
          <p className="small muted">Hodiny jsou z docházky (bez zamítnutých záznamů). Přesčas = práce nad nastavenou délku pracovního dne.</p>
        </>
      )}
    </>
  );
}
