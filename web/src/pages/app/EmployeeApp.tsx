import { MaintenanceBanner } from '../../components/MaintenanceBanner';
import { useEffect, useState, type CSSProperties } from 'react';
import { NavLink, Navigate, Route, Routes, useNavigate } from 'react-router';
import { api, errorText } from '../../lib/api';
import { CompanyProvider, useCompany } from '../../lib/company';
import { clearOffline, useOfflineQueue } from '../../lib/offline';
import { Alert, Loading, useToast } from '../../components/ui';
import { initials } from '../../components/CompanyLayout';
import { AppToday } from './AppToday';
import { AppProjects, AppProject } from './AppProjects';
import { AppWork } from './AppWork';
import { AppRecords } from './AppRecords';

/**
 * Zaměstnanecká aplikace (PWA) – mobilní rozhraní pro práci v terénu:
 * velká tlačítka, spodní navigace, práce bez signálu (offline fronta).
 */
export function EmployeeApp() {
  return (
    <CompanyProvider>
      <AppShell />
    </CompanyProvider>
  );
}

const TABS = [
  { to: '/app', label: 'Dnes', icon: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 7v5l3 2', end: true },
  { to: '/app/stavby', label: 'Stavby', icon: 'M3 21V9l9-6 9 6v12H3zm6 0v-6h6v6' },
  { to: '/app/prace', label: 'Zapsat', icon: 'M12 5v14M5 12h14' },
  { to: '/app/zapisy', label: 'Moje zápisy', icon: 'M5 4h14v16H5zM8 8h8M8 12h8M8 16h5' },
  { to: '/app/profil', label: 'Profil', icon: 'M12 12a4 4 0 100-8 4 4 0 000 8zm-7 9a7 7 0 0114 0' },
];

function AppShell() {
  const { me, error, loading } = useCompany();
  const q = useOfflineQueue();
  if (loading) return <div className="app-shell"><Loading /></div>;
  if (error?.status === 401) return <Navigate to="/firma/prihlaseni?app=1" replace />;
  if (error || !me) {
    return (
      <div className="app-shell">
        <main className="app-main">
          <Alert kind={q.online ? 'error' : 'warn'}>{q.online ? (error?.message ?? 'Chyba') : 'Jste bez signálu a aplikace ještě nemá uložená data. Připojte se alespoň jednou k internetu.'}</Alert>
        </main>
      </div>
    );
  }
  const b = me.tenant.branding;
  return (
    <div className="app-shell" style={{ '--accent': b.accentColor } as CSSProperties}>
      <header className="app-head">
        <div>
          <div className="app-company">{b.displayName}</div>
          <div className="app-user">{me.user.firstName} {me.user.lastName}</div>
        </div>
        <NetBadge online={q.online} pending={q.pending} failed={q.failed.length} />
      </header>
      {q.online && <MaintenanceBanner app />}
      {!q.online && <div className="app-offline">Bez signálu – zápisy se uloží v telefonu a odešlou se samy, jakmile bude spojení.</div>}
      <main className="app-main">
        <Routes>
          <Route index element={<AppToday />} />
          <Route path="stavby" element={<AppProjects />} />
          <Route path="stavby/:id" element={<AppProject />} />
          <Route path="prace" element={<AppWork />} />
          <Route path="zapisy" element={<AppRecords />} />
          <Route path="profil" element={<AppProfile />} />
          <Route path="*" element={<Navigate to="/app" replace />} />
        </Routes>
      </main>
      <nav className="app-tabs" aria-label="Navigace aplikace">
        {TABS.map((t) => (
          <NavLink key={t.to} to={t.to} end={t.end}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d={t.icon} /></svg>
            <span>{t.label}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  );
}

function NetBadge({ online, pending, failed }: { online: boolean; pending: number; failed: number }) {
  const nav = useNavigate();
  if (failed) return <button className="net-badge err" onClick={() => nav('/app/profil')}>Neodesláno: {failed}</button>;
  if (pending) return <button className="net-badge warn" onClick={() => nav('/app/profil')}>Čeká: {pending}</button>;
  return <span className={`net-badge ${online ? 'ok' : 'off'}`}>{online ? 'Online' : 'Offline'}</span>;
}

interface InstallEvent extends Event { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }

function AppProfile() {
  const { me, hasModule } = useCompany();
  const q = useOfflineQueue();
  const toast = useToast();
  const nav = useNavigate();
  const [install, setInstall] = useState<InstallEvent | null>(null);
  const [syncing, setSyncing] = useState(false);
  useEffect(() => {
    const h = (e: Event) => { e.preventDefault(); setInstall(e as InstallEvent); };
    window.addEventListener('beforeinstallprompt', h);
    return () => window.removeEventListener('beforeinstallprompt', h);
  }, []);
  if (!me) return null;
  const standalone = window.matchMedia?.('(display-mode: standalone)').matches;
  const logout = async () => {
    if (q.ops.length && !confirm(`V telefonu čeká ${q.ops.length} neodeslaných zápisů. Po odhlášení se neodešlou, dokud se znovu nepřihlásíte. Pokračovat?`)) return;
    try { await api.post('/auth/logout'); } catch { /* i bez signálu odhlásíme lokálně */ }
    await clearOffline();
    nav('/firma/prihlaseni?app=1');
  };
  return (
    <>
      <div className="app-card app-profile">
        <span className="avatar big">{me.user.photoUrl ? <img src={me.user.photoUrl} alt="" /> : initials(me.user.firstName, me.user.lastName)}</span>
        <div>
          <h2>{me.user.firstName} {me.user.lastName}</h2>
          <div className="muted">{me.user.roleName} · {me.tenant.companyName}</div>
          {me.user.email && <div className="small muted">{me.user.email}</div>}
        </div>
      </div>

      <h3 className="app-h">Odesílání zápisů</h3>
      <div className="app-card">
        <p className="small">{q.online ? 'Telefon je připojen.' : 'Telefon je bez signálu.'} {q.pending ? `Čeká na odeslání: ${q.pending}.` : 'Vše je odesláno.'}</p>
        {q.ops.map((o) => (
          <div key={o.id} className={`queue-item ${o.failed ? 'failed' : ''}`}>
            <div>
              <strong>{o.label}</strong>
              <div className="small muted">{new Date(o.createdAt).toLocaleString('cs-CZ')}{o.files?.length ? ` · ${o.files.length} foto` : ''}</div>
              {o.failed && <div className="small danger-text">Server zápis odmítl: {o.failed}</div>}
            </div>
            {o.failed && <button className="btn ghost small" onClick={() => void q.remove(o.id)}>Zahodit</button>}
          </div>
        ))}
        {q.pending > 0 && (
          <button className="btn secondary big block" disabled={syncing || !q.online} onClick={async () => {
            setSyncing(true);
            try {
              const r = await q.sync();
              toast(r.sent ? `Odesláno: ${r.sent}` : 'Nic se neodeslalo – zkuste to při lepším signálu', r.sent ? 'ok' : 'error');
            } catch (e) { toast(errorText(e), 'error'); } finally { setSyncing(false); }
          }}>Odeslat teď</button>
        )}
      </div>

      {!standalone && (
        <>
          <h3 className="app-h">Aplikace na ploše</h3>
          <div className="app-card">
            {install ? (
              <button className="btn big block" onClick={async () => { await install.prompt(); setInstall(null); }}>Přidat aplikaci na plochu</button>
            ) : (
              <p className="small">Na iPhonu: v Safari klepněte na Sdílet → „Přidat na plochu“. Na Androidu: v Chrome menu ⋮ → „Přidat na plochu“ / „Instalovat aplikaci“.</p>
            )}
          </div>
        </>
      )}

      <h3 className="app-h">Moduly firmy</h3>
      <div className="app-card small">
        {['attendance', 'materials', 'gps', 'planning'].map((m) => (
          <div key={m} className="kv-line"><span>{({ attendance: 'Docházka', materials: 'Materiál', gps: 'Poloha (GPS)', planning: 'Plánování' } as Record<string, string>)[m]}</span><strong>{hasModule(m) ? 'zapnuto' : 'vypnuto'}</strong></div>
        ))}
        {hasModule('gps') && <p className="muted" style={{ marginTop: 8 }}>Poloha se ukládá jen při příchodu a odchodu, a jen když ji v telefonu povolíte.</p>}
      </div>

      <div className="app-actions">
        <a className="btn secondary big block" href="/firma">Plná verze (počítač)</a>
        <button className="btn ghost big block" onClick={logout}>Odhlásit</button>
      </div>
    </>
  );
}
