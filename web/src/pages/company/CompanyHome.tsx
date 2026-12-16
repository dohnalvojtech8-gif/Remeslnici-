import { useEffect, useState } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { Alert, Loading } from '../../components/ui';
import { api, ApiError, errorText } from '../../lib/api';
import { date, MODULE_LABEL, ROLE_LABEL } from '../../lib/format';

interface Me {
  user: { email: string; firstName: string; lastName: string; role: string };
  tenant: { tenantId: string; companyName: string; branding: { displayName: string; logoUrl?: string; primaryColor: string; accentColor: string }; modules: string[]; activatedAt: string };
  subscription: { planCode: string; expiresAt: string; billingPeriod: string } | null;
  employeeAppUrl: string;
}

/**
 * Úvod firemního rozhraní po aktivaci. Plnohodnotná firemní administrace
 * (dashboard, zaměstnanci, role, oprávnění) je předmětem Etapy 2.
 */
export function CompanyHome() {
  const nav = useNavigate();
  const [me, setMe] = useState<Me | null>(null);
  const [err, setErr] = useState<ApiError | null>(null);
  useEffect(() => {
    api.get<Me>('/company/me').then(setMe).catch((e) => setErr(e));
  }, []);
  if (err?.status === 401) return <Navigate to="/firma/prihlaseni" replace />;
  if (err) return <div className="content"><Alert kind="error">{errorText(err)}</Alert></div>;
  if (!me) return <div className="content"><Loading /></div>;
  const b = me.tenant.branding;
  return (
    <div style={{ minHeight: '100%' }}>
      <header style={{ background: b.primaryColor, color: '#F5F3EE', padding: '20px 32px', display: 'flex', alignItems: 'center', gap: 16, borderBottom: `4px solid ${b.accentColor}` }}>
        {b.logoUrl && <img src={b.logoUrl} alt="" style={{ height: 36 }} />}
        <div style={{ flex: 1 }}>
          <div style={{ fontFamily: 'var(--font-display)', fontWeight: 800, fontSize: 20 }}>{b.displayName}</div>
          <div className="mono" style={{ opacity: 0.7 }}>{me.tenant.tenantId}</div>
        </div>
        <span className="small hide-sm">{me.user.firstName} {me.user.lastName} · {ROLE_LABEL[me.user.role]}</span>
        <button className="btn secondary small" style={{ color: '#F5F3EE', borderColor: '#F5F3EE' }} onClick={async () => { await api.post('/auth/logout'); nav('/firma/prihlaseni'); }}>Odhlásit</button>
      </header>
      <main className="content" style={{ margin: '0 auto' }}>
        <div className="page-head">
          <div>
            <div className="eyebrow">Firemní prostředí je aktivní</div>
            <h1>Vítejte, {me.user.firstName}.</h1>
          </div>
        </div>
        <div className="grid cols-2">
          <div className="panel">
            <h3 style={{ marginBottom: 12 }}>Předplatné</h3>
            <div className="kv">
              <div>Tarif</div><div>{me.subscription?.planCode}</div>
              <div>Platnost do</div><div className="num">{date(me.subscription?.expiresAt)}</div>
              <div>Aktivováno</div><div className="num">{date(me.tenant.activatedAt)}</div>
              <div>Povolené moduly</div><div>{me.tenant.modules.map((m) => MODULE_LABEL[m] ?? m).join(', ') || '—'}</div>
            </div>
          </div>
          <div className="panel">
            <h3 style={{ marginBottom: 12 }}>Zaměstnanecká aplikace</h3>
            <img src="/api/v1/public/qr/employee-app.svg" alt="QR kód pro stažení zaměstnanecké aplikace" width={160} height={160} />
            <p className="small muted">{me.employeeAppUrl}</p>
          </div>
        </div>
        <Alert kind="info">Správa zaměstnanců, rolí, oprávnění a firemní dashboard budou k dispozici v další etapě vývoje.</Alert>
      </main>
    </div>
  );
}
