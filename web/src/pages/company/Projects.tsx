import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Alert, Badge, DataTable, Field, Loading, Modal, PageHead, useToast } from '../../components/ui';
import { api, errorText } from '../../lib/api';
import { useCompany } from '../../lib/company';
import { date, money, toInputDate } from '../../lib/format';
import { DEADLINE_LABEL, deadlineText, PROJECT_STATUS, type Project } from '../../lib/projects';
import { useApi } from '../../lib/useApi';
import type { Employee } from './Employees';

export function DeadlineBadge({ p }: { p: Pick<Project, 'deadline' | 'daysLeft'> }) {
  return <Badge status={`dl-${p.deadline}`} label={deadlineText(p)} />;
}

export function Projects() {
  const { can } = useCompany();
  const nav = useNavigate();
  const toast = useToast();
  const [status, setStatus] = useState('open');
  const [deadline, setDeadline] = useState('');
  const [search, setSearch] = useState('');
  const [creating, setCreating] = useState(false);
  const qs = new URLSearchParams({ status, ...(deadline ? { deadline } : {}), ...(search ? { search } : {}) });
  const { data, error, loading, reload } = useApi<{ items: Project[] }>(`/company/projects?${qs}`);
  const counts = data?.items.reduce<Record<string, number>>((a, p) => ({ ...a, [p.deadline]: (a[p.deadline] ?? 0) + 1 }), {}) ?? {};

  return (
    <>
      <PageHead eyebrow="Zakázky" title="Stavby" actions={can('projects:create') && <button className="btn" onClick={() => setCreating(true)}>Nová stavba</button>} />
      <div className="stats" style={{ marginBottom: 'var(--space-5)' }}>
        {(['overdue', 'warning', 'neutral'] as const).map((k) => (
          <button key={k} className={`stat stat-btn dl-${k} ${deadline === k ? 'on' : ''}`} onClick={() => setDeadline(deadline === k ? '' : k)}>
            <div className="stat-label">{DEADLINE_LABEL[k]}</div>
            <div className="stat-value">{deadline && deadline !== k ? '·' : (counts[k] ?? 0)}</div>
          </button>
        ))}
      </div>
      <div className="form-row">
        <Field label="Hledat"><input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Název, zákazník, adresa" /></Field>
        <Field label="Stav">
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="open">Otevřené</option>
            <option value="planned">Plánované</option>
            <option value="active">Probíhající</option>
            <option value="completed">Dokončené</option>
            <option value="cancelled">Zrušené</option>
            <option value="all">Všechny</option>
          </select>
        </Field>
      </div>
      {error && <Alert kind="error">{error}</Alert>}
      {loading && !data ? <Loading /> : data && (
        <DataTable
          rows={data.items}
          rowKey={(r) => r.id}
          onRowClick={(r) => nav(`/firma/stavby/${r.id}`)}
          empty={search || deadline ? 'Žádná stavba neodpovídá filtru' : 'Zatím žádné stavby'}
          columns={[
            { head: 'Stavba', cell: (r) => <div className={`dl-stripe dl-${r.deadline}`}><strong>{r.name}</strong><div className="muted small">{r.code ? `${r.code} · ` : ''}{r.address}</div></div> },
            { head: 'Zákazník', cell: (r) => r.customer.name },
            { head: 'Stavbyvedoucí', cell: (r) => r.managerName ?? '—' },
            { head: 'Termín', cell: (r) => <><div>{date(r.dueDate)}</div><DeadlineBadge p={r} /></> },
            { head: 'Lidé', num: true, cell: (r) => r.people ?? 0 },
            { head: 'Úkoly', num: true, cell: (r) => r.openTasks ?? 0 },
            { head: 'Stav', cell: (r) => <Badge status={r.status === 'active' ? 'ok' : r.status === 'planned' ? 'warn' : 'skipped'} label={PROJECT_STATUS[r.status]} /> },
          ]}
          mobile={(r) => ({
            title: <span className={`dl-stripe dl-${r.deadline}`}>{r.name}</span>,
            meta: [<><span>{r.customer.name}</span><DeadlineBadge p={r} /></>, <><span className="muted">{r.address}</span><span>{PROJECT_STATUS[r.status]}</span></>],
          })}
        />
      )}
      {creating && <ProjectForm onClose={() => setCreating(false)} onSaved={(p) => { setCreating(false); toast('Stavba založena'); void reload(); nav(`/firma/stavby/${p.id}`); }} />}
    </>
  );
}

export function ProjectForm({ project, onClose, onSaved }: { project?: Project; onClose: () => void; onSaved: (p: Project) => void }) {
  const { can, hasModule, me } = useCompany();
  const emps = useApi<{ items: Employee[] }>(can('employees:view') ? '/company/employees?active=true' : null);
  const p = project;
  const [f, setF] = useState({
    name: p?.name ?? '',
    code: p?.code ?? '',
    customerName: p?.customer.name ?? '',
    customerContact: p?.customer.contact ?? '',
    customerPhone: p?.customer.phone ?? '',
    customerEmail: p?.customer.email ?? '',
    address: p?.address ?? '',
    lat: p?.gps?.lat?.toString() ?? '',
    lng: p?.gps?.lng?.toString() ?? '',
    startDate: toInputDate(p?.startDate),
    dueDate: toInputDate(p?.dueDate),
    budget: p?.budget?.toString() ?? '',
    description: p?.description ?? '',
    conditions: p?.conditions ?? '',
    requirements: p?.requirements ?? '',
    managerId: p?.managerId ?? '',
    status: (p?.status === 'active' ? 'active' : 'planned') as 'planned' | 'active',
  });
  const [materials, setMaterials] = useState(p?.requiredMaterials ?? []);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const managers = (emps.data?.items ?? []).filter((e) => ['owner', 'admin', 'site_manager', 'lead'].includes(e.role) || e.id === f.managerId);

  const locate = () => navigator.geolocation?.getCurrentPosition((pos) => setF((x) => ({ ...x, lat: pos.coords.latitude.toFixed(6), lng: pos.coords.longitude.toFixed(6) })), () => setErr('Polohu se nepodařilo zjistit'));

  const save = async () => {
    setBusy(true);
    try {
      const body = {
        name: f.name,
        code: f.code,
        customer: { name: f.customerName, contact: f.customerContact, phone: f.customerPhone, email: f.customerEmail },
        address: f.address,
        gps: f.lat && f.lng ? { lat: Number(f.lat), lng: Number(f.lng) } : null,
        startDate: f.startDate || null,
        dueDate: f.dueDate || null,
        budget: f.budget ? Number(f.budget) : null,
        description: f.description,
        conditions: f.conditions,
        requirements: f.requirements,
        requiredMaterials: materials.filter((m) => m.name.trim()),
        ...(emps.data ? { managerId: f.managerId || null } : {}),
        ...(p ? {} : { status: f.status }),
      };
      onSaved(p ? await api.patch<Project>(`/company/projects/${p.id}`, body) : await api.post<Project>('/company/projects', body));
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={p ? 'Upravit stavbu' : 'Nová stavba'} onClose={onClose}>
      <div className="form-row"><Field label="Název stavby"><input value={f.name} onChange={set('name')} autoFocus /></Field><Field label="Označení / číslo zakázky"><input value={f.code} onChange={set('code')} /></Field></div>
      <h3 className="form-sub">Zákazník</h3>
      <div className="form-row"><Field label="Jméno / firma"><input value={f.customerName} onChange={set('customerName')} /></Field><Field label="Kontaktní osoba"><input value={f.customerContact} onChange={set('customerContact')} /></Field></div>
      <div className="form-row"><Field label="Telefon"><input type="tel" value={f.customerPhone} onChange={set('customerPhone')} /></Field><Field label="E-mail"><input type="email" value={f.customerEmail} onChange={set('customerEmail')} /></Field></div>
      <h3 className="form-sub">Místo a termíny</h3>
      <Field label="Adresa stavby"><input value={f.address} onChange={set('address')} /></Field>
      {hasModule('gps') && (
        <div className="form-row">
          <Field label="GPS šířka"><input inputMode="decimal" value={f.lat} onChange={set('lat')} placeholder="50.7663" /></Field>
          <Field label="GPS délka"><input inputMode="decimal" value={f.lng} onChange={set('lng')} placeholder="15.0543" /></Field>
          <div className="field"><label>&nbsp;</label><button type="button" className="btn secondary" onClick={locate}>Moje poloha</button></div>
        </div>
      )}
      <div className="form-row">
        <Field label="Zahájení"><input type="date" value={f.startDate} onChange={set('startDate')} /></Field>
        <Field label="Termín dokončení" hint="Po termínu se stavba zvýrazní, uzavírá se ručně"><input type="date" value={f.dueDate} onChange={set('dueDate')} /></Field>
        <Field label="Rozpočet (Kč)"><input type="number" min={0} value={f.budget} onChange={set('budget')} /></Field>
      </div>
      <div className="form-row">
        {emps.data && (
          <Field label="Stavbyvedoucí">
            <select value={f.managerId} onChange={set('managerId')}>
              <option value="">{me?.projectScope === 'assigned' ? 'Já' : '— nevybrán —'}</option>
              {managers.map((e) => <option key={e.id} value={e.id}>{e.firstName} {e.lastName}</option>)}
            </select>
          </Field>
        )}
        {!p && <Field label="Stav"><select value={f.status} onChange={set('status')}><option value="planned">Plánovaná</option><option value="active">Probíhá</option></select></Field>}
      </div>
      <h3 className="form-sub">Popis a podmínky</h3>
      <Field label="Popis práce"><textarea rows={3} value={f.description} onChange={set('description')} /></Field>
      <div className="form-row"><Field label="Podmínky (přístup, čas, klíče…)"><textarea rows={2} value={f.conditions} onChange={set('conditions')} /></Field><Field label="Požadavky zákazníka"><textarea rows={2} value={f.requirements} onChange={set('requirements')} /></Field></div>
      <h3 className="form-sub">Potřebný materiál</h3>
      {materials.map((m, i) => (
        <div className="form-row tight" key={i}>
          <Field label="Materiál"><input value={m.name} onChange={(e) => setMaterials(materials.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} /></Field>
          <Field label="Množství"><input type="number" min={0} value={m.qty} onChange={(e) => setMaterials(materials.map((x, j) => (j === i ? { ...x, qty: Number(e.target.value) } : x)))} /></Field>
          <Field label="Jednotka"><input value={m.unit} onChange={(e) => setMaterials(materials.map((x, j) => (j === i ? { ...x, unit: e.target.value } : x)))} /></Field>
          <div className="field"><label>&nbsp;</label><button type="button" className="btn ghost small" onClick={() => setMaterials(materials.filter((_, j) => j !== i))}>Odebrat</button></div>
        </div>
      ))}
      <button type="button" className="btn secondary small" onClick={() => setMaterials([...materials, { name: '', qty: 1, unit: 'ks' }])}>Přidat položku</button>
      {err && <Alert kind="error">{err}</Alert>}
      <div className="form-actions"><button className="btn" disabled={busy} onClick={save}>{p ? 'Uložit změny' : 'Založit stavbu'}</button><button className="btn ghost" onClick={onClose}>Zrušit</button></div>
    </Modal>
  );
}

export { money };
