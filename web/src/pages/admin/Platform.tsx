import { useEffect, useState, type FormEvent } from 'react';
import { Alert, Badge, DataTable, Field, Loading, Modal, PageHead, Section, useToast } from '../../components/ui';
import { api, errorText } from '../../lib/api';
import { useAdmin } from '../../lib/adminAuth';
import { dateTime } from '../../lib/format';
import { useApi } from '../../lib/useApi';

// ================================================================ funkční přepínače (3.7)

interface Flag {
  module: string; label: string; state: 'on' | 'off' | 'rollout'; rolloutPercent: number; plans: string[]; overrides: Record<string, boolean>;
  configured: number; effective: number; updatedAt: string | null; updatedBy: string | null;
}
interface FlagsRes { items: Flag[]; tenants: { id: string; name: string }[]; plans: { code: string; name: string }[] }
const STATE_LABEL = { on: 'Zapnuto', off: 'Vypnuto', rollout: 'Postupné nasazení' };
const STATE_CLASS = { on: 'ok', off: 'suspended', rollout: 'warn' };

export function Flags() {
  const { data, error, reload } = useApi<FlagsRes>('/admin/flags');
  const [edit, setEdit] = useState<Flag | null>(null);
  return (
    <>
      <PageHead eyebrow="Platforma" title="Funkční přepínače">
        <p className="muted small">Globální zapnutí a vypnutí modulů, omezení podle tarifu, výjimky pro konkrétní firmy a postupné nasazení. Vypnutý modul je pro firmu nedostupný v menu i přes přímé API.</p>
      </PageHead>
      {error && <Alert kind="error">{error}</Alert>}
      {!data ? <Loading /> : (
        <DataTable
          rows={data.items}
          rowKey={(f) => f.module}
          onRowClick={setEdit}
          columns={[
            { head: 'Modul', cell: (f) => <><strong>{f.label}</strong><div className="mono muted small">{f.module}</div></> },
            { head: 'Stav', cell: (f) => <Badge status={STATE_CLASS[f.state]} label={f.state === 'rollout' ? `${STATE_LABEL.rollout} ${f.rolloutPercent} %` : STATE_LABEL[f.state]} /> },
            { head: 'Tarify', cell: (f) => <span className="small">{f.plans.length ? f.plans.join(', ') : 'všechny'}</span> },
            { head: 'Výjimky', num: true, cell: (f) => Object.keys(f.overrides).length || '—' },
            { head: 'Firem s modulem', num: true, cell: (f) => <span title="Efektivně zapnuto / nakonfigurováno v pronájmech">{f.effective} / {f.configured}</span> },
            { head: 'Změna', cell: (f) => <span className="small muted">{f.updatedAt ? `${dateTime(f.updatedAt)} · ${f.updatedBy}` : 'výchozí'}</span> },
          ]}
          mobile={(f) => ({ title: f.label, meta: [<><Badge status={STATE_CLASS[f.state]} label={STATE_LABEL[f.state]} /><span className="num">{f.effective} / {f.configured} firem</span></>] })}
        />
      )}
      {edit && data && <FlagModal flag={edit} tenants={data.tenants} plans={data.plans} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void reload(); }} />}
    </>
  );
}

function FlagModal({ flag, tenants, plans, onClose, onSaved }: { flag: Flag; tenants: FlagsRes['tenants']; plans: FlagsRes['plans']; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ state: flag.state, rolloutPercent: flag.rolloutPercent, plans: flag.plans, overrides: flag.overrides });
  const [pick, setPick] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const names = new Map(tenants.map((t) => [t.id, t.name]));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api.put(`/admin/flags/${flag.module}`, { ...f, rolloutPercent: Number(f.rolloutPercent) });
      onSaved();
    } catch (e2) {
      setErr(errorText(e2));
    }
  };
  return (
    <Modal title={`Přepínač: ${flag.label}`} onClose={onClose}>
      {err && <Alert kind="error">{err}</Alert>}
      <form onSubmit={submit}>
        <Field label="Globální stav">
          <div className="seg" role="radiogroup">
            {(['on', 'rollout', 'off'] as const).map((s) => <button type="button" key={s} role="radio" aria-checked={f.state === s} className={f.state === s ? 'on' : ''} onClick={() => setF({ ...f, state: s })}>{STATE_LABEL[s]}</button>)}
          </div>
        </Field>
        {f.state === 'rollout' && (
          <Field label={`Podíl firem: ${f.rolloutPercent} %`} hint="Zařazení firmy je stabilní – zvýšením procenta se přidávají další firmy, stávající zůstávají.">
            <input type="range" min={0} max={100} step={5} value={f.rolloutPercent} onChange={(e) => setF({ ...f, rolloutPercent: Number(e.target.value) })} />
          </Field>
        )}
        <Field label="Jen pro tarify" hint="Bez výběru platí pro všechny tarify.">
          <div className="check-grid">
            {plans.map((p) => <label key={p.code} className="check"><input type="checkbox" checked={f.plans.includes(p.code)} onChange={(e) => setF({ ...f, plans: e.target.checked ? [...f.plans, p.code] : f.plans.filter((x) => x !== p.code) })} /> {p.name}</label>)}
          </div>
        </Field>
        <Field label="Výjimky pro firmy" hint="Výjimka má přednost před globálním stavem i tarifem.">
          <div className="override-list">
            {Object.entries(f.overrides).map(([id, on]) => (
              <div key={id} className="override">
                <span className="grow">{names.get(id) ?? id} <span className="mono muted small">{id}</span></span>
                <select value={on ? '1' : '0'} onChange={(e) => setF({ ...f, overrides: { ...f.overrides, [id]: e.target.value === '1' } })}><option value="1">Zapnuto</option><option value="0">Vypnuto</option></select>
                <button type="button" className="btn ghost small" onClick={() => { const o = { ...f.overrides }; delete o[id]; setF({ ...f, overrides: o }); }}>Odebrat</button>
              </div>
            ))}
            <div className="override">
              <select className="grow" value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Přidat výjimku pro firmu">
                <option value="">Přidat firmu…</option>
                {tenants.filter((t) => !(t.id in f.overrides)).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
              <button type="button" className="btn secondary small" disabled={!pick} onClick={() => { setF({ ...f, overrides: { ...f.overrides, [pick]: f.state !== 'on' } }); setPick(''); }}>Přidat</button>
            </div>
          </div>
        </Field>
        <div className="form-actions"><button className="btn">Uložit přepínač</button></div>
      </form>
    </Modal>
  );
}

// ================================================================ technický monitoring (3.11)

interface Snap {
  status: 'ok' | 'degraded' | 'down';
  checks: { id: string; label: string; ok: boolean; value: string }[];
  server: { uptimeS: number; startedAt: string; node: string; version: string; memoryMb: number; heapMb: number; load: number[]; cpus: number; totalMemMb: number; freeMemMb: number };
  db: { ok: boolean; pingMs: number; dataSizeMb?: number; storageSizeMb?: number; collections?: number; error?: string };
  requests: { count: number; err4: number; err5: number; errorRate: number; avgMs: number; p95Ms: number; series: { minute: string; count: number; errors: number; avgMs: number }[]; tenants5xx: { tenantId: string; name: string; n: number }[] };
  email: { failed24h: number; total24h: number };
  logins: { failed24h: number; failed1h: number };
  storage: { files: number; mb: number };
  sync: { offlineRecords24h: number };
  events: { type: string; message: string; tenantId: string | null; path: string | null; at: string }[];
  outages: { type: string; message: string; at: string }[];
  thresholds: { errorRatePct: number; avgMs: number; emailFailures24h: number; failedLogins1h: number; alertEmail: string | null };
}
const OVERALL = { ok: ['ok', 'Vše v pořádku'], degraded: ['warn', 'Zhoršený stav'], down: ['suspended', 'Výpadek'] } as const;
const EVENT_LABEL: Record<string, string> = { error: 'Chyba serveru', alert: 'Výstraha', outage: 'Výpadek', recovered: 'Obnoveno', deploy: 'Nasazení', backup: 'Záloha', restore: 'Obnova / ověření', maintenance: 'Údržba' };

function fmtUptime(s: number) {
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
}

/** Sloupcový graf požadavků za minutu; chyby 5xx jako druhá řada. */
function RequestChart({ series }: { series: Snap['requests']['series'] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...series.map((s) => s.count));
  const W = 720, H = 120, bw = W / series.length;
  const h = hover != null ? series[hover] : null;
  return (
    <div className="chart-box">
      <svg viewBox={`0 0 ${W} ${H + 18}`} role="img" aria-label="Počet požadavků a chyb za poslední hodinu po minutách" onMouseLeave={() => setHover(null)}>
        <line x1={0} x2={W} y1={H} y2={H} stroke="var(--line-color, #ccc)" />
        {series.map((s, i) => {
          const ch = (s.count / max) * (H - 6);
          const eh = (s.errors / max) * (H - 6);
          return (
            <g key={s.minute} onMouseEnter={() => setHover(i)}>
              <rect x={i * bw} y={0} width={bw} height={H} fill="transparent" />
              {s.count > 0 && <rect x={i * bw + 1} y={H - ch} width={Math.max(1, bw - 2)} height={ch} rx={1} fill="#2F6FA3" opacity={hover == null || hover === i ? 1 : 0.55} />}
              {s.errors > 0 && <rect x={i * bw + 1} y={H - eh} width={Math.max(1, bw - 2)} height={eh} rx={1} fill="#B3261E" />}
            </g>
          );
        })}
        <text x={0} y={H + 14} fontSize={10} fill="currentColor" opacity={0.6}>před 60 min</text>
        <text x={W} y={H + 14} fontSize={10} fill="currentColor" opacity={0.6} textAnchor="end">teď</text>
      </svg>
      {h && <div className="chart-tip" style={{ left: `${((hover! + 0.5) / series.length) * 100}%` }}><strong>{new Date(h.minute).toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit' })}</strong><br />{h.count} požadavků · {h.errors} chyb · ⌀ {h.avgMs} ms</div>}
      <div className="legend"><span><i style={{ background: '#2F6FA3' }} />Požadavky / min</span><span><i style={{ background: '#B3261E' }} />Chyby 5xx</span></div>
    </div>
  );
}

export function Monitoring() {
  const { data, error, reload } = useApi<Snap>('/admin/monitoring');
  const [th, setTh] = useState(false);
  useEffect(() => {
    const t = window.setInterval(() => void reload(), 30_000);
    return () => window.clearInterval(t);
  }, [reload]);
  if (error) return <Alert kind="error">{error}</Alert>;
  if (!data) return <Loading />;
  const [cls, label] = OVERALL[data.status];
  return (
    <>
      <PageHead eyebrow="Platforma" title="Technický monitoring" actions={<><button className="btn secondary small" onClick={() => void reload()}>Obnovit</button><button className="btn secondary small" onClick={() => setTh(true)}>Limity výstrah</button></>}>
        <div className="head-meta"><Badge status={cls} label={label} /><span className="small muted">Aktualizace každých 30 s · verze {data.server.version} · běží {fmtUptime(data.server.uptimeS)}</span></div>
      </PageHead>
      <div className="check-grid-lg">
        {data.checks.map((c) => (
          <div key={c.id} className={`health ${c.ok ? 'ok' : 'bad'}`}>
            <div className="stat-label">{c.label}</div>
            <div className="health-value">{c.value}</div>
            <Badge status={c.ok ? 'ok' : 'failed'} label={c.ok ? 'V limitu' : 'Překročeno'} />
          </div>
        ))}
      </div>
      <Section n="01" title="Provoz API (poslední hodina)">
        <div className="stats">
          <div className="stat"><div className="stat-label">Požadavků</div><div className="stat-value">{data.requests.count.toLocaleString('cs-CZ')}</div></div>
          <div className="stat"><div className="stat-label">Chybovost 5xx</div><div className="stat-value">{data.requests.errorRate} %</div><div className="stat-note">{data.requests.err5} chyb · {data.requests.err4} odmítnutých (4xx)</div></div>
          <div className="stat"><div className="stat-label">Průměrná odezva</div><div className="stat-value">{data.requests.avgMs} ms</div><div className="stat-note">95. percentil {data.requests.p95Ms} ms</div></div>
        </div>
        <RequestChart series={data.requests.series} />
        {data.requests.tenants5xx.length > 0 && <p className="small"><strong>Chyby podle firem:</strong> {data.requests.tenants5xx.map((t) => `${t.name} (${t.n})`).join(', ')}</p>}
      </Section>
      <div className="grid cols-2">
        <Section n="02" title="Server a databáze">
          <div className="kv">
            <div>Zatížení (1/5/15 min)</div><div className="num">{data.server.load.join(' / ')} · {data.server.cpus} CPU</div>
            <div>Paměť procesu</div><div className="num">{data.server.memoryMb} MB (heap {data.server.heapMb} MB)</div>
            <div>Volná paměť serveru</div><div className="num">{data.server.freeMemMb} / {data.server.totalMemMb} MB</div>
            <div>Node.js</div><div className="num">{data.server.node}</div>
            <div>Spuštěno</div><div className="num">{dateTime(data.server.startedAt)}</div>
            <div>Databáze</div><div>{data.db.ok ? <span className="num">ping {data.db.pingMs} ms · data {data.db.dataSizeMb} MB · {data.db.collections} kolekcí</span> : <span className="danger-text">{data.db.error}</span>}</div>
          </div>
        </Section>
        <Section n="03" title="E-maily, přihlášení, úložiště, synchronizace">
          <div className="kv">
            <div>Neodeslané e-maily (24 h)</div><div className="num">{data.email.failed24h} z {data.email.total24h}</div>
            <div>Neúspěšná přihlášení</div><div className="num">{data.logins.failed1h} za hodinu · {data.logins.failed24h} za 24 h</div>
            <div>Úložiště souborů</div><div className="num">{data.storage.files} souborů · {data.storage.mb} MB</div>
            <div>Offline synchronizace (24 h)</div><div className="num">{data.sync.offlineRecords24h} záznamů z aplikace</div>
          </div>
        </Section>
      </div>
      <div className="grid cols-2">
        <Section n="04" title="Historie výpadků">
          {data.outages.length ? (
            <ul className="plain-list">{data.outages.map((o, i) => <li key={i}><span><Badge status={o.type === 'outage' ? 'failed' : 'ok'} label={EVENT_LABEL[o.type]} /> {o.message}</span><span className="num small muted">{dateTime(o.at)}</span></li>)}</ul>
          ) : <p className="muted small">Žádný zaznamenaný výpadek.</p>}
        </Section>
        <Section n="05" title="Systémové události">
          {data.events.length ? (
            <ul className="plain-list event-list">{data.events.slice(0, 20).map((e, i) => <li key={i}><span><strong className="small">{EVENT_LABEL[e.type] ?? e.type}</strong> <span className="small">{e.message}</span>{e.path && <span className="mono muted small"> {e.path}</span>}</span><span className="num small muted nowrap">{dateTime(e.at)}</span></li>)}</ul>
          ) : <p className="muted small">Žádné události.</p>}
        </Section>
      </div>
      {th && <ThresholdsModal value={data.thresholds} onClose={() => setTh(false)} onSaved={() => { setTh(false); void reload(); }} />}
    </>
  );
}

function ThresholdsModal({ value, onClose, onSaved }: { value: Snap['thresholds']; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ ...value, alertEmail: value.alertEmail ?? '' });
  const [err, setErr] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api.put('/admin/monitoring/thresholds', { errorRatePct: Number(f.errorRatePct), avgMs: Number(f.avgMs), emailFailures24h: Number(f.emailFailures24h), failedLogins1h: Number(f.failedLogins1h), alertEmail: f.alertEmail });
      onSaved();
    } catch (e2) {
      setErr(errorText(e2));
    }
  };
  return (
    <Modal title="Limity výstrah" onClose={onClose}>
      {err && <Alert kind="error">{err}</Alert>}
      <p className="small muted">Při překročení limitu se zapíše výstraha a pošle e-mail (nejvýše jednou za hodinu pro každou kontrolu).</p>
      <form onSubmit={submit}>
        <div className="form-row">
          <Field label="Chybovost 5xx (%)"><input type="number" min={0} max={100} step={0.5} value={f.errorRatePct} onChange={(e) => setF({ ...f, errorRatePct: Number(e.target.value) })} /></Field>
          <Field label="Průměrná odezva (ms)"><input type="number" min={50} max={60000} value={f.avgMs} onChange={(e) => setF({ ...f, avgMs: Number(e.target.value) })} /></Field>
        </div>
        <div className="form-row">
          <Field label="Neodeslané e-maily za 24 h"><input type="number" min={0} value={f.emailFailures24h} onChange={(e) => setF({ ...f, emailFailures24h: Number(e.target.value) })} /></Field>
          <Field label="Neúspěšná přihlášení za hodinu"><input type="number" min={0} value={f.failedLogins1h} onChange={(e) => setF({ ...f, failedLogins1h: Number(e.target.value) })} /></Field>
        </div>
        <Field label="E-mail pro výstrahy" hint="Prázdné = všichni aktivní administrátoři."><input type="email" value={f.alertEmail} onChange={(e) => setF({ ...f, alertEmail: e.target.value })} /></Field>
        <div className="form-actions"><button className="btn">Uložit limity</button></div>
      </form>
    </Modal>
  );
}

// ================================================================ zálohy (QA 13)

interface Backup { id: string; createdAt: string; createdBy: string; sizeBytes: number; sha256: string; records: number; collections: number; verifiedAt: string | null; verifyResult: { ok: boolean; mismatches: string[] } | null }

export function Backups() {
  const { admin } = useAdmin();
  const toast = useToast();
  const { data, error, reload } = useApi<{ items: Backup[] }>('/admin/backups');
  const [busy, setBusy] = useState<string | null>(null);
  const [restore, setRestore] = useState<Backup | null>(null);
  const superadmin = admin?.role === 'superadmin';
  const run = async (key: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(key);
    try {
      await fn();
      toast(ok);
      await reload();
    } catch (e) {
      toast(errorText(e), 'error');
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <PageHead eyebrow="Platforma" title="Zálohy a obnova" actions={superadmin ? <button className="btn" disabled={!!busy} onClick={() => void run('new', () => api.post('/admin/backups'), 'Záloha vytvořena')}>{busy === 'new' ? 'Zálohuji…' : 'Vytvořit zálohu'}</button> : undefined}>
        <p className="muted small">Denní šifrovaná záloha celé databáze (AES-256-GCM, uchovává se posledních 14). Ověření zálohu skutečně obnoví do dočasné databáze a porovná počty záznamů. Obnovit lze data jedné firmy bez vlivu na ostatní.</p>
      </PageHead>
      {error && <Alert kind="error">{error}</Alert>}
      {!data ? <Loading /> : (
        <DataTable
          rows={data.items}
          rowKey={(b) => b.id}
          empty="Zatím neexistuje žádná záloha."
          columns={[
            { head: 'Vytvořeno', cell: (b) => <><span className="num">{dateTime(b.createdAt)}</span><div className="muted small">{b.createdBy === 'system' ? 'automaticky' : b.createdBy}</div></> },
            { head: 'Obsah', num: true, cell: (b) => <span className="small">{b.records.toLocaleString('cs-CZ')} záznamů · {b.collections} kolekcí</span> },
            { head: 'Velikost', num: true, cell: (b) => `${(b.sizeBytes / 1024).toFixed(0)} kB` },
            { head: 'Ověření obnovou', cell: (b) => b.verifyResult ? <><Badge status={b.verifyResult.ok ? 'ok' : 'failed'} label={b.verifyResult.ok ? 'Obnovitelná' : 'Selhalo'} /><div className="muted small">{dateTime(b.verifiedAt)}{b.verifyResult.mismatches.length ? ` · ${b.verifyResult.mismatches.join(', ')}` : ''}</div></> : <span className="muted small">neověřeno</span> },
            { head: '', cell: (b) => (
              <div className="row-actions">
                <button className="btn secondary small" disabled={!!busy} onClick={() => void run(b.id, () => api.post(`/admin/backups/${b.id}/verify`), 'Ověření dokončeno')}>{busy === b.id ? 'Ověřuji…' : 'Ověřit obnovou'}</button>
                {superadmin && <button className="btn ghost small" disabled={!!busy} onClick={() => setRestore(b)}>Obnovit firmu…</button>}
              </div>
            ) },
          ]}
          mobile={(b) => ({ title: dateTime(b.createdAt), meta: [<><span>{b.records} záznamů</span>{b.verifyResult && <Badge status={b.verifyResult.ok ? 'ok' : 'failed'} label={b.verifyResult.ok ? 'Obnovitelná' : 'Selhalo'} />}</>] })}
        />
      )}
      {restore && <RestoreModal backup={restore} onClose={() => setRestore(null)} onDone={() => { setRestore(null); void reload(); }} />}
    </>
  );
}

function RestoreModal({ backup, onClose, onDone }: { backup: Backup; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const { data } = useApi<{ items: { tenantId: string; companyName: string }[] }>('/admin/tenants');
  const [tenantId, setTenantId] = useState('');
  const [confirm, setConfirm] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api.post<{ restored: Record<string, number> }>(`/admin/backups/${backup.id}/restore-tenant`, { tenantId, confirm });
      toast(`Obnoveno ${Object.values(r.restored).reduce((s, n) => s + n, 0)} záznamů`);
      onDone();
    } catch (e2) {
      setErr(errorText(e2));
      setBusy(false);
    }
  };
  return (
    <Modal title={`Obnova firmy ze zálohy ${dateTime(backup.createdAt)}`} onClose={onClose}>
      <Alert kind="warn">Aktuální data vybrané firmy budou nahrazena stavem ze zálohy a její uživatelé budou odhlášeni. Ostatních firem se obnova nedotkne. Akce se zapíše do auditu.</Alert>
      {err && <Alert kind="error">{err}</Alert>}
      <form onSubmit={submit}>
        <Field label="Firma">
          <select required value={tenantId} onChange={(e) => setTenantId(e.target.value)}>
            <option value="">Vyberte firmu…</option>
            {data?.items.map((t) => <option key={t.tenantId} value={t.tenantId}>{t.companyName} ({t.tenantId})</option>)}
          </select>
        </Field>
        <Field label="Pro potvrzení opište ID firmy" hint={tenantId ? `Opište: ${tenantId}` : undefined}><input type="text" className="mono" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" /></Field>
        <div className="form-actions"><button className="btn danger" disabled={busy || !tenantId || confirm !== tenantId}>{busy ? 'Obnovuji…' : 'Obnovit data firmy'}</button></div>
      </form>
    </Modal>
  );
}
