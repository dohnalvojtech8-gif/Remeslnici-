import { useState } from 'react';
import { Alert, Badge, DataTable, Field, Loading, Modal, PageHead, useToast } from '../../components/ui';
import { initials } from '../../components/CompanyLayout';
import { api, errorText } from '../../lib/api';
import { useCompany } from '../../lib/company';
import { date, dateTime } from '../../lib/format';
import { useApi } from '../../lib/useApi';

export interface Employee {
  id: string; email: string | null; firstName: string; lastName: string; role: string; active: boolean; phone: string | null; position: string | null;
  startDate: string | null; photoUrl: string | null; hasAccount: boolean; lastLoginAt: string | null; invitation?: { channel: string; expiresAt: string } | null;
}

export function useRoles() {
  return useApi<{ items: { key: string; name: string }[] }>('/company/roles');
}

export function Employees() {
  const { can } = useCompany();
  const toast = useToast();
  const [filter, setFilter] = useState<'true' | 'false' | ''>('true');
  const [search, setSearch] = useState('');
  const { data, error, loading, reload } = useApi<{ items: Employee[] }>(`/company/employees?${new URLSearchParams({ ...(filter ? { active: filter } : {}), ...(search ? { search } : {}) })}`);
  const roles = useApi<{ items: { key: string; name: string }[] }>(can('roles:view') ? '/company/roles' : null);
  const roleName = (k: string) => roles.data?.items.find((r) => r.key === k)?.name ?? k;
  const [edit, setEdit] = useState<Partial<Employee> | null>(null);
  const [invite, setInvite] = useState<Employee | null>(null);

  return (
    <>
      <PageHead eyebrow="Tým" title="Zaměstnanci" actions={can('employees:create') && <button className="btn" onClick={() => setEdit({ role: 'employee', active: true })}>Přidat zaměstnance</button>} />
      <div className="form-row">
        <Field label="Hledat"><input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Jméno, e-mail, pozice" /></Field>
        <Field label="Stav"><select value={filter} onChange={(e) => setFilter(e.target.value as 'true')}><option value="true">Aktivní</option><option value="false">Neaktivní</option><option value="">Všichni</option></select></Field>
      </div>
      {error && <Alert kind="error">{error}</Alert>}
      {loading && !data ? <Loading /> : data && (
        <DataTable
          rows={data.items}
          rowKey={(r) => r.id}
          onRowClick={can('employees:update') ? (r) => setEdit(r) : undefined}
          empty="Zatím žádní zaměstnanci"
          columns={[
            { head: 'Jméno', cell: (r) => <div className="person"><span className="avatar">{r.photoUrl ? <img src={r.photoUrl} alt="" /> : initials(r.firstName, r.lastName)}</span><div><strong>{r.firstName} {r.lastName}</strong><div className="muted small">{r.position ?? ''}</div></div></div> },
            { head: 'Role', cell: (r) => roleName(r.role) },
            { head: 'Kontakt', cell: (r) => <><div className="small">{r.email ?? '—'}</div><div className="small muted">{r.phone ?? ''}</div></> },
            { head: 'Nástup', cell: (r) => date(r.startDate) },
            { head: 'Účet', cell: (r) => (r.hasAccount ? <Badge status="ok" label="Aktivní účet" /> : r.invitation ? <Badge status="warn" label={`Pozván do ${date(r.invitation.expiresAt)}`} /> : <Badge status="skipped" label="Bez účtu" />) },
            { head: 'Stav', cell: (r) => <Badge status={r.active ? 'ok' : 'skipped'} label={r.active ? 'Aktivní' : 'Neaktivní'} /> },
            {
              head: '', cell: (r) => can('employees:update') && r.active && !r.hasAccount && (
                <button className="btn secondary small" onClick={(e) => { e.stopPropagation(); setInvite(r); }}>Pozvat</button>
              ),
            },
          ]}
          mobile={(r) => ({ title: `${r.firstName} ${r.lastName}`, meta: [<><span>{roleName(r.role)}</span><span>{r.hasAccount ? 'účet aktivní' : 'bez účtu'}</span></>, <><span>{r.phone ?? ''}</span><span>{r.position ?? ''}</span></>] })}
        />
      )}
      {edit && <EmployeeModal emp={edit} roles={roles.data?.items ?? []} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); toast('Uloženo'); void reload(); }} />}
      {invite && <InviteModal emp={invite} onClose={() => { setInvite(null); void reload(); }} />}
    </>
  );
}

function EmployeeModal({ emp, roles, onClose, onSaved }: { emp: Partial<Employee>; roles: { key: string; name: string }[]; onClose: () => void; onSaved: () => void }) {
  const isNew = !emp.id;
  const [f, setF] = useState({ firstName: emp.firstName ?? '', lastName: emp.lastName ?? '', email: emp.email ?? '', phone: emp.phone ?? '', position: emp.position ?? '', startDate: emp.startDate?.slice(0, 10) ?? '', photoUrl: emp.photoUrl ?? '', role: emp.role ?? 'employee', active: emp.active ?? true });
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    try {
      const body = { ...f, startDate: f.startDate ? new Date(f.startDate).toISOString() : null };
      if (isNew) {
        const { active, ...rest } = body;
        void active;
        await api.post('/company/employees', rest);
      } else await api.patch(`/company/employees/${emp.id}`, emp.hasAccount && body.email === emp.email ? { ...body, email: undefined } : body);
      onSaved();
    } catch (e) {
      setErr(errorText(e));
    }
  };
  return (
    <Modal title={isNew ? 'Nový zaměstnanec' : `${emp.firstName} ${emp.lastName}`} onClose={onClose}>
      {err && <Alert kind="error">{err}</Alert>}
      <div className="form-row">
        <Field label="Jméno"><input type="text" value={f.firstName} onChange={(e) => setF({ ...f, firstName: e.target.value })} /></Field>
        <Field label="Příjmení"><input type="text" value={f.lastName} onChange={(e) => setF({ ...f, lastName: e.target.value })} /></Field>
      </div>
      <div className="form-row">
        <Field label="Telefon"><input type="text" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
        <Field label="E-mail" hint={emp.hasAccount ? 'E-mail účtu mění uživatel sám' : 'Potřebný pro pozvánku e-mailem'}><input type="email" disabled={emp.hasAccount} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
      </div>
      <div className="form-row">
        <Field label="Pracovní pozice"><input type="text" value={f.position} onChange={(e) => setF({ ...f, position: e.target.value })} /></Field>
        <Field label="Datum nástupu"><input type="date" value={f.startDate} onChange={(e) => setF({ ...f, startDate: e.target.value })} /></Field>
      </div>
      <div className="form-row">
        <Field label="Role">
          <select value={f.role} disabled={emp.role === 'owner'} onChange={(e) => setF({ ...f, role: e.target.value })}>
            {roles.filter((r) => r.key !== 'owner' || emp.role === 'owner').map((r) => <option key={r.key} value={r.key}>{r.name}</option>)}
          </select>
        </Field>
        <Field label="URL fotografie"><input type="url" value={f.photoUrl} onChange={(e) => setF({ ...f, photoUrl: e.target.value })} /></Field>
      </div>
      {!isNew && emp.role !== 'owner' && <label className="check"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Aktivní zaměstnanec</label>}
      {!isNew && <p className="small muted">Poslední přihlášení: {dateTime(emp.lastLoginAt)}</p>}
      <div className="form-actions"><button className="btn secondary" onClick={onClose}>Zrušit</button><button className="btn" onClick={() => void save()}>Uložit</button></div>
    </Modal>
  );
}

function InviteModal({ emp, onClose }: { emp: Employee; onClose: () => void }) {
  const [res, setRes] = useState<{ channel: string; code?: string; qr?: string; expiresAt: string; email?: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const send = async (channel: 'email' | 'code') => {
    try {
      setRes(await api.post(`/company/employees/${emp.id}/invite`, { channel }));
    } catch (e) {
      setErr(errorText(e));
    }
  };
  return (
    <Modal title={`Pozvat: ${emp.firstName} ${emp.lastName}`} onClose={onClose}>
      {err && <Alert kind="error">{err}</Alert>}
      {!res ? (
        <>
          <p>Zaměstnanec si pozvánkou vytvoří vlastní přihlášení. Předchozí nepoužité pozvánky se zneplatní.</p>
          <div className="grid cols-2">
            <button className="btn" disabled={!emp.email} onClick={() => void send('email')}>Poslat e-mailem{emp.email ? '' : ' (chybí e-mail)'}</button>
            <button className="btn secondary" onClick={() => void send('code')}>Vytvořit jednorázový kód</button>
          </div>
        </>
      ) : res.channel === 'email' ? (
        <Alert kind="ok">Pozvánka odeslána na {emp.email} ({res.email === 'logged' ? 'vývojový režim – zaznamenáno' : res.email}). Platí do {dateTime(res.expiresAt)}.</Alert>
      ) : (
        <>
          <p>Předejte zaměstnanci kód nebo ať naskenuje QR kód. Kód je osobní, jednorázový a platí do <strong>{dateTime(res.expiresAt)}</strong>.</p>
          <div className="keybox" style={{ textAlign: 'center', fontSize: 28 }}>{res.code}</div>
          <img src={res.qr} alt="QR kód pozvánky" width={220} height={220} style={{ display: 'block', margin: '16px auto' }} />
          <p className="small muted">Zaměstnanec otevře stránku /pozvanka a zadá kód. Kód se znovu nezobrazí.</p>
        </>
      )}
    </Modal>
  );
}
