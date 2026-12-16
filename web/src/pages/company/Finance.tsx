import { useMemo, useState } from 'react';
import { api, download, errorText } from '../../lib/api';
import { useCompany } from '../../lib/company';
import { useApi } from '../../lib/useApi';
import { date, money, toInputDate } from '../../lib/format';
import { Alert, DataTable, Empty, Field, Loading, Modal, PageHead, Tabs, useToast } from '../../components/ui';
import type { Project } from '../../lib/projects';
import { CATEGORY } from './Expenses';
import { InvoicesTab } from './Invoices';

interface Fin { revenue: number; received: number; labourHours: number; labourCost: number; materialCost: number; expenses: number; costs: number; profit: number; margin: number | null }
interface Overview { range: { from: string; to: string }; totals: Fin; receivables: { outstanding: number; overdue: number; overdueCount: number }; months: (Fin & { month: string })[]; expensesByCategory: { category: string; label: string; amount: number }[]; ratesMissing: string[] }
interface CostRow extends Fin { id: string; name: string; status: string; managerName: string | null; budget: number | null; budgetUsed: number | null }

export const SERIES = { revenue: '#2F6FA3', costs: '#B76B45' };
const pct = (n: number | null) => (n == null ? '—' : `${n.toLocaleString('cs-CZ')} %`);
const hrs = (n: number) => `${n.toLocaleString('cs-CZ', { maximumFractionDigits: 1 })} h`;
const monthLabel = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString('cs-CZ', { month: 'short', year: '2-digit' });

type Tab = 'overview' | 'projects' | 'invoices' | 'settings';

export function Finance() {
  const { can } = useCompany();
  const tabs: { id: Tab; label: string }[] = [
    ...(can('finance:view') ? [{ id: 'overview' as Tab, label: 'Přehled' }, { id: 'projects' as Tab, label: 'Nákladovost staveb' }] : []),
    ...(can('invoices:view') ? [{ id: 'invoices' as Tab, label: 'Faktury' }] : []),
    ...(can('finance:manage') || can('invoices:update') ? [{ id: 'settings' as Tab, label: 'Fakturace a sazby' }] : []),
  ];
  const [tab, setTab] = useState<Tab>(tabs[0]?.id ?? 'overview');
  if (!tabs.length) return <Alert kind="warn">K financím nemáte oprávnění.</Alert>;
  return (
    <>
      <PageHead eyebrow="FINANCE" title="Finance" />
      <Tabs value={tab} onChange={setTab} items={tabs} />
      {tab === 'overview' && <OverviewTab />}
      {tab === 'projects' && <ProjectsTab />}
      {tab === 'invoices' && <InvoicesTab />}
      {tab === 'settings' && <SettingsTab />}
    </>
  );
}

/** Filtry podle specifikace: období, stavba, stavbyvedoucí, zaměstnanec, kategorie, dodavatel. */
export function useFinFilter(defaultMonths = 6) {
  const now = new Date();
  const [f, setF] = useState({ from: toInputDate(new Date(now.getFullYear(), now.getMonth() - (defaultMonths - 1), 1)), to: toInputDate(now), projectId: '', managerId: '', userId: '', category: '', supplier: '' });
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]).toString();
  return { f, setF, qs };
}

function FinFilters({ f, setF, extended = true }: { f: ReturnType<typeof useFinFilter>['f']; setF: ReturnType<typeof useFinFilter>['setF']; extended?: boolean }) {
  const projects = useApi<{ items: Project[] }>('/company/projects?status=all');
  const people = useApi<{ items: { id: string; firstName: string; lastName: string; role: string }[] }>('/company/employees');
  const managers = people.data?.items.filter((u) => ['owner', 'admin', 'site_manager'].includes(u.role)) ?? [];
  return (
    <div className="form-row filters">
      <Field label="Od"><input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
      <Field label="Do"><input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
      <Field label="Stavba"><select value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value })}><option value="">Všechny</option>{projects.data?.items.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
      <Field label="Stavbyvedoucí"><select value={f.managerId} onChange={(e) => setF({ ...f, managerId: e.target.value })}><option value="">Všichni</option>{managers.map((u) => <option key={u.id} value={u.id}>{u.firstName} {u.lastName}</option>)}</select></Field>
      {extended && (
        <>
          <Field label="Zaměstnanec"><select value={f.userId} onChange={(e) => setF({ ...f, userId: e.target.value })}><option value="">Všichni</option>{people.data?.items.map((u) => <option key={u.id} value={u.id}>{u.firstName} {u.lastName}</option>)}</select></Field>
          <Field label="Kategorie výdajů"><select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}><option value="">Všechny</option>{Object.entries(CATEGORY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
          <Field label="Dodavatel"><input value={f.supplier} onChange={(e) => setF({ ...f, supplier: e.target.value })} placeholder="např. DEK" /></Field>
        </>
      )}
    </div>
  );
}

export function ExportButtons({ report, qs, perm }: { report: string; qs: string; perm: string }) {
  const { can } = useCompany();
  const toast = useToast();
  if (!can(perm)) return null;
  const go = (format: string) => download('GET', `/company/finance/export?report=${report}&format=${format}&${qs}`, `${report}.${format}`).catch((e) => toast(errorText(e), 'error'));
  return (
    <div className="export-btns">
      <span className="small muted">Export</span>
      <button className="btn secondary small" onClick={() => go('csv')}>CSV</button>
      <button className="btn secondary small" onClick={() => go('xlsx')}>Excel</button>
      <button className="btn secondary small" onClick={() => go('pdf')}>PDF</button>
    </div>
  );
}

function OverviewTab() {
  const { f, setF, qs } = useFinFilter();
  const { data, error, loading } = useApi<Overview>(`/company/finance/overview?${qs}`);
  return (
    <>
      <FinFilters f={f} setF={setF} />
      <ExportButtons report="overview" qs={qs} perm="finance:export" />
      {error && <Alert kind="error">{error}</Alert>}
      {loading && !data ? <Loading /> : data && (
        <>
          {data.ratesMissing.length > 0 && <Alert kind="warn">Bez nákladové sazby (práce se počítá za 0 Kč): {data.ratesMissing.join(', ')}. Doplňte ji v záložce „Fakturace a sazby“.</Alert>}
          <div className="stats">
            <div className="stat"><div className="stat-label">Tržby bez DPH</div><div className="stat-value num">{money(data.totals.revenue)}</div><div className="stat-note">Přijato {money(data.totals.received)}</div></div>
            <div className="stat"><div className="stat-label">Náklady</div><div className="stat-value num">{money(data.totals.costs)}</div><div className="stat-note">Práce {money(data.totals.labourCost)} · materiál {money(data.totals.materialCost)} · výdaje {money(data.totals.expenses)}</div></div>
            <div className="stat"><div className="stat-label">Zisk</div><div className={`stat-value num ${data.totals.profit < 0 ? 'neg' : ''}`}>{money(data.totals.profit)}</div><div className="stat-note">Marže {pct(data.totals.margin)}</div></div>
            <div className="stat"><div className="stat-label">Odpracováno</div><div className="stat-value num">{hrs(data.totals.labourHours)}</div></div>
            <div className="stat"><div className="stat-label">Neuhrazené faktury</div><div className="stat-value num">{money(data.receivables.outstanding)}</div><div className={`stat-note ${data.receivables.overdue ? 'danger-text' : ''}`}>Po splatnosti {money(data.receivables.overdue)} ({data.receivables.overdueCount})</div></div>
          </div>
          <h3 className="sub-h">Tržby a náklady po měsících</h3>
          <MonthChart months={data.months} />
          <div className="fin-split">
            <div>
              <DataTable rows={data.months} rowKey={(m) => m.month}
                columns={[
                  { head: 'Měsíc', cell: (m) => monthLabel(m.month) },
                  { head: 'Tržby', num: true, cell: (m) => money(m.revenue) },
                  { head: 'Přijato', num: true, cell: (m) => money(m.received) },
                  { head: 'Práce', num: true, cell: (m) => money(m.labourCost) },
                  { head: 'Materiál', num: true, cell: (m) => money(m.materialCost) },
                  { head: 'Výdaje', num: true, cell: (m) => money(m.expenses) },
                  { head: 'Zisk', num: true, cell: (m) => <span className={m.profit < 0 ? 'danger-text' : ''}>{money(m.profit)}</span> },
                ]}
                mobile={(m) => ({ title: monthLabel(m.month), meta: [<><span>Tržby {money(m.revenue)}</span><span>Náklady {money(m.costs)}</span></>, <><span>Zisk</span><strong>{money(m.profit)}</strong></>] })} />
            </div>
            <div>
              <h3 className="sub-h" style={{ marginTop: 0 }}>Výdaje podle kategorie</h3>
              {!data.expensesByCategory.length ? <Empty>Žádné schválené výdaje v období.</Empty> : (
                <div className="cat-list">
                  {data.expensesByCategory.map((c) => (
                    <div key={c.category} className="cat-row">
                      <span>{c.label}</span><strong className="num">{money(c.amount)}</strong>
                      <span className="cat-bar"><i style={{ width: `${(c.amount / data.expensesByCategory[0].amount) * 100}%` }} /></span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </>
  );
}

/** Sloupcový graf tržby vs. náklady (dvě řady, jedna osa, tooltip; tabulka pod grafem je textová verze). */
export function MonthChart({ months }: { months: { month: string; revenue: number; costs: number; profit: number }[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...months.flatMap((m) => [m.revenue, m.costs]));
  const nice = useMemo(() => {
    const p = 10 ** Math.floor(Math.log10(max));
    const step = [1, 2, 2.5, 5, 10].map((s) => s * p).find((s) => max / s <= 5) ?? p * 10;
    return { step, top: Math.ceil(max / step) * step };
  }, [max]);
  const W = 720, H = 220, L = 64, B = 26, T = 8;
  const bw = (W - L) / Math.max(1, months.length);
  const y = (v: number) => T + (H - T - B) * (1 - v / nice.top);
  const ticks = Array.from({ length: Math.round(nice.top / nice.step) + 1 }, (_, i) => i * nice.step);
  const fmtK = (v: number) => (v >= 1000 ? `${(v / 1000).toLocaleString('cs-CZ')} tis.` : v.toLocaleString('cs-CZ'));
  const barW = Math.min(22, bw / 2 - 4);
  return (
    <div className="chart-box">
      <div className="legend"><span><i style={{ background: SERIES.revenue }} />Tržby bez DPH</span><span><i style={{ background: SERIES.costs }} />Náklady celkem</span></div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Tržby a náklady po měsících" onMouseLeave={() => setHover(null)}>
        {ticks.map((t) => <g key={t}><line x1={L} x2={W} y1={y(t)} y2={y(t)} stroke="#DCDDD8" strokeWidth={t === 0 ? 1 : 0.5} /><text x={L - 8} y={y(t) + 4} textAnchor="end" className="axis">{fmtK(t)}</text></g>)}
        {months.map((m, i) => {
          const cx = L + bw * i + bw / 2;
          const bar = (v: number, x: number, c: string) => {
            const h = Math.max(0, y(0) - y(Math.max(0, v)));
            if (h <= 0) return null;
            const r = Math.min(4, h, barW / 2);
            return <path d={`M${x},${y(0)} V${y(0) - h + r} q0,-${r} ${r},-${r} H${x + barW - r} q${r},0 ${r},${r} V${y(0)} Z`} fill={c} />;
          };
          return (
            <g key={m.month} onMouseEnter={() => setHover(i)}>
              <rect x={L + bw * i} y={T} width={bw} height={H - T - B} fill={hover === i ? 'rgba(24,35,46,.05)' : 'transparent'} />
              {bar(m.revenue, cx - barW - 1, SERIES.revenue)}
              {bar(m.costs, cx + 1, SERIES.costs)}
              <text x={cx} y={H - 8} textAnchor="middle" className="axis">{monthLabel(m.month)}</text>
            </g>
          );
        })}
      </svg>
      {hover != null && months[hover] && (
        <div className="chart-tip" style={{ left: `${((L + bw * hover + bw / 2) / W) * 100}%` }}>
          <strong>{monthLabel(months[hover].month)}</strong>
          <div><i style={{ background: SERIES.revenue }} />Tržby <b>{money(months[hover].revenue)}</b></div>
          <div><i style={{ background: SERIES.costs }} />Náklady <b>{money(months[hover].costs)}</b></div>
          <div className="muted">Zisk <b>{money(months[hover].profit)}</b></div>
        </div>
      )}
    </div>
  );
}

function ProjectsTab() {
  const { f, setF, qs } = useFinFilter();
  const [allTime, setAllTime] = useState(true);
  const q = allTime ? new URLSearchParams(qs).toString().replace(/(^|&)(from|to)=[^&]*/g, '') : qs;
  const { data, error, loading } = useApi<{ items: CostRow[]; overhead: Fin | null }>(`/company/finance/projects?${q}`);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      <FinFilters f={f} setF={setF} extended={false} />
      <div className="row-between">
        <label className="check"><input type="checkbox" checked={allTime} onChange={(e) => setAllTime(e.target.checked)} /> Celá doba stavby (ignorovat období)</label>
        <ExportButtons report="projects" qs={q} perm="finance:export" />
      </div>
      {error && <Alert kind="error">{error}</Alert>}
      {loading && !data ? <Loading /> : data && (
        <>
          <DataTable rows={data.items} rowKey={(r) => r.id} onRowClick={(r) => setOpen(r.id)}
            columns={[
              { head: 'Stavba', cell: (r) => <><strong>{r.name}</strong><div className="small muted">{r.managerName ?? '—'}</div></> },
              { head: 'Rozpočet', num: true, cell: (r) => <>{money(r.budget)}{r.budgetUsed != null && <div className={`small ${r.budgetUsed > 100 ? 'danger-text' : 'muted'}`}>čerpáno {pct(r.budgetUsed)}</div>}</> },
              { head: 'Tržby', num: true, cell: (r) => money(r.revenue) },
              { head: 'Hodiny', num: true, cell: (r) => hrs(r.labourHours) },
              { head: 'Práce', num: true, cell: (r) => money(r.labourCost) },
              { head: 'Materiál', num: true, cell: (r) => money(r.materialCost) },
              { head: 'Výdaje', num: true, cell: (r) => money(r.expenses) },
              { head: 'Náklady', num: true, cell: (r) => <strong>{money(r.costs)}</strong> },
              { head: 'Zisk', num: true, cell: (r) => <span className={r.profit < 0 ? 'danger-text' : ''}>{money(r.profit)}<div className="small muted">{pct(r.margin)}</div></span> },
            ]}
            mobile={(r) => ({ title: r.name, meta: [<><span>Náklady</span><strong>{money(r.costs)}</strong></>, <><span>Tržby {money(r.revenue)}</span><span>Zisk {money(r.profit)}</span></>] })} />
          {data.overhead && <p className="small muted">Režie bez stavby: práce {money(data.overhead.labourCost)}, materiál {money(data.overhead.materialCost)}, výdaje {money(data.overhead.expenses)}.</p>}
        </>
      )}
      {open && <ProjectCostModal id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

interface CostDetail {
  project: { id: string; name: string; budget: number | null };
  totals: Fin;
  people: { userId: string; name: string; hours: number; cost: number; rate: number }[];
  materials: { name: string; qty: number; cost: number }[];
  plan: { name: string; unit: string; planned: number; actual: number; diff: number }[];
  expensesByCategory: { category: string; label: string; amount: number }[];
  invoices: { id: string; number: string; issueDate: string; base: number; total: number; paid: number; state: string }[];
}

function ProjectCostModal({ id, onClose }: { id: string; onClose: () => void }) {
  const { data, error } = useApi<CostDetail>(`/company/finance/projects/${id}`);
  return (
    <Modal title={data ? `Nákladovost – ${data.project.name}` : 'Nákladovost'} onClose={onClose}>
      {error && <Alert kind="error">{error}</Alert>}
      {!data ? <Loading /> : (
        <>
          <div className="stats two">
            <div className="stat"><div className="stat-label">Náklady</div><div className="stat-value num">{money(data.totals.costs)}</div>{data.project.budget != null && <div className="stat-note">z rozpočtu {money(data.project.budget)}</div>}</div>
            <div className="stat"><div className="stat-label">Zisk</div><div className="stat-value num">{money(data.totals.profit)}</div><div className="stat-note">Tržby {money(data.totals.revenue)}</div></div>
          </div>
          <h3 className="form-sub">Práce</h3>
          {!data.people.length ? <p className="small muted">Žádná docházka na stavbě.</p> : <table className="data compact"><thead><tr><th>Zaměstnanec</th><th className="num">Hodiny</th><th className="num">Sazba</th><th className="num">Náklad</th></tr></thead><tbody>{data.people.map((p) => <tr key={p.userId}><td>{p.name}</td><td className="num">{hrs(p.hours)}</td><td className="num">{p.rate ? `${p.rate} Kč/h` : <span className="danger-text">chybí</span>}</td><td className="num">{money(p.cost)}</td></tr>)}</tbody></table>}
          <h3 className="form-sub">Materiál – plán a skutečnost</h3>
          {!data.plan.length ? <p className="small muted">Stavba nemá zadaný potřebný materiál.</p> : <table className="data compact"><thead><tr><th>Materiál</th><th className="num">Plán</th><th className="num">Spotřeba</th><th className="num">Rozdíl</th></tr></thead><tbody>{data.plan.map((p) => <tr key={p.name}><td>{p.name}</td><td className="num">{p.planned} {p.unit}</td><td className="num">{p.actual} {p.unit}</td><td className={`num ${p.diff > 0 ? 'danger-text' : ''}`}>{p.diff > 0 ? '+' : ''}{p.diff} {p.unit}</td></tr>)}</tbody></table>}
          {data.materials.length > 0 && <table className="data compact"><thead><tr><th>Spotřebovaný materiál</th><th className="num">Množství</th><th className="num">Náklad</th></tr></thead><tbody>{data.materials.map((m) => <tr key={m.name}><td>{m.name}</td><td className="num">{m.qty.toLocaleString('cs-CZ')}</td><td className="num">{money(m.cost)}</td></tr>)}</tbody></table>}
          <h3 className="form-sub">Výdaje</h3>
          {!data.expensesByCategory.length ? <p className="small muted">Žádné schválené výdaje.</p> : data.expensesByCategory.map((c) => <div key={c.category} className="kv-line"><span>{c.label}</span><strong>{money(c.amount)}</strong></div>)}
          <h3 className="form-sub">Faktury</h3>
          {!data.invoices.length ? <p className="small muted">Ke stavbě zatím není vystavená faktura.</p> : data.invoices.map((i) => <div key={i.id} className="kv-line"><span>{i.number} · {date(i.issueDate)}</span><strong>{money(i.total)} <span className="small muted">uhrazeno {money(i.paid)}</span></strong></div>)}
        </>
      )}
    </Modal>
  );
}

interface Billing { bankAccount: string | null; iban: string | null; vatPayer: boolean; dueDays: number; numberPrefix: string | null; invoiceNote: string | null; defaultHourlyCost: number | null }

function SettingsTab() {
  const { can } = useCompany();
  const toast = useToast();
  const b = useApi<{ billing: Billing; company: { name: string; ico: string; dic: string | null; address: { street: string; city: string; zip: string } }; canEdit: boolean }>('/company/billing');
  const rates = useApi<{ items: { userId: string; name: string; position: string | null; hourlyCost: number | null }[] }>(can('finance:manage') ? '/company/finance/rates' : null);
  const [form, setForm] = useState<Billing | null>(null);
  const [rateEdit, setRateEdit] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const cur = form ?? b.data?.billing ?? null;
  if (b.error) return <Alert kind="error">{b.error}</Alert>;
  if (!cur || !b.data) return <Loading />;
  const c = b.data.company;
  const save = async () => {
    setBusy(true);
    try { await api.put('/company/billing', cur); toast('Fakturační údaje uloženy', 'ok'); setForm(null); await b.reload(); } catch (e) { toast(errorText(e), 'error'); } finally { setBusy(false); }
  };
  const saveRates = async () => {
    setBusy(true);
    try {
      const items = Object.entries(rateEdit).map(([userId, v]) => ({ userId, hourlyCost: v.trim() === '' ? null : Number(v.replace(',', '.')) }));
      if (items.some((i) => i.hourlyCost != null && (Number.isNaN(i.hourlyCost) || i.hourlyCost < 0))) throw new Error('Sazba musí být kladné číslo');
      await api.put('/company/finance/rates', { items });
      toast('Sazby uloženy', 'ok'); setRateEdit({}); await rates.reload();
    } catch (e) { toast(errorText(e), 'error'); } finally { setBusy(false); }
  };
  const set = (p: Partial<Billing>) => setForm({ ...cur, ...p });
  return (
    <div className="fin-split">
      <section>
        <h3 className="sub-h" style={{ marginTop: 0 }}>Fakturační údaje</h3>
        <p className="small muted">Dodavatel na fakturách: <strong>{c.name}</strong>, {c.address.street}, {c.address.zip} {c.address.city}, IČO {c.ico}{c.dic ? `, DIČ ${c.dic}` : ''}. Tyto údaje mění provozovatel platformy.</p>
        <fieldset disabled={!b.data.canEdit} className="plain">
          <div className="form-row">
            <Field label="Číslo účtu" hint="např. 123456789/0100"><input value={cur.bankAccount ?? ''} onChange={(e) => set({ bankAccount: e.target.value })} /></Field>
            <Field label="IBAN" hint="Pro QR platbu na faktuře"><input value={cur.iban ?? ''} onChange={(e) => set({ iban: e.target.value })} /></Field>
          </div>
          <div className="form-row">
            <Field label="Plátce DPH"><select value={cur.vatPayer ? '1' : '0'} onChange={(e) => set({ vatPayer: e.target.value === '1' })}><option value="1">Ano</option><option value="0">Ne</option></select></Field>
            <Field label="Splatnost (dní)"><input type="number" min={0} max={120} value={cur.dueDays} onChange={(e) => set({ dueDays: Number(e.target.value) })} /></Field>
            <Field label="Předpona čísla" hint="např. FV → FV20260001"><input value={cur.numberPrefix ?? ''} onChange={(e) => set({ numberPrefix: e.target.value.toUpperCase() })} maxLength={6} /></Field>
          </div>
          <Field label="Poznámka na faktury"><textarea rows={2} value={cur.invoiceNote ?? ''} onChange={(e) => set({ invoiceNote: e.target.value })} /></Field>
          <Field label="Výchozí nákladová sazba práce (Kč/h)" hint="Použije se pro zaměstnance bez vlastní sazby"><input type="number" min={0} value={cur.defaultHourlyCost ?? ''} onChange={(e) => set({ defaultHourlyCost: e.target.value === '' ? null : Number(e.target.value) })} /></Field>
          <button className="btn" disabled={busy || !form} onClick={save}>Uložit fakturační údaje</button>
        </fieldset>
      </section>
      {can('finance:manage') && (
        <section>
          <h3 className="sub-h" style={{ marginTop: 0 }}>Nákladové sazby zaměstnanců</h3>
          <p className="small muted">Kolik firmu stojí hodina práce (mzda + odvody). Slouží jen k výpočtu nákladovosti, zaměstnanci ji nevidí.</p>
          {!rates.data ? <Loading /> : (
            <>
              <table className="data compact"><thead><tr><th>Zaměstnanec</th><th className="num">Kč / hod</th></tr></thead>
                <tbody>{rates.data.items.map((r) => (
                  <tr key={r.userId}><td>{r.name}<div className="small muted">{r.position ?? ''}</div></td>
                    <td className="num"><input className="rate-input" inputMode="decimal" aria-label={`Sazba ${r.name}`} value={rateEdit[r.userId] ?? (r.hourlyCost ?? '').toString()} placeholder={cur.defaultHourlyCost ? String(cur.defaultHourlyCost) : '—'} onChange={(e) => setRateEdit({ ...rateEdit, [r.userId]: e.target.value })} /></td></tr>
                ))}</tbody>
              </table>
              <button className="btn" disabled={busy || !Object.keys(rateEdit).length} onClick={saveRates}>Uložit sazby</button>
            </>
          )}
        </section>
      )}
    </div>
  );
}
