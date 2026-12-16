import { useState, type FormEvent } from 'react';
import { Alert, Badge, DataTable, Field, Loading, Modal, PageHead, Tabs, useToast } from '../../components/ui';
import { api, errorText } from '../../lib/api';
import { useAdmin } from '../../lib/adminAuth';
import { dateTime, MODULE_LABEL, money } from '../../lib/format';
import { useApi } from '../../lib/useApi';
import type { Plan } from './TenantWizard';

type Tab = 'plans' | 'admins' | 'reminders' | 'account';

export function Settings() {
  const { admin } = useAdmin();
  const [tab, setTab] = useState<Tab>('plans');
  const items: { id: Tab; label: string }[] = [{ id: 'plans', label: 'Tarify' }, { id: 'reminders', label: 'Automatické upomínky' }, { id: 'account', label: 'Můj účet' }];
  if (admin?.role === 'superadmin') items.splice(1, 0, { id: 'admins', label: 'Administrátoři' });
  return (
    <>
      <PageHead eyebrow="08 · Nastavení" title="Nastavení platformy" />
      <Tabs<Tab> value={tab} onChange={setTab} items={items} />
      {tab === 'plans' && <Plans />}
      {tab === 'admins' && <Admins />}
      {tab === 'reminders' && <Reminders />}
      {tab === 'account' && <Account />}
    </>
  );
}

function Plans() {
  const { data, reload } = useApi<{ items: (Plan & { tenantCount: number; description?: string })[]; modules: string[] }>('/admin/plans');
  const [edit, setEdit] = useState<(Partial<Plan> & { description?: string }) | null>(null);
  if (!data) return <Loading />;
  return (
    <>
      <div className="section-head"><h3>Tarify</h3><div className="aside"><button className="btn small" onClick={() => setEdit({ code: '', name: '', monthlyPrice: 0, yearlyPrice: 0, modules: [], limits: { employees: 5, projects: 20, storageMb: 2000 }, active: true })}>Nový tarif</button></div></div>
      <p className="muted small">Změna ceny tarifu neovlivní stávající pronájmy – každý má vlastní (individuální) ceník.</p>
      <DataTable
        rows={data.items}
        rowKey={(r) => r.code}
        onRowClick={(r) => setEdit(r)}
        empty="Zatím nejsou založeny žádné tarify. Bez tarifu nelze vytvořit pronájem."
        columns={[
          { head: 'Tarif', cell: (r) => <><strong>{r.name}</strong><div className="mono muted">{r.code}</div></> },
          { head: 'Měsíčně', num: true, cell: (r) => money(r.monthlyPrice) },
          { head: 'Ročně', num: true, cell: (r) => money(r.yearlyPrice) },
          { head: 'Moduly', cell: (r) => <span className="small">{r.modules.map((m) => MODULE_LABEL[m] ?? m).join(', ') || '—'}</span> },
          { head: 'Limity', cell: (r) => <span className="small num">{r.limits.employees} zam. · {r.limits.projects} proj.</span> },
          { head: 'Firem', num: true, cell: (r) => r.tenantCount },
          { head: 'Stav', cell: (r) => <Badge status={r.active ? 'ok' : 'skipped'} label={r.active ? 'Aktivní' : 'Neaktivní'} /> },
        ]}
        mobile={(r) => ({ title: r.name, meta: [<><span>{money(r.monthlyPrice)}/měs.</span><span>{r.tenantCount} firem</span></>] })}
      />
      {edit && <PlanModal plan={edit} modules={data.modules} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void reload(); }} />}
    </>
  );
}

function PlanModal({ plan, modules, onClose, onSaved }: { plan: Partial<Plan> & { description?: string }; modules: string[]; onClose: () => void; onSaved: () => void }) {
  const isNew = !plan._id;
  const [f, setF] = useState({ code: plan.code ?? '', name: plan.name ?? '', description: plan.description ?? '', monthlyPrice: plan.monthlyPrice ?? 0, yearlyPrice: plan.yearlyPrice ?? 0, modules: plan.modules ?? [], employees: plan.limits?.employees ?? 5, projects: plan.limits?.projects ?? 20, storageMb: plan.limits?.storageMb ?? 2000, active: plan.active ?? true });
  const [err, setErr] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body = { name: f.name, description: f.description || undefined, monthlyPrice: Number(f.monthlyPrice), yearlyPrice: Number(f.yearlyPrice), modules: f.modules, limits: { employees: Number(f.employees), projects: Number(f.projects), storageMb: Number(f.storageMb) }, active: f.active };
    try {
      if (isNew) await api.post('/admin/plans', { ...body, code: f.code });
      else await api.put(`/admin/plans/${plan._id}`, body);
      onSaved();
    } catch (e2) {
      setErr(errorText(e2));
    }
  };
  return (
    <Modal title={isNew ? 'Nový tarif' : `Tarif ${plan.name}`} onClose={onClose}>
      {err && <Alert kind="error">{err}</Alert>}
      <form onSubmit={submit}>
        <div className="form-row">
          <Field label="Kód" hint="malá písmena, číslice, -, _"><input type="text" disabled={!isNew} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} /></Field>
          <Field label="Název"><input type="text" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        </div>
        <Field label="Popis"><input type="text" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        <div className="form-row">
          <Field label="Měsíční cena (Kč)"><input type="number" min={0} value={f.monthlyPrice} onChange={(e) => setF({ ...f, monthlyPrice: Number(e.target.value) })} /></Field>
          <Field label="Roční cena (Kč)"><input type="number" min={0} value={f.yearlyPrice} onChange={(e) => setF({ ...f, yearlyPrice: Number(e.target.value) })} /></Field>
        </div>
        <div className="form-row">
          <Field label="Zaměstnanců"><input type="number" min={1} value={f.employees} onChange={(e) => setF({ ...f, employees: Number(e.target.value) })} /></Field>
          <Field label="Projektů"><input type="number" min={0} value={f.projects} onChange={(e) => setF({ ...f, projects: Number(e.target.value) })} /></Field>
          <Field label="Úložiště (MB)"><input type="number" min={0} value={f.storageMb} onChange={(e) => setF({ ...f, storageMb: Number(e.target.value) })} /></Field>
        </div>
        <h3 style={{ margin: '4px 0 12px' }}>Moduly</h3>
        <div className="form-row">
          {modules.map((m) => <label key={m} className="check"><input type="checkbox" checked={f.modules.includes(m)} onChange={(e) => setF({ ...f, modules: e.target.checked ? [...f.modules, m] : f.modules.filter((x) => x !== m) })} /> {MODULE_LABEL[m] ?? m}</label>)}
        </div>
        <label className="check"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Tarif je aktivní (lze přidělit novým pronájmům)</label>
        <div className="form-actions"><button type="button" className="btn secondary" onClick={onClose}>Zrušit</button><button className="btn">Uložit</button></div>
      </form>
    </Modal>
  );
}

function Admins() {
  const toast = useToast();
  const { admin: me } = useAdmin();
  const { data, reload } = useApi<{ items: { id: string; email: string; name: string; role: string; totpEnabled: boolean; active: boolean; lastLoginAt: string | null }[] }>('/admin/admins');
  const [f, setF] = useState({ email: '', name: '', role: 'admin' });
  const run = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      toast(msg);
      void reload();
    } catch (e) {
      toast(errorText(e), 'error');
    }
  };
  if (!data) return <Loading />;
  return (
    <>
      <DataTable
        rows={data.items}
        rowKey={(r) => r.id}
        columns={[
          { head: 'Administrátor', cell: (r) => <><strong>{r.name}</strong><div className="muted small">{r.email}</div></> },
          { head: 'Role', cell: (r) => (r.role === 'superadmin' ? 'Superadmin' : 'Admin') },
          { head: '2FA', cell: (r) => <Badge status={r.totpEnabled ? 'ok' : 'warn'} label={r.totpEnabled ? 'Zapnuto' : 'Nenastaveno'} /> },
          { head: 'Stav', cell: (r) => <Badge status={r.active ? 'ok' : 'skipped'} label={r.active ? 'Aktivní' : 'Deaktivován'} /> },
          { head: 'Poslední přihlášení', cell: (r) => dateTime(r.lastLoginAt) },
          {
            head: '', cell: (r) => r.id !== me?.id && (
              <div style={{ display: 'flex', gap: 4 }}>
                <button className="btn secondary small" onClick={() => void run(() => api.patch(`/admin/admins/${r.id}`, { active: !r.active }), r.active ? 'Deaktivováno' : 'Aktivováno')}>{r.active ? 'Deaktivovat' : 'Aktivovat'}</button>
                {r.totpEnabled && <button className="btn secondary small" onClick={() => void run(() => api.patch(`/admin/admins/${r.id}`, { reset2fa: true }), '2FA resetováno')}>Reset 2FA</button>}
              </div>
            ),
          },
        ]}
        mobile={(r) => ({ title: r.name, meta: [<><span>{r.email}</span><span>{r.role}</span></>] })}
      />
      <div className="section-head" style={{ marginTop: 32 }}><h3>Přidat administrátora</h3></div>
      <p className="muted small">Nový administrátor obdrží e-mail s jednorázovým odkazem pro nastavení hesla (platnost 72 h) a při prvním přihlášení si nastaví 2FA.</p>
      <div className="form-row">
        <Field label="Jméno"><input type="text" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="E-mail"><input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <Field label="Role"><select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}><option value="admin">Admin</option><option value="superadmin">Superadmin</option></select></Field>
      </div>
      <button className="btn" disabled={!f.email || !f.name} onClick={() => void run(async () => { await api.post('/admin/admins', f); setF({ email: '', name: '', role: 'admin' }); }, 'Pozvánka odeslána')}>Vytvořit a pozvat</button>
    </>
  );
}

function Reminders() {
  const toast = useToast();
  const { data, setData } = useApi<{ enabled: boolean; offsets: number[] }>('/admin/settings/reminders');
  const [text, setText] = useState<string | null>(null);
  if (!data) return <Loading />;
  const value = text ?? data.offsets.join(', ');
  return (
    <div className="panel" style={{ maxWidth: 640 }}>
      <p>Upomínky expirace se odesílají automaticky. Každá upomínka je odeslána nejvýše jednou (idempotentní klíč tenant + interval + datum expirace).</p>
      <label className="check"><input type="checkbox" checked={data.enabled} onChange={(e) => setData({ ...data, enabled: e.target.checked })} /> Automatické upomínky zapnuty</label>
      <Field label="Intervaly (dny vzhledem k expiraci)" hint="Kladné = před expirací, 0 = v den expirace, záporné = po expiraci. Výchozí: 14, 7, 3, 0, -1"><input type="text" value={value} onChange={(e) => setText(e.target.value)} /></Field>
      <div className="form-actions" style={{ justifyContent: 'space-between' }}>
        <button className="btn secondary" onClick={async () => {
          try {
            const r = await api.post<{ expired: number; reminders: number; skippedDuplicates: number }>('/admin/scheduler/run');
            toast(`Kontrola hotova: expirováno ${r.expired}, upomínek ${r.reminders}, duplicit přeskočeno ${r.skippedDuplicates}`);
          } catch (e) {
            toast(errorText(e), 'error');
          }
        }}>Spustit kontrolu nyní</button>
        <button className="btn" onClick={async () => {
          try {
            const offsets = value.split(',').map((x) => Number(x.trim())).filter((x) => !Number.isNaN(x));
            setData(await api.put('/admin/settings/reminders', { enabled: data.enabled, offsets }));
            setText(null);
            toast('Nastavení uloženo');
          } catch (e) {
            toast(errorText(e), 'error');
          }
        }}>Uložit</button>
      </div>
    </div>
  );
}

function Account() {
  const toast = useToast();
  const { admin } = useAdmin();
  const [f, setF] = useState({ currentPassword: '', newPassword: '', again: '' });
  return (
    <div className="panel" style={{ maxWidth: 520 }}>
      <div className="kv" style={{ marginBottom: 24 }}>
        <div>Jméno</div><div>{admin?.name}</div>
        <div>E-mail</div><div>{admin?.email}</div>
        <div>2FA</div><div><Badge status="ok" label="Zapnuto" /></div>
      </div>
      <h3 style={{ marginBottom: 12 }}>Změna hesla</h3>
      <form onSubmit={async (e) => {
        e.preventDefault();
        if (f.newPassword !== f.again) return toast('Hesla se neshodují', 'error');
        try {
          await api.post('/admin/auth/password', { currentPassword: f.currentPassword, newPassword: f.newPassword });
          setF({ currentPassword: '', newPassword: '', again: '' });
          toast('Heslo změněno, ostatní relace byly odhlášeny');
        } catch (e2) {
          toast(errorText(e2), 'error');
        }
      }}>
        <Field label="Současné heslo"><input type="password" autoComplete="current-password" value={f.currentPassword} onChange={(e) => setF({ ...f, currentPassword: e.target.value })} /></Field>
        <Field label="Nové heslo" hint="Alespoň 10 znaků, písmena i číslice"><input type="password" autoComplete="new-password" value={f.newPassword} onChange={(e) => setF({ ...f, newPassword: e.target.value })} /></Field>
        <Field label="Nové heslo znovu"><input type="password" autoComplete="new-password" value={f.again} onChange={(e) => setF({ ...f, again: e.target.value })} /></Field>
        <button className="btn">Změnit heslo</button>
      </form>
    </div>
  );
}
