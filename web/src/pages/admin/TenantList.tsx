import { useMemo } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Alert, Badge, DataTable, Loading, PageHead } from '../../components/ui';
import { date, daysUntil, money, STATUS_LABEL } from '../../lib/format';
import { useApi } from '../../lib/useApi';

export interface TenantRow {
  tenantId: string;
  companyName: string;
  ico: string;
  email: string;
  contactName: string;
  status: string;
  createdAt: string;
  planCode: string | null;
  planName: string | null;
  billingPeriod: string | null;
  expiresAt: string | null;
  monthlyRevenue: number;
  employees: number;
  unpaidCount: number;
  unpaidAmount: number;
  lastLoginAt: string | null;
}

export function ExpiryCell({ d }: { d: string | null }) {
  const n = daysUntil(d);
  const color = n === null ? undefined : n < 0 ? 'var(--error)' : n <= 14 ? 'var(--warn)' : undefined;
  return <span className="num" style={{ color, fontWeight: color ? 700 : undefined }}>{date(d)}{n !== null && n >= 0 && n <= 14 ? ` · ${n} d` : ''}</span>;
}

export function TenantList() {
  const [sp, setSp] = useSearchParams();
  const nav = useNavigate();
  const qs = useMemo(() => {
    const p = new URLSearchParams();
    for (const k of ['status', 'search', 'plan', 'expiringDays', 'unpaid']) if (sp.get(k)) p.set(k, sp.get(k)!);
    return p.toString();
  }, [sp]);
  const { data, error, loading } = useApi<{ items: TenantRow[] }>(`/admin/tenants${qs ? `?${qs}` : ''}`);
  const plans = useApi<{ items: { code: string; name: string }[] }>('/admin/plans');
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(sp);
    if (v) n.set(k, v);
    else n.delete(k);
    setSp(n, { replace: true });
  };
  return (
    <>
      <PageHead eyebrow="02 · Pronájmy" title="Firemní pronájmy" actions={<Link className="btn" to="/admin/pronajmy/novy">Vytvořit pronájem</Link>} />
      <div className="form-row" style={{ marginBottom: 8 }}>
        <div className="field"><label htmlFor="f-s">Hledat</label><input id="f-s" type="search" placeholder="Název, IČO, e-mail, ID" defaultValue={sp.get('search') ?? ''} onChange={(e) => set('search', e.target.value)} /></div>
        <div className="field">
          <label htmlFor="f-st">Stav</label>
          <select id="f-st" value={sp.get('status') ?? ''} onChange={(e) => set('status', e.target.value)}>
            <option value="">Všechny</option>
            {['active', 'pending_activation', 'suspended', 'expired', 'terminated'].map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="f-p">Tarif</label>
          <select id="f-p" value={sp.get('plan') ?? ''} onChange={(e) => set('plan', e.target.value)}>
            <option value="">Všechny</option>
            {plans.data?.items.map((p) => <option key={p.code} value={p.code}>{p.name}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="f-e">Expirace</label>
          <select id="f-e" value={sp.get('expiringDays') ?? ''} onChange={(e) => set('expiringDays', e.target.value)}>
            <option value="">Kdykoliv</option>
            <option value="7">Do 7 dní</option>
            <option value="14">Do 14 dní</option>
            <option value="30">Do 30 dní</option>
          </select>
        </div>
        <label className="check" style={{ alignSelf: 'end', marginBottom: 26 }}>
          <input type="checkbox" checked={sp.get('unpaid') === '1'} onChange={(e) => set('unpaid', e.target.checked ? '1' : '')} /> Jen s neuhrazenou platbou
        </label>
      </div>
      {error && <Alert kind="error">{error}</Alert>}
      {loading && !data ? <Loading /> : data && (
        <>
          <p className="muted small mono">{data.items.length} ZÁZNAMŮ</p>
          <DataTable
            rows={data.items}
            rowKey={(r) => r.tenantId}
            onRowClick={(r) => nav(`/admin/pronajmy/${r.tenantId}`)}
            empty="Zatím nemáte žádné pronájmy. Vytvořte první pomocí průvodce."
            columns={[
              { head: 'Společnost', cell: (r) => <><strong>{r.companyName}</strong><div className="muted small mono">{r.tenantId} · IČO {r.ico}</div></> },
              { head: 'Stav', cell: (r) => <Badge status={r.status} /> },
              { head: 'Tarif', cell: (r) => <>{r.planName ?? '—'}<div className="muted small">{r.billingPeriod === 'yearly' ? 'ročně' : 'měsíčně'}</div></> },
              { head: 'Expirace', cell: (r) => <ExpiryCell d={r.expiresAt} /> },
              { head: 'MRR', num: true, cell: (r) => money(r.monthlyRevenue) },
              { head: 'Zaměstn.', num: true, cell: (r) => r.employees },
              { head: 'Dluh', num: true, cell: (r) => (r.unpaidCount ? <span style={{ color: 'var(--error)', fontWeight: 700 }}>{money(r.unpaidAmount)}</span> : '—') },
            ]}
            mobile={(r) => ({
              title: r.companyName,
              meta: [<><Badge status={r.status} /><span>{r.planName}</span></>, <><span>Expirace</span><ExpiryCell d={r.expiresAt} /></>, <><span className="mono">{r.tenantId}</span><span>{money(r.monthlyRevenue)}/měs.</span></>],
            })}
          />
        </>
      )}
    </>
  );
}
