import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate } from 'react-router';
import { api } from '../lib/api';
import { useAdmin } from '../lib/adminAuth';
import { STATUS_LABEL } from '../lib/format';

const NAV_GROUPS: { title: string; tone: string; items: { to: string; label: string; end?: boolean }[] }[] = [
  {
    title: 'Obchod',
    tone: 'forest',
    items: [
      { to: '/admin', label: 'Přehled', end: true },
      { to: '/admin/pronajmy', label: 'Pronájmy' },
      { to: '/admin/predplatna', label: 'Předplatná' },
      { to: '/admin/licence', label: 'Licence' },
    ],
  },
  {
    title: 'Komunikace a provoz',
    tone: 'copper',
    items: [
      { to: '/admin/podpora', label: 'Live podpora' },
      { to: '/admin/hromadne', label: 'Hromadná komunikace' },
      { to: '/admin/prepinace', label: 'Funkční přepínače' },
      { to: '/admin/sablony', label: 'E-mailové šablony' },
      { to: '/admin/nabidky', label: 'Nabídky partnerů' },
    ],
  },
  {
    title: 'Technika',
    tone: 'slate',
    items: [
      { to: '/admin/monitoring', label: 'Technický monitoring' },
      { to: '/admin/servis', label: 'Servis a odstávky' },
      { to: '/admin/zalohy', label: 'Zálohy systému' },
      { to: '/admin/audit', label: 'Audit' },
      { to: '/admin/api-klice', label: 'API klíče' },
      { to: '/admin/nastaveni', label: 'Nastavení' },
    ],
  },
];

interface SearchRes {
  tenants: { tenantId: string; companyName: string; ico: string; status: string }[];
  licenses: { licenseId: string; tenantId: string; status: string }[];
}

function GlobalSearch() {
  const [q, setQ] = useState('');
  const [res, setRes] = useState<SearchRes | null>(null);
  const nav = useNavigate();
  const timer = useRef<number>(0);
  useEffect(() => {
    window.clearTimeout(timer.current);
    if (q.trim().length < 2) return setRes(null);
    timer.current = window.setTimeout(async () => {
      try {
        setRes(await api.get<SearchRes>(`/admin/dashboard/search?q=${encodeURIComponent(q.trim())}`));
      } catch {
        setRes(null);
      }
    }, 250);
  }, [q]);
  const go = (to: string) => {
    setQ('');
    setRes(null);
    nav(to);
  };
  return (
    <div className="search">
      <label className="sr-only" htmlFor="gsearch">Globální vyhledávání</label>
      <input id="gsearch" type="search" placeholder="Hledat firmu, IČO, e-mail, ID tenanta nebo licence…" value={q} onChange={(e) => setQ(e.target.value)} />
      {res && (
        <div className="search-results">
          {res.tenants.map((t) => (
            <a key={t.tenantId} href="#" onClick={(e) => { e.preventDefault(); go(`/admin/pronajmy/${t.tenantId}`); }}>
              <strong>{t.companyName}</strong> <span className="muted small">IČO {t.ico} · {t.tenantId} · {STATUS_LABEL[t.status]}</span>
            </a>
          ))}
          {res.licenses.map((l) => (
            <a key={l.licenseId} href="#" onClick={(e) => { e.preventDefault(); go(`/admin/pronajmy/${l.tenantId}`); }}>
              <span className="mono">{l.licenseId}</span> <span className="muted small">licence · {STATUS_LABEL[l.status]}</span>
            </a>
          ))}
          {!res.tenants.length && !res.licenses.length && <div style={{ padding: 12 }} className="muted small">Nic nenalezeno</div>}
        </div>
      )}
    </div>
  );
}

export function AdminLayout() {
  const { admin, loading, logout } = useAdmin();
  const [open, setOpen] = useState(false);
  const loc = useLocation();
  useEffect(() => setOpen(false), [loc.pathname]);
  if (loading) return null;
  if (!admin) return <Navigate to="/admin/prihlaseni" replace state={{ from: loc.pathname }} />;
  if (admin.mfaSetupRequired) return <Navigate to="/admin/2fa" replace />;
  return (
    <div className={`shell admin ${open ? 'nav-open' : ''}`}>
      <aside className="sidebar" aria-label="Hlavní navigace">
        <div className="brand">
          <div className="brand-mark">ŘEMESLNÍCI</div>
          <div className="brand-sub">CONTROL CENTER</div>
        </div>
        <nav className="nav">
          {NAV_GROUPS.map((g) => (
            <div key={g.title} className={`nav-group tone-${g.tone}`}>
              <div className="nav-title">{g.title}</div>
              {g.items.map((n) => (
                <NavLink key={n.to} to={n.to} end={n.end}>
                  <span>{n.label}</span>
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className="me">
            <span className="avatar">{admin.name.split(' ').map((x) => x[0]).slice(0, 2).join('').toUpperCase()}</span>
            <div style={{ minWidth: 0 }}>
              <strong>{admin.name}</strong>
              <div className="role">{admin.role === 'superadmin' ? 'Superadmin' : 'Admin'}</div>
            </div>
          </div>
        </div>
      </aside>
      <div className="main">
        <div className="topbar">
          <button className="btn secondary small menu-toggle" onClick={() => setOpen(!open)} aria-label="Menu">Menu</button>
          <GlobalSearch />
          <div className="spacer" />
          <Link className="btn small" to="/admin/pronajmy/novy">+ <span className="hide-sm">Nový pronájem</span></Link>
          <button className="btn ghost small hide-sm" onClick={() => void logout()}>Odhlásit</button>
        </div>
        <main className="content">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
