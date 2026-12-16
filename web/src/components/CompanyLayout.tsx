import { MaintenanceBanner } from './MaintenanceBanner';
import { useEffect, useState, type CSSProperties } from 'react';
import { NavLink, Navigate, Outlet, useLocation, useNavigate } from 'react-router';
import { api } from '../lib/api';
import { useCompany } from '../lib/company';
import { Alert, Loading } from './ui';
import { Notifications } from './Notifications';

export const SCREEN_ROUTE: Record<string, string> = {
  home: '/firma',
  projects: '/firma/stavby',
  planning: '/firma/planovani',
  employees: '/firma/zamestnanci',
  attendance: '/firma/dochazka',
  materials: '/firma/material',
  expenses: '/firma/vydaje',
  finance: '/firma/finance',
  statistics: '/firma/statistiky',
  offers: '/firma/nabidky',
  support: '/firma/podpora',
  subscription: '/firma/predplatne',
  settings: '/firma/nastaveni',
};

export function initials(first?: string, last?: string) {
  return `${first?.[0] ?? ''}${last?.[0] ?? ''}`.toUpperCase();
}

export function CompanyLayout() {
  const { me, error, loading } = useCompany();
  const [open, setOpen] = useState(false);
  const loc = useLocation();
  const nav = useNavigate();
  useEffect(() => setOpen(false), [loc.pathname]);
  if (loading) return <div className="content"><Loading /></div>;
  if (error?.status === 401) return <Navigate to="/firma/prihlaseni" replace />;
  if (error || !me) return <div className="content"><Alert kind="error">{error?.message ?? 'Chyba'}</Alert></div>;
  const b = me.tenant.branding;
  const style = { '--accent': b.accentColor } as CSSProperties;
  return (
    <div className={`shell company ${open ? 'nav-open' : ''}`} style={style}>
      <aside className="sidebar" aria-label="Hlavní navigace">
        <div className="brand">
          {b.logoUrl && <img className="company-logo" src={b.logoUrl} alt="" />}
          <div className="brand-mark" style={{ color: b.primaryColor }}>{b.displayName}</div>
          <div className="brand-sub">FIREMNÍ PROSTŘEDÍ</div>
        </div>
        <nav className="nav">
          {me.nav.map((n, i) => (
            <NavLink key={n.id} to={SCREEN_ROUTE[n.id] ?? '/firma'} end={n.id === 'home'}>
              <span className="idx">{String(i + 1).padStart(2, '0')}</span>
              <span>{n.label}</span>
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className="person">
            <span className="avatar">{me.user.photoUrl ? <img src={me.user.photoUrl} alt="" /> : initials(me.user.firstName, me.user.lastName)}</span>
            <div>
              <strong>{me.user.firstName} {me.user.lastName}</strong>
              <div>{me.user.roleName}</div>
            </div>
          </div>
          <button className="btn ghost small" style={{ paddingLeft: 0 }} onClick={async () => { await api.post('/auth/logout'); nav('/firma/prihlaseni'); }}>Odhlásit</button>
        </div>
      </aside>
      <div className="main">
        <div className="topbar">
          <button className="btn secondary small menu-toggle" onClick={() => setOpen(!open)} aria-label="Menu">Menu</button>
          <strong className="hide-sm">{me.tenant.companyName}</strong>
          <div className="spacer" />
          {me.permissions.includes('settings:view') ? <NavLink className="small muted hide-sm" to="/firma/predplatne">Předplatné do {me.subscription ? new Date(me.subscription.expiresAt).toLocaleDateString('cs-CZ') : '—'}</NavLink> : <span className="small muted hide-sm">Předplatné do {me.subscription ? new Date(me.subscription.expiresAt).toLocaleDateString('cs-CZ') : '—'}</span>}
          <Notifications initialUnread={me.unreadNotifications} />
        </div>
        <MaintenanceBanner />
        <main className="content">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

/** Ochrana stránky oprávněním (serverová kontrola probíhá vždy, toto je jen UX). */
export function RequirePerm({ perm, children }: { perm: string; children: React.ReactNode }) {
  const { can } = useCompany();
  if (!can(perm)) return <Alert kind="warn">K této části nemáte oprávnění.</Alert>;
  return <>{children}</>;
}
