import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Alert, Loading, PageHead, useToast } from '../../components/ui';
import { api, errorText } from '../../lib/api';
import { date, dateTime, daysUntil, money, STATUS_LABEL } from '../../lib/format';
import { useApi } from '../../lib/useApi';

interface Dash {
  periodDays: number;
  tenants: { total: number; active: number; suspended: number; expired: number; pendingActivation: number; terminated: number; expiringSoon: number };
  revenue: { mrr: number; arr: number; paidInPeriod: number; paidLast12Months: number };
  unpaid: { count: number; amount: number };
  employees: number;
  registrations: { tenantId: string; companyName: string; createdAt: string; status: string }[];
  expiring: { tenantId: string; companyName: string; expiresAt: string; planCode: string }[];
  activity: { at: string; action: string; actor: string; tenantId: string | null }[];
  platform: { api: string; database: string; dbLatencyMs: number; uptimeSeconds: number; memoryMb: number; failedEmails: number; failedLoginsLast24h: number; version: string };
}

type WidgetId = 'tenant_status' | 'revenue' | 'expiring' | 'unpaid' | 'registrations' | 'employees' | 'activity' | 'platform';
interface Layout { periodDays: number; widgets: { id: WidgetId; size: 'S' | 'M' | 'L'; hidden?: boolean }[] }

const TITLES: Record<WidgetId, string> = {
  tenant_status: 'Stav pronájmů',
  revenue: 'Příjmy',
  expiring: 'Blížící se expirace (14 dní)',
  unpaid: 'Neuhrazené platby',
  registrations: 'Nové registrace',
  employees: 'Zaměstnanci napříč platformou',
  activity: 'Poslední aktivity',
  platform: 'Technický stav',
};

const ACTION_LABEL: Record<string, string> = {
  'tenant.created': 'Vytvořen pronájem',
  'tenant.activated': 'Aktivace prostředí',
  'tenant.suspended': 'Pozastavení',
  'tenant.restored': 'Obnovení',
  'tenant.expired': 'Expirace',
  'tenant.terminated': 'Ukončení',
  'tenant.updated': 'Úprava údajů',
  'tenant.config_updated': 'Úprava konfigurace',
  'tenant.exported': 'Export dat',
  'license.issued': 'Vystavena licence',
  'subscription.extended': 'Prodloužení',
  'subscription.shortened': 'Zkrácení',
  'subscription.price_changed': 'Změna ceny',
  'subscription.plan_changed': 'Změna tarifu',
  'admin.login': 'Přihlášení administrátora',
  'payment.paid': 'Přijatá platba',
  'payment.unpaid': 'Neuhrazená platba',
  'payment.reminder_sent': 'Upomínka platby',
  'plan.created': 'Vytvořen tarif',
  'plan.updated': 'Upraven tarif',
  'admin.2fa_enabled': 'Zapnuto 2FA',
  'admin.created': 'Vytvořen administrátor',
  'admin.created_cli': 'Vytvořen administrátor (CLI)',
  'admin.updated': 'Upraven administrátor',
  'admin.password_changed': 'Změna hesla administrátora',
  'admin.password_reset': 'Obnova hesla administrátora',
  'admin.password_reset_requested': 'Žádost o obnovu hesla',
  'install_package.generated': 'Vygenerován instalační balíček',
  'install_package.sent': 'Odeslány aktivační instrukce',
  'subscription.manual_note': 'Ruční záznam do historie',
  'email_template.created': 'Nová varianta šablony',
  'email_template.updated': 'Úprava e-mailové šablony',
  'email_template.activated': 'Aktivace varianty šablony',
  'email_template.test_sent': 'Testovací e-mail',
  'settings.reminders_updated': 'Nastavení upomínek',
  'scheduler.run_manual': 'Ruční kontrola expirací',
  'bulk.email': 'Hromadný e-mail',
  'bulk.extend': 'Hromadné prodloužení',
  'bulk.suspend': 'Hromadné pozastavení',
  'bulk.restore': 'Hromadné obnovení',
  'bulk.change_plan': 'Hromadná změna tarifu',
  'user.password_reset': 'Obnova hesla uživatele firmy',
};
export const actionLabel = (a: string) => ACTION_LABEL[a] ?? a;

function StatusBar({ t }: { t: Dash['tenants'] }) {
  const parts = [
    { k: 'active', n: t.active, c: 'var(--green)' },
    { k: 'pending_activation', n: t.pendingActivation, c: 'var(--warn)' },
    { k: 'suspended', n: t.suspended, c: 'var(--error)' },
    { k: 'expired', n: t.expired, c: 'var(--graphite)' },
    { k: 'terminated', n: t.terminated, c: 'var(--grey)' },
  ];
  const total = Math.max(1, t.total);
  return (
    <>
      <div className="stats" style={{ marginBottom: 16 }}>
        <div className="stat"><div className="stat-label">Celkem</div><div className="stat-value">{t.total}</div></div>
        <div className="stat"><div className="stat-label">Aktivní</div><div className="stat-value">{t.active}</div></div>
        <div className="stat"><div className="stat-label">Čeká na aktivaci</div><div className="stat-value">{t.pendingActivation}</div></div>
        <div className="stat"><div className="stat-label">Pozastavené</div><div className="stat-value">{t.suspended}</div></div>
        <div className="stat"><div className="stat-label">Expirované</div><div className="stat-value">{t.expired}</div></div>
        <div className="stat"><div className="stat-label">Brzy expirují</div><div className="stat-value copper">{t.expiringSoon}</div></div>
      </div>
      <div className="bar" role="img" aria-label="Rozložení stavů pronájmů">
        {parts.map((p) => p.n > 0 && <span key={p.k} style={{ width: `${(p.n / total) * 100}%`, background: p.c }} />)}
      </div>
      <div className="legend">
        {parts.map((p) => <span key={p.k}><i style={{ background: p.c }} />{STATUS_LABEL[p.k]} <span className="num">{p.n}</span></span>)}
      </div>
    </>
  );
}

function fmtUptime(s: number) {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
}

export function Dashboard() {
  const toast = useToast();
  const [layout, setLayout] = useState<Layout | null>(null);
  const [edit, setEdit] = useState(false);
  const period = layout?.periodDays ?? 30;
  const { data, error, loading } = useApi<Dash>(layout ? `/admin/dashboard?periodDays=${period}` : null);

  useEffect(() => {
    api.get<Layout>('/admin/auth/dashboard-layout').then(setLayout).catch(() => setLayout({ periodDays: 30, widgets: [] }));
  }, []);

  const save = async (next: Layout) => {
    setLayout(next);
    try {
      await api.put('/admin/auth/dashboard-layout', next);
    } catch (e) {
      toast(errorText(e), 'error');
    }
  };
  const move = (i: number, d: -1 | 1) => {
    if (!layout) return;
    const w = [...layout.widgets];
    const j = i + d;
    if (j < 0 || j >= w.length) return;
    [w[i], w[j]] = [w[j], w[i]];
    void save({ ...layout, widgets: w });
  };
  const patch = (i: number, p: Partial<Layout['widgets'][number]>) => {
    if (!layout) return;
    void save({ ...layout, widgets: layout.widgets.map((w, k) => (k === i ? { ...w, ...p } : w)) });
  };

  const render = (id: WidgetId, d: Dash): ReactNode => {
    switch (id) {
      case 'tenant_status':
        return <StatusBar t={d.tenants} />;
      case 'revenue':
        return (
          <div className="stats two">
            <div className="stat"><div className="stat-label">MRR</div><div className="stat-value">{money(d.revenue.mrr)}</div><div className="stat-note">měsíční opakované příjmy aktivních</div></div>
            <div className="stat"><div className="stat-label">ARR</div><div className="stat-value">{money(d.revenue.arr)}</div><div className="stat-note">roční běh (MRR × 12)</div></div>
            <div className="stat"><div className="stat-label">Přijato za {d.periodDays} dní</div><div className="stat-value">{money(d.revenue.paidInPeriod)}</div></div>
            <div className="stat"><div className="stat-label">Přijato za 12 měsíců</div><div className="stat-value">{money(d.revenue.paidLast12Months)}</div></div>
          </div>
        );
      case 'expiring':
        return d.expiring.length ? (
          <ul className="timeline">
            {d.expiring.map((e) => (
              <li key={e.tenantId} className="copper">
                <div className="when">{date(e.expiresAt)} · za {daysUntil(e.expiresAt)} dní</div>
                <Link to={`/admin/pronajmy/${e.tenantId}`}><strong>{e.companyName}</strong></Link> <span className="muted small">{e.planCode}</span>
              </li>
            ))}
          </ul>
        ) : <p className="muted">V příštích 14 dnech nic nevyprší.</p>;
      case 'unpaid':
        return (
          <>
            <div className="stat-value" style={{ color: d.unpaid.count ? 'var(--error)' : undefined }}>{money(d.unpaid.amount)}</div>
            <p className="muted small">{d.unpaid.count} neuhrazených plateb</p>
            {d.unpaid.count > 0 && <Link className="btn secondary small" to="/admin/pronajmy?unpaid=1">Zobrazit firmy</Link>}
          </>
        );
      case 'registrations':
        return (
          <>
            <div className="stat-value">{d.registrations.length}</div>
            <p className="muted small">za posledních {d.periodDays} dní</p>
            <ul className="timeline" style={{ marginTop: 12 }}>
              {d.registrations.slice(0, 6).map((r) => (
                <li key={r.tenantId}><div className="when">{date(r.createdAt)}</div><Link to={`/admin/pronajmy/${r.tenantId}`}>{r.companyName}</Link></li>
              ))}
            </ul>
          </>
        );
      case 'employees':
        return <><div className="stat-value">{d.employees}</div><p className="muted small">aktivních uživatelských účtů firem</p></>;
      case 'activity':
        return d.activity.length ? (
          <ul className="timeline">
            {d.activity.map((a, i) => (
              <li key={i}>
                <div className="when">{dateTime(a.at)} · {a.actor}</div>
                {actionLabel(a.action)} {a.tenantId && <Link className="mono" to={`/admin/pronajmy/${a.tenantId}`}>{a.tenantId}</Link>}
              </li>
            ))}
          </ul>
        ) : <p className="muted">Zatím žádná aktivita.</p>;
      case 'platform':
        return (
          <div className="kv small">
            <div>API</div><div><span className={`badge ${d.platform.api}`}>{d.platform.api === 'ok' ? 'V provozu' : 'Chyba'}</span></div>
            <div>Databáze</div><div><span className={`badge ${d.platform.database === 'ok' ? 'ok' : 'failed'}`}>{d.platform.database === 'ok' ? `OK · ${d.platform.dbLatencyMs} ms` : 'Nedostupná'}</span></div>
            <div>Běží</div><div className="num">{fmtUptime(d.platform.uptimeSeconds)}</div>
            <div>Paměť</div><div className="num">{d.platform.memoryMb} MB</div>
            <div>Selhané e-maily</div><div className="num">{d.platform.failedEmails}</div>
            <div>Neúsp. přihlášení 24 h</div><div className="num">{d.platform.failedLoginsLast24h}</div>
            <div>Verze</div><div className="mono">{d.platform.version}</div>
          </div>
        );
    }
  };

  return (
    <>
      <PageHead
        eyebrow="01 · Přehled platformy"
        title="Řídicí centrum"
        actions={
          <>
            <select aria-label="Období" value={period} onChange={(e) => layout && void save({ ...layout, periodDays: Number(e.target.value) })} style={{ width: 'auto' }}>
              <option value={7}>7 dní</option>
              <option value={30}>30 dní</option>
              <option value={90}>90 dní</option>
              <option value={365}>12 měsíců</option>
            </select>
            <button className="btn secondary" onClick={() => setEdit(!edit)}>{edit ? 'Hotovo' : 'Upravit přehled'}</button>
          </>
        }
      />
      {error && <Alert kind="error">{error}</Alert>}
      {(loading || !layout) && !data && <Loading />}
      {data && layout && (
        <div className="widgets">
          {layout.widgets.map((w, i) =>
            w.hidden && !edit ? null : (
              <div key={w.id} className={`widget ${w.size}`} style={w.hidden ? { opacity: 0.45 } : undefined}>
                <div className="widget-head">
                  <span className="n">{String(i + 1).padStart(2, '0')}</span>
                  <h3>{TITLES[w.id]}</h3>
                  {edit && (
                    <div className="widget-tools">
                      <button onClick={() => move(i, -1)} aria-label="Posunout výš">↑</button>
                      <button onClick={() => move(i, 1)} aria-label="Posunout níž">↓</button>
                      <button onClick={() => patch(i, { size: w.size === 'S' ? 'M' : w.size === 'M' ? 'L' : 'S' })} aria-label="Velikost">{w.size}</button>
                      <button onClick={() => patch(i, { hidden: !w.hidden })}>{w.hidden ? 'Zobrazit' : 'Skrýt'}</button>
                    </div>
                  )}
                </div>
                {render(w.id, data)}
              </div>
            ),
          )}
        </div>
      )}
    </>
  );
}
