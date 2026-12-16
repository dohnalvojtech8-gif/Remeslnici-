import { useEffect, useState } from 'react';
import { Alert, Field, Loading, Modal, PageHead, Tabs, useToast } from '../../components/ui';
import { api, errorText } from '../../lib/api';
import { useCompany } from '../../lib/company';
import { date, MODULE_LABEL } from '../../lib/format';
import { useApi } from '../../lib/useApi';

type Tab = 'company' | 'menu' | 'dashboard' | 'roles' | 'automations';

export const WIDGET_LABEL: Record<string, string> = {
  projects: 'Stavby', people: 'Lidé v práci', tasks: 'Úkoly', deadlines: 'Termíny staveb', materials: 'Spotřeba materiálu',
  expenses: 'Výdaje', revenue: 'Tržby', approvals: 'Ke schválení', alerts: 'Upozornění',
};

interface Cfg {
  branding: { displayName: string; logoUrl?: string; primaryColor: string; accentColor: string };
  config: { menu: { id: string; hidden?: boolean }[]; defaultScreen: string; dashboard: { id: string; size: 'S' | 'M' | 'L'; hidden?: boolean }[]; shortcuts: string[] };
  menuItems: { id: string; label: string; available: boolean }[];
  widgets: string[];
}

export function CompanySettings() {
  const { can, me } = useCompany();
  const [tab, setTab] = useState<Tab>('company');
  const items: { id: Tab; label: string }[] = [{ id: 'company', label: 'Firma a vzhled' }, { id: 'menu', label: 'Menu a úvodní obrazovka' }, { id: 'dashboard', label: 'Přehled' }];
  if (can('roles:view')) items.push({ id: 'roles', label: 'Role a oprávnění' });
  items.push({ id: 'automations', label: 'Automatizace' });
  return (
    <>
      <PageHead eyebrow="Nastavení" title="Nastavení firmy" />
      <Tabs value={tab} onChange={setTab} items={items} />
      {tab === 'roles' ? <Roles /> : tab === 'automations' ? <Automations /> : <ConfigEditor tab={tab} />}
      {tab === 'company' && me && (
        <div className="panel" style={{ marginTop: 24 }}>
          <h3 style={{ marginBottom: 12 }}>Předplatné</h3>
          <div className="kv">
            <div>Tarif</div><div>{me.subscription?.planCode}</div>
            <div>Platnost do</div><div>{date(me.subscription?.expiresAt)}</div>
            <div>Povolené moduly</div><div>{me.tenant.modules.map((m) => MODULE_LABEL[m] ?? m).join(', ') || '—'}</div>
          </div>
          <p className="small muted">Moduly a limity spravuje provozovatel platformy. Přizpůsobení vzhledu je nemůže odemknout.</p>
        </div>
      )}
    </>
  );
}

function ConfigEditor({ tab }: { tab: Exclude<Tab, 'roles'> }) {
  const { can, reload } = useCompany();
  const toast = useToast();
  const { data } = useApi<Cfg>('/company/config');
  const [cfg, setCfg] = useState<Cfg | null>(null);
  useEffect(() => {
    if (data) {
      const known = new Set(data.config.menu.map((m) => m.id));
      setCfg({ ...data, config: { ...data.config, menu: [...data.config.menu, ...data.menuItems.filter((m) => !known.has(m.id)).map((m) => ({ id: m.id }))] } });
    }
  }, [data]);
  if (!cfg) return <Loading />;
  const editable = can('settings:update');
  const save = async () => {
    try {
      await api.put('/company/config', { branding: { ...cfg.branding, logoUrl: cfg.branding.logoUrl ?? '' }, menu: cfg.config.menu, defaultScreen: cfg.config.defaultScreen, dashboard: cfg.config.dashboard, shortcuts: cfg.config.shortcuts });
      toast('Nastavení uloženo');
      await reload();
    } catch (e) {
      toast(errorText(e), 'error');
    }
  };
  const move = <T,>(arr: T[], i: number, d: number) => {
    const a = [...arr];
    const j = i + d;
    if (j < 0 || j >= a.length) return a;
    [a[i], a[j]] = [a[j], a[i]];
    return a;
  };
  const label = (id: string) => cfg.menuItems.find((m) => m.id === id);
  return (
    <div className="panel">
      {!editable && <Alert kind="warn">Nastavení můžete jen prohlížet.</Alert>}
      {tab === 'company' && (
        <div className="form-row">
          <Field label="Název firmy v aplikaci"><input type="text" disabled={!editable} value={cfg.branding.displayName} onChange={(e) => setCfg({ ...cfg, branding: { ...cfg.branding, displayName: e.target.value } })} /></Field>
          <Field label="URL loga"><input type="url" disabled={!editable} value={cfg.branding.logoUrl ?? ''} onChange={(e) => setCfg({ ...cfg, branding: { ...cfg.branding, logoUrl: e.target.value } })} /></Field>
          <Field label="Hlavní barva"><input type="color" disabled={!editable} value={cfg.branding.primaryColor} onChange={(e) => setCfg({ ...cfg, branding: { ...cfg.branding, primaryColor: e.target.value.toUpperCase() } })} /></Field>
          <Field label="Akcent"><input type="color" disabled={!editable} value={cfg.branding.accentColor} onChange={(e) => setCfg({ ...cfg, branding: { ...cfg.branding, accentColor: e.target.value.toUpperCase() } })} /></Field>
        </div>
      )}
      {tab === 'menu' && (
        <>
          <Field label="Úvodní obrazovka po přihlášení">
            <select disabled={!editable} value={cfg.config.defaultScreen} onChange={(e) => setCfg({ ...cfg, config: { ...cfg.config, defaultScreen: e.target.value } })}>
              {cfg.menuItems.filter((m) => m.available).map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          </Field>
          <h3 style={{ margin: '8px 0' }}>Pořadí a viditelnost položek menu</h3>
          <p className="small muted">Položky bez oprávnění nebo povoleného modulu se uživatelům nezobrazí, ani když jsou zde zapnuté.</p>
          <ul className="order-list">
            {cfg.config.menu.map((m, i) => (
              <li key={m.id}>
                <span className="mono muted">{String(i + 1).padStart(2, '0')}</span>
                <span className="grow">{label(m.id)?.label ?? m.id} {!label(m.id)?.available && <span className="pill">nedostupné</span>}</span>
                {editable && <>
                  <button className="btn secondary small" onClick={() => setCfg({ ...cfg, config: { ...cfg.config, menu: move(cfg.config.menu, i, -1) } })} aria-label="Výš">↑</button>
                  <button className="btn secondary small" onClick={() => setCfg({ ...cfg, config: { ...cfg.config, menu: move(cfg.config.menu, i, 1) } })} aria-label="Níž">↓</button>
                  {m.id !== 'home' && <label className="check" style={{ margin: 0 }}><input type="checkbox" checked={!m.hidden} onChange={(e) => setCfg({ ...cfg, config: { ...cfg.config, menu: cfg.config.menu.map((x) => (x.id === m.id ? { ...x, hidden: !e.target.checked } : x)) } })} /> zobrazit</label>}
                </>}
              </li>
            ))}
          </ul>
        </>
      )}
      {tab === 'dashboard' && (
        <>
          <p className="small muted">Pořadí, velikost a viditelnost widgetů na úvodním přehledu firmy.</p>
          <ul className="order-list">
            {cfg.config.dashboard.map((w, i) => (
              <li key={w.id}>
                <span className="grow">{WIDGET_LABEL[w.id] ?? w.id}</span>
                {editable && <>
                  <button className="btn secondary small" onClick={() => setCfg({ ...cfg, config: { ...cfg.config, dashboard: move(cfg.config.dashboard, i, -1) } })}>↑</button>
                  <button className="btn secondary small" onClick={() => setCfg({ ...cfg, config: { ...cfg.config, dashboard: move(cfg.config.dashboard, i, 1) } })}>↓</button>
                  <select style={{ width: 90, minHeight: 32, padding: 4 }} value={w.size} onChange={(e) => setCfg({ ...cfg, config: { ...cfg.config, dashboard: cfg.config.dashboard.map((x) => (x.id === w.id ? { ...x, size: e.target.value as 'S' } : x)) } })}><option value="S">Malý</option><option value="M">Střední</option><option value="L">Široký</option></select>
                  <label className="check" style={{ margin: 0 }}><input type="checkbox" checked={!w.hidden} onChange={(e) => setCfg({ ...cfg, config: { ...cfg.config, dashboard: cfg.config.dashboard.map((x) => (x.id === w.id ? { ...x, hidden: !e.target.checked } : x)) } })} /> zobrazit</label>
                </>}
              </li>
            ))}
          </ul>
        </>
      )}
      {editable && <div className="form-actions"><button className="btn" onClick={() => void save()}>Uložit</button></div>}
    </div>
  );
}

interface RolesData {
  items: { key: string; name: string; permissions: string[]; projectScope: 'all' | 'assigned'; system: boolean; users: number; editable: boolean }[];
  resources: { key: string; label: string; module: string | null; enabled: boolean; actions: { key: string; label: string }[] }[];
}

function Roles() {
  const { can } = useCompany();
  const toast = useToast();
  const { data, reload } = useApi<RolesData>('/company/roles');
  const [sel, setSel] = useState('site_manager');
  const [draft, setDraft] = useState<RolesData['items'][number] | null>(null);
  const [newRole, setNewRole] = useState(false);
  useEffect(() => {
    const r = data?.items.find((x) => x.key === sel);
    if (r) setDraft({ ...r });
  }, [data, sel]);
  if (!data || !draft) return <Loading />;
  const editable = can('roles:update') && draft.editable;
  const allActions = [...new Set(data.resources.flatMap((r) => r.actions.map((a) => a.key)))];
  const actionLabel = (k: string) => data.resources.flatMap((r) => r.actions).find((a) => a.key === k)?.label ?? k;
  const toggle = (perm: string) => setDraft({ ...draft, permissions: draft.permissions.includes(perm) ? draft.permissions.filter((p) => p !== perm) : [...draft.permissions, perm] });
  const save = async () => {
    try {
      await api.put(`/company/roles/${draft.key}`, { name: draft.name, permissions: draft.permissions, projectScope: draft.projectScope });
      toast('Role uložena. Dotčení uživatelé se musí znovu přihlásit.');
      void reload();
    } catch (e) {
      toast(errorText(e), 'error');
    }
  };
  return (
    <>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
        {data.items.map((r) => (
          <button key={r.key} className={`btn small ${r.key === sel ? '' : 'secondary'}`} onClick={() => setSel(r.key)}>{r.name} <span className="mono" style={{ opacity: 0.6 }}>{r.users}</span></button>
        ))}
        {can('roles:update') && <button className="btn ghost small" onClick={() => setNewRole(true)}>+ Vlastní role</button>}
      </div>
      {!draft.editable && <Alert kind="info">Majitel má vždy všechna oprávnění v rámci povolených modulů.</Alert>}
      <div className="form-row">
        <Field label="Název role"><input type="text" disabled={!editable} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></Field>
        <Field label="Přístup ke stavbám">
          <select disabled={!editable} value={draft.projectScope} onChange={(e) => setDraft({ ...draft, projectScope: e.target.value as 'all' })}>
            <option value="all">Všechny stavby firmy</option>
            <option value="assigned">Jen přidělené stavby</option>
          </select>
        </Field>
      </div>
      <div className="table-wrap">
        <table className="matrix">
          <thead><tr><th>Oblast</th>{allActions.map((a) => <th key={a} className="small">{actionLabel(a)}</th>)}</tr></thead>
          <tbody>
            {data.resources.map((r) => (
              <tr key={r.key} className={r.enabled ? '' : 'disabled'}>
                <td>{r.label}{!r.enabled && <div className="small muted">modul není povolen</div>}</td>
                {allActions.map((a) => {
                  const has = r.actions.some((x) => x.key === a);
                  const perm = `${r.key}:${a}`;
                  return <td key={a}>{has && <input type="checkbox" aria-label={`${r.label} – ${actionLabel(a)}`} disabled={!editable} checked={draft.key === 'owner' || draft.permissions.includes(perm)} onChange={() => toggle(perm)} />}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editable && <div className="form-actions">
        {!draft.system && <button className="btn danger secondary" onClick={async () => { try { await api.del(`/company/roles/${draft.key}`); setSel('employee'); void reload(); } catch (e) { toast(errorText(e), 'error'); } }}>Smazat roli</button>}
        <button className="btn" onClick={() => void save()}>Uložit oprávnění</button>
      </div>}
      {newRole && <NewRoleModal onClose={() => setNewRole(false)} onDone={(k) => { setNewRole(false); void reload().then(() => setSel(k)); }} />}
    </>
  );
}

function NewRoleModal({ onClose, onDone }: { onClose: () => void; onDone: (key: string) => void }) {
  const [name, setName] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const key = name.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30);
  return (
    <Modal title="Nová role" onClose={onClose}>
      {err && <Alert kind="error">{err}</Alert>}
      <Field label="Název" hint={key ? `Klíč: ${key}` : undefined}><input type="text" value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <div className="form-actions"><button className="btn secondary" onClick={onClose}>Zrušit</button><button className="btn" disabled={key.length < 2} onClick={async () => {
        try {
          await api.post('/company/roles', { key, name, permissions: ['projects:view'], projectScope: 'assigned' });
          onDone(key);
        } catch (e) {
          setErr(errorText(e));
        }
      }}>Vytvořit</button></div>
    </Modal>
  );
}

// ---------------------------------------------------------------- automatizace (Etapa 6)

interface AutoSettings {
  deadlineWarning: { enabled: boolean; days: number };
  pendingApprovals: { enabled: boolean; days: number };
  lowStock: { enabled: boolean };
  overdueInvoices: { enabled: boolean };
  missingClockOut: { enabled: boolean; hours: number };
  weeklySummary: { enabled: boolean };
}
const RULE_LABEL: Record<keyof AutoSettings, { title: string; text: string; param?: { key: 'days' | 'hours'; label: string; min: number; max: number } }> = {
  deadlineWarning: { title: 'Blížící se termín stavby', text: 'Upozorní majitele a stavbyvedoucího, že se blíží termín dokončení nebo je stavba po termínu. Stavba se nikdy neuzavírá automaticky.', param: { key: 'days', label: 'Dní předem', min: 1, max: 60 } },
  pendingApprovals: { title: 'Dlouho neschválené záznamy', text: 'Připomene schvalovatelům docházku a výdaje, které čekají déle než nastavený počet dní.', param: { key: 'days', label: 'Po kolika dnech', min: 1, max: 30 } },
  lowStock: { title: 'Nízký stav skladu', text: 'Jednou týdně upozorní na materiál pod nastaveným minimem.' },
  overdueInvoices: { title: 'Faktury po splatnosti', text: 'Upozorní na vystavené faktury, které nejsou uhrazené do data splatnosti.' },
  missingClockOut: { title: 'Nezapsaný odchod', text: 'Připomene zaměstnanci směnu, která běží déle než nastavený počet hodin (zapomenutý odchod).', param: { key: 'hours', label: 'Po kolika hodinách', min: 4, max: 48 } },
  weeklySummary: { title: 'Týdenní souhrn', text: 'V pondělí pošle majiteli souhrn minulého týdne: odpracované hodiny, výdaje a vystavené faktury.' },
};
const RUN_LABEL: Record<string, string> = Object.fromEntries(Object.entries(RULE_LABEL).map(([k, v]) => [k, v.title]));

function Automations() {
  const { can } = useCompany();
  const toast = useToast();
  const { data, error, reload, setData } = useApi<{ settings: AutoSettings; recent: { rule: string; detail: string | null; at: string }[] }>('/company/automations');
  const [busy, setBusy] = useState(false);
  if (error) return <Alert kind="error">{error}</Alert>;
  if (!data) return <Loading />;
  const editable = can('settings:update');
  const set = <K extends keyof AutoSettings>(k: K, v: Partial<AutoSettings[K]>) => setData({ ...data, settings: { ...data.settings, [k]: { ...data.settings[k], ...v } } });
  const save = async () => {
    setBusy(true);
    try {
      await api.put('/company/automations', data.settings);
      toast('Automatizace uloženy');
      await reload();
    } catch (e) {
      toast(errorText(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <p className="muted small">Pravidla běží automaticky na serveru. Každé upozornění se odešle jen jednou (žádné opakované spamování) a nic se nemění bez vašeho potvrzení.</p>
      <div className="rule-list">
        {(Object.keys(RULE_LABEL) as (keyof AutoSettings)[]).map((k) => {
          const r = RULE_LABEL[k];
          const s = data.settings[k] as { enabled: boolean; days?: number; hours?: number };
          return (
            <div key={k} className={`rule ${s.enabled ? 'on' : ''}`}>
              <label className="check rule-toggle"><input type="checkbox" disabled={!editable} checked={s.enabled} onChange={(e) => set(k, { enabled: e.target.checked } as never)} /> <strong>{r.title}</strong></label>
              <p className="small muted">{r.text}</p>
              {r.param && (
                <label className="rule-param small">{r.param.label}
                  <input type="number" min={r.param.min} max={r.param.max} disabled={!editable || !s.enabled} value={s[r.param.key] ?? r.param.min} onChange={(e) => set(k, { [r.param!.key]: Number(e.target.value) } as never)} />
                </label>
              )}
            </div>
          );
        })}
      </div>
      {editable && <div className="form-actions"><button className="btn" disabled={busy} onClick={() => void save()}>Uložit automatizace</button></div>}
      <h3 className="sub-h">Poslední spuštění</h3>
      {data.recent.length ? (
        <ul className="plain-list">
          {data.recent.map((r, i) => <li key={i}><span><strong>{RUN_LABEL[r.rule] ?? r.rule}</strong>{r.detail ? <span className="muted small"> · {r.detail}</span> : null}</span><span className="num small muted">{new Date(r.at).toLocaleString('cs-CZ')}</span></li>)}
        </ul>
      ) : <p className="muted small">Zatím žádné spuštění.</p>}
    </>
  );
}
