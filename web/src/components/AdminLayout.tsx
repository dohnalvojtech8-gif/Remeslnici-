import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate } from 'react-router';
import { api } from '../lib/api';
import { useAdmin } from '../lib/adminAuth';
import { STATUS_LABEL } from '../lib/format';

/** Ikony (tahy 24×24) – vzhled „Bento“. */
const I: Record<string, string> = {
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  bld: 'M4 21V8l8-5 8 5v13M9 21v-6h6v6M3 21h18',
  rec: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6',
  key: 'M8 15a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM11.5 11H21M18 11v3M15 11v2',
  help: 'M4 5h16v11H8l-4 4zM9 10h.01M12 10h.01M15 10h.01',
  mail: 'M3 6h18v12H3zM3 7l9 6 9-6',
  flag: 'M5 21V4M5 4h11l-2 4 2 4H5',
  file: 'M6 3h9l4 4v14H6zM14 3v5h5',
  gift: 'M4 11h16v10H4zM3 7h18v4H3zM12 7v14M12 7S10 3 7.5 4 9 7 12 7zM12 7s2-4 4.5-3S15 7 12 7z',
  pulse: 'M3 12h4l3-7 4 14 3-7h4',
  tool: 'M14 6a4 4 0 0 0 5 5l-9 9a2 2 0 0 1-3-3l9-9zM14 6l4-3 3 3-3 4',
  db: 'M12 8c4.4 0 8-1.3 8-3s-3.6-3-8-3-8 1.3-8 3 3.6 3 8 3zM4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z',
  code: 'M8 8l-5 4 5 4M16 8l5 4-5 4M14 4l-4 16',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM12 2v3M12 19v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1L7 17M17 7l2.1-2.1',
  chev: 'M6 9l6 6 6-6',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-5-5',
  plus: 'M12 5v14M5 12h14',
  menu: 'M4 7h16M4 12h16M4 17h16',
  x: 'M6 6l12 12M18 6L6 18',
  users: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21c0-4 3-6 7-6s7 2 7 6M17 11a3 3 0 0 0 0-6M22 21c0-3-2-5-5-5.5',
  money: 'M3 6h18v12H3zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 9v.01M18 15v.01',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  alert: 'M12 3l10 18H2zM12 10v4M12 17h.01',
  check: 'M5 12l5 5 9-10',
  send: 'M3 11l18-8-8 18-2-8z',
  out: 'M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4M10 17l5-5-5-5M15 12H3',
};
export function Ic({ n, s = 20 }: { n: string; s?: number }) {
  return (
    <svg className="ic" viewBox="0 0 24 24" width={s} height={s} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={I[n] ?? I.grid} />
    </svg>
  );
}

const NAV_GROUPS: { title: string; items: { to: string; label: string; icon: string; end?: boolean }[] }[] = [
  {
    title: 'Obchod',
    items: [
      { to: '/admin', label: 'Přehled', icon: 'grid', end: true },
      { to: '/admin/pronajmy', label: 'Pronájmy', icon: 'bld' },
      { to: '/admin/predplatna', label: 'Předplatná', icon: 'rec' },
      { to: '/admin/licence', label: 'Licence', icon: 'key' },
    ],
  },
  {
    title: 'Komunikace a provoz',
    items: [
      { to: '/admin/podpora', label: 'Live podpora', icon: 'help' },
      { to: '/admin/hromadne', label: 'Hromadná komunikace', icon: 'mail' },
      { to: '/admin/prepinace', label: 'Funkční přepínače', icon: 'flag' },
      { to: '/admin/sablony', label: 'E-mailové šablony', icon: 'file' },
      { to: '/admin/nabidky', label: 'Nabídky partnerů', icon: 'gift' },
    ],
  },
  {
    title: 'Technika',
    items: [
      { to: '/admin/monitoring', label: 'Technický monitoring', icon: 'pulse' },
      { to: '/admin/servis', label: 'Servis a odstávky', icon: 'tool' },
      { to: '/admin/zalohy', label: 'Zálohy systému', icon: 'db' },
      { to: '/admin/audit', label: 'Audit', icon: 'shield' },
      { to: '/admin/api-klice', label: 'API klíče', icon: 'code' },
      { to: '/admin/nastaveni', label: 'Nastavení', icon: 'gear' },
    ],
  },
];
const ALL_ITEMS = NAV_GROUPS.flatMap((g) => g.items);

interface SearchRes {
  tenants: { tenantId: string; companyName: string; ico: string; status: string }[];
  licenses: { licenseId: string; tenantId: string; status: string }[];
}
interface CmdItem { label: string; icon: string; kind: string; to: string }

/** Paleta příkazů (Ctrl K): stránky, akce a vyhledání firem a licencí. */
function CommandPalette({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const [res, setRes] = useState<SearchRes | null>(null);
  const nav = useNavigate();
  const timer = useRef(0);
  useEffect(() => {
    window.clearTimeout(timer.current);
    if (q.trim().length < 2) return setRes(null);
    timer.current = window.setTimeout(() => {
      api.get<SearchRes>(`/admin/dashboard/search?q=${encodeURIComponent(q.trim())}`).then(setRes, () => setRes(null));
    }, 200);
  }, [q]);
  const items = useMemo<CmdItem[]>(() => {
    const t = q.trim().toLowerCase();
    const pages: CmdItem[] = [...ALL_ITEMS.map((i) => ({ label: i.label, icon: i.icon, kind: 'Stránka', to: i.to })), { label: 'Nový pronájem', icon: 'plus', kind: 'Akce', to: '/admin/pronajmy/novy' }].filter((x) => !t || x.label.toLowerCase().includes(t));
    const firms: CmdItem[] = (res?.tenants ?? []).map((x) => ({ label: x.companyName, icon: 'bld', kind: `Firma · IČO ${x.ico} · ${STATUS_LABEL[x.status] ?? x.status}`, to: `/admin/pronajmy/${x.tenantId}` }));
    const lic: CmdItem[] = (res?.licenses ?? []).map((x) => ({ label: x.licenseId, icon: 'key', kind: 'Licence', to: `/admin/pronajmy/${x.tenantId}` }));
    return [...firms, ...lic, ...pages].slice(0, 10);
  }, [q, res]);
  useEffect(() => setSel(0), [q, res]);
  const go = (it?: CmdItem) => {
    if (!it) return;
    onClose();
    nav(it.to);
  };
  return (
    <div className="cmd" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="cmdb" role="dialog" aria-label="Hledat">
        <input
          autoFocus
          placeholder="Kam chcete jít? Zkuste „licence“ nebo název firmy"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(items.length - 1, s + 1)); }
            if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
            if (e.key === 'Enter') go(items[sel]);
            if (e.key === 'Escape') onClose();
          }}
        />
        <div className="cmdl">
          {items.map((it, i) => (
            <button key={it.kind + it.to + it.label} type="button" className={i === sel ? 'on' : ''} onMouseEnter={() => setSel(i)} onClick={() => go(it)}>
              <Ic n={it.icon} s={18} />
              <span className="cl-label">{it.label}</span>
              <small>{it.kind}</small>
            </button>
          ))}
          {!items.length && <p className="muted" style={{ padding: 12 }}>Nic nenalezeno</p>}
        </div>
      </div>
    </div>
  );
}

function Clock() {
  const [t, setT] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setT(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);
  return <span className="clock num">{t.toLocaleTimeString('cs-CZ')}</span>;
}

const CLOSED_KEY = 'rem-admin-nav-closed';

export function AdminLayout() {
  const { admin, loading, logout } = useAdmin();
  const [open, setOpen] = useState(false);
  const [cmd, setCmd] = useState(false);
  const [closed, setClosed] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem(CLOSED_KEY) ?? '{}');
    } catch {
      return {};
    }
  });
  const loc = useLocation();
  useEffect(() => setOpen(false), [loc.pathname]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmd(true);
      }
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const toggle = (t: string) => {
    const next = { ...closed, [t]: !closed[t] };
    setClosed(next);
    localStorage.setItem(CLOSED_KEY, JSON.stringify(next));
  };
  if (loading) return null;
  if (!admin) return <Navigate to="/admin/prihlaseni" replace state={{ from: loc.pathname }} />;
  if (admin.mfaSetupRequired) return <Navigate to="/admin/2fa" replace />;
  const initials = admin.name.split(' ').map((x) => x[0]).slice(0, 2).join('').toUpperCase();
  return (
    <div className={`shell admin bento ${open ? 'nav-open' : ''}`}>
      {/* Klepnutí mimo boční panel ho na mobilu zavře. */}
      <div className="nav-backdrop" onClick={() => setOpen(false)} aria-hidden="true" />
      <aside className="sidebar" aria-label="Hlavní navigace">
        <div className="brand">
          <span className="logo">ŘC</span>
          <div>
            Řemeslníci
            <small>Control Center</small>
          </div>
        </div>
        <nav className="nav">
          {NAV_GROUPS.map((g) => (
            <div key={g.title} className={`nav-group ${closed[g.title] ? 'closed' : ''}`}>
              <button type="button" className="nav-title" aria-expanded={!closed[g.title]} onClick={() => toggle(g.title)}>
                {g.title}
                <Ic n="chev" s={16} />
              </button>
              <div className="nav-items">
                <div>
                  {g.items.map((n) => (
                    <NavLink key={n.to} to={n.to} end={n.end}>
                      <Ic n={n.icon} s={19} />
                      <span>{n.label}</span>
                    </NavLink>
                  ))}
                </div>
              </div>
            </div>
          ))}
        </nav>
        <div className="sidebar-foot">
          <span className="live" />
          <span>Systém běží</span>
          <button type="button" className="foot-out" onClick={() => void logout()} title="Odhlásit">
            <Ic n="out" s={18} />
            <span className="sr-only">Odhlásit</span>
          </button>
        </div>
      </aside>
      <div className="main">
        <div className="topbar">
          <button className="icb menu-toggle" onClick={() => setOpen(!open)} aria-label="Menu">
            <Ic n="menu" s={22} />
          </button>
          <button type="button" className="srch" onClick={() => setCmd(true)}>
            <Ic n="search" s={18} />
            <span className="srch-t">Hledat firmu, licenci nebo stránku</span>
            <kbd>Ctrl K</kbd>
          </button>
          <div className="spacer" />
          <Clock />
          <Link className="btn" to="/admin/pronajmy/novy">
            <Ic n="plus" s={18} />
            <span className="hide-sm">Nový pronájem</span>
          </Link>
          <span className="av" title={`${admin.name} · ${admin.role === 'superadmin' ? 'Superadmin' : 'Admin'}`}>{initials}</span>
        </div>
        <main className="content page-in" key={loc.pathname}>
          <Outlet />
        </main>
      </div>
      {cmd && <CommandPalette onClose={() => setCmd(false)} />}
    </div>
  );
}
