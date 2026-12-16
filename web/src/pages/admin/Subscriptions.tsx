import { useNavigate } from 'react-router';
import { Alert, Badge, DataTable, Loading, PageHead } from '../../components/ui';
import { date, money } from '../../lib/format';
import { useApi } from '../../lib/useApi';
import { ExpiryCell } from './TenantList';

interface Row { tenantId: string; companyName: string; status: string; planName: string; billingPeriod: string; startsAt: string; expiresAt: string; autoRenew: boolean; discountPercent: number; trialEndsAt: string | null; monthlyRevenue: number }

export function Subscriptions() {
  const nav = useNavigate();
  const { data, error, loading } = useApi<{ items: Row[] }>('/admin/subscriptions');
  const active = data?.items.filter((r) => r.status === 'active') ?? [];
  const mrr = active.reduce((s, r) => s + r.monthlyRevenue, 0);
  return (
    <>
      <PageHead eyebrow="03 · Předplatná" title="Předplatná podle expirace" />
      {error && <Alert kind="error">{error}</Alert>}
      {loading && !data ? <Loading /> : data && (
        <>
          <div className="stats" style={{ marginBottom: 32 }}>
            <div className="stat"><div className="stat-label">Předplatných</div><div className="stat-value">{data.items.length}</div></div>
            <div className="stat"><div className="stat-label">Aktivních</div><div className="stat-value">{active.length}</div></div>
            <div className="stat"><div className="stat-label">MRR aktivních</div><div className="stat-value">{money(mrr)}</div></div>
            <div className="stat"><div className="stat-label">Ve zkušební době</div><div className="stat-value">{data.items.filter((r) => r.trialEndsAt && new Date(r.trialEndsAt) > new Date()).length}</div></div>
          </div>
          <DataTable
            rows={data.items}
            rowKey={(r) => r.tenantId}
            onRowClick={(r) => nav(`/admin/pronajmy/${r.tenantId}`)}
            empty="Žádná předplatná"
            columns={[
              { head: 'Společnost', cell: (r) => <strong>{r.companyName}</strong> },
              { head: 'Stav', cell: (r) => <Badge status={r.status} /> },
              { head: 'Tarif', cell: (r) => r.planName },
              { head: 'Období', cell: (r) => (r.billingPeriod === 'yearly' ? 'Roční' : 'Měsíční') },
              { head: 'Zahájení', cell: (r) => <span className="num">{date(r.startsAt)}</span> },
              { head: 'Expirace', cell: (r) => <ExpiryCell d={r.expiresAt} /> },
              { head: 'Sleva', num: true, cell: (r) => (r.discountPercent ? `${r.discountPercent} %` : '—') },
              { head: 'Auto. obnova', cell: (r) => (r.autoRenew ? 'Ano' : 'Ne') },
              { head: 'MRR', num: true, cell: (r) => money(r.monthlyRevenue) },
            ]}
            mobile={(r) => ({ title: r.companyName, meta: [<><Badge status={r.status} /><span>{r.planName}</span></>, <><span>Expirace</span><ExpiryCell d={r.expiresAt} /></>, <><span>MRR</span><span>{money(r.monthlyRevenue)}</span></>] })}
          />
        </>
      )}
    </>
  );
}
