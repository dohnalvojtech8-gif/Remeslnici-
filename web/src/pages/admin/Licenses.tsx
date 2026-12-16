import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Alert, Badge, DataTable, Loading, PageHead, Tabs } from '../../components/ui';
import { dateTime } from '../../lib/format';
import { useApi } from '../../lib/useApi';

interface Lic { _id: string; tenantId: string; companyName: string; keyHint: string; status: string; createdAt: string; createdBy: string; activatedAt: string | null; revokedAt: string | null }

export function Licenses() {
  const [status, setStatus] = useState<'' | 'issued' | 'activated' | 'revoked'>('');
  const nav = useNavigate();
  const { data, error, loading } = useApi<{ items: Lic[] }>(`/admin/licenses${status ? `?status=${status}` : ''}`);
  return (
    <>
      <PageHead eyebrow="04 · Licence" title="Licence a aktivační klíče">
        <p className="muted" style={{ maxWidth: 640, marginBottom: 0 }}>Aktivační klíče jsou jednorázové a ukládají se pouze jako kryptografický hash. Plný klíč se zobrazí jen jednou při vystavení.</p>
      </PageHead>
      <Tabs value={status} onChange={setStatus} items={[{ id: '', label: 'Všechny' }, { id: 'issued', label: 'Čekají na aktivaci' }, { id: 'activated', label: 'Aktivované' }, { id: 'revoked', label: 'Zneplatněné' }]} />
      {error && <Alert kind="error">{error}</Alert>}
      {loading && !data ? <Loading /> : data && (
        <DataTable
          rows={data.items}
          rowKey={(r) => r._id}
          onRowClick={(r) => nav(`/admin/pronajmy/${r.tenantId}`)}
          columns={[
            { head: 'ID licence', cell: (r) => <span className="mono">{r._id}</span> },
            { head: 'Klíč', cell: (r) => <span className="mono muted">RMSL-•••••-{r.keyHint}</span> },
            { head: 'Firma', cell: (r) => <>{r.companyName}<div className="muted small mono">{r.tenantId}</div></> },
            { head: 'Stav', cell: (r) => <Badge status={r.status} /> },
            { head: 'Vytvořeno', cell: (r) => <span className="num">{dateTime(r.createdAt)}</span> },
            { head: 'Aktivováno', cell: (r) => <span className="num">{dateTime(r.activatedAt)}</span> },
          ]}
          mobile={(r) => ({ title: r.companyName, meta: [<><span className="mono">{r._id}</span><Badge status={r.status} /></>, <><span>Vytvořeno</span><span>{dateTime(r.createdAt)}</span></>] })}
        />
      )}
    </>
  );
}
