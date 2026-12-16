import { useEffect, useRef, useState } from 'react';
import { Alert, Badge, Field, Loading, Modal, PageHead, useToast } from '../../components/ui';
import { api, errorText } from '../../lib/api';
import { dateTime } from '../../lib/format';
import { useApi } from '../../lib/useApi';

interface Tpl { _id: string; key: string; variant: string; name: string; subject: string; body: string; logoUrl?: string; primaryColor: string; active: boolean; version: number; updatedAt: string; updatedBy: string }
interface KeyMeta { key: string; name: string; variables: string[]; category: string }
interface Version { _id: string; version: number; subject: string; body: string; logoUrl?: string; primaryColor: string; savedAt: string; savedBy: string }

export function Templates() {
  const toast = useToast();
  const list = useApi<{ keys: KeyMeta[]; items: Tpl[] }>('/admin/email-templates');
  const [selId, setSelId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Pick<Tpl, 'name' | 'subject' | 'body' | 'logoUrl' | 'primaryColor'> | null>(null);
  const [versions, setVersions] = useState<Version[]>([]);
  const [preview, setPreview] = useState<{ subject: string; html: string; unknownVariables: string[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [testTo, setTestTo] = useState('');
  const [newVariant, setNewVariant] = useState(false);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const sel = list.data?.items.find((t) => t._id === selId) ?? null;
  const meta = list.data?.keys.find((k) => k.key === sel?.key);

  useEffect(() => {
    if (!selId && list.data?.items.length) setSelId(list.data.items[0]._id);
  }, [list.data, selId]);

  useEffect(() => {
    if (!selId) return;
    api.get<{ template: Tpl; versions: Version[] }>(`/admin/email-templates/${selId}`).then((r) => {
      setDraft({ name: r.template.name, subject: r.template.subject, body: r.template.body, logoUrl: r.template.logoUrl ?? '', primaryColor: r.template.primaryColor });
      setVersions(r.versions);
    });
  }, [selId]);

  // Živý náhled (se zpožděním).
  useEffect(() => {
    if (!draft || !sel) return;
    const t = setTimeout(() => {
      api.post<typeof preview>('/admin/email-templates/preview', { key: sel.key, subject: draft.subject, body: draft.body, logoUrl: draft.logoUrl, primaryColor: draft.primaryColor }).then(setPreview).catch(() => {});
    }, 350);
    return () => clearTimeout(t);
  }, [draft, sel]);

  const insertVar = (v: string) => {
    if (!draft) return;
    const el = bodyRef.current;
    const token = `{{${v}}}`;
    if (!el) return setDraft({ ...draft, body: draft.body + token });
    const { selectionStart: a, selectionEnd: b } = el;
    setDraft({ ...draft, body: draft.body.slice(0, a) + token + draft.body.slice(b) });
    requestAnimationFrame(() => { el.focus(); el.selectionStart = el.selectionEnd = a + token.length; });
  };

  const save = async () => {
    if (!sel || !draft) return;
    setErr(null);
    try {
      await api.put(`/admin/email-templates/${sel._id}`, draft);
      toast('Šablona uložena (nová verze)');
      await list.reload();
      const r = await api.get<{ versions: Version[] }>(`/admin/email-templates/${sel._id}`);
      setVersions(r.versions);
    } catch (e) {
      setErr(errorText(e));
    }
  };

  if (!list.data) return <Loading />;
  return (
    <>
      <PageHead eyebrow="06 · E-mailové šablony" title="Šablony e-mailů" actions={sel && <button className="btn secondary" onClick={() => setNewVariant(true)}>Nová varianta</button>} />
      <div className="split tpl">
        <nav aria-label="Seznam šablon">
          {list.data.keys.map((k) => (
            <div key={k.key} style={{ marginBottom: 12 }}>
              <div className="mono muted" style={{ fontSize: 10, marginBottom: 4 }}>{k.name.toUpperCase()}</div>
              {list.data!.items.filter((t) => t.key === k.key).map((t) => (
                <button key={t._id} onClick={() => setSelId(t._id)} className="btn secondary small" style={{ width: '100%', justifyContent: 'space-between', marginBottom: 4, background: t._id === selId ? 'var(--ink)' : undefined, color: t._id === selId ? 'var(--warm)' : undefined }}>
                  <span>{t.variant}</span>{t.active && <span className="mono" style={{ fontSize: 10 }}>AKTIVNÍ</span>}
                </button>
              ))}
            </div>
          ))}
        </nav>

        {sel && draft && (
          <div>
            {err && <Alert kind="error">{err}</Alert>}
            <div className="section-head">
              <h2>{meta?.name} · {sel.variant}</h2>
              <div className="aside">
                {sel.active ? <Badge status="ok" label="Aktivní varianta" /> : <button className="btn small" onClick={async () => { await api.post(`/admin/email-templates/${sel._id}/activate`); toast('Varianta aktivována'); void list.reload(); }}>Nastavit jako aktivní</button>}
                <span className="mono muted">v{sel.version}</span>
              </div>
            </div>
            <div className="grid cols-2">
              <div>
                <Field label="Předmět"><input type="text" value={draft.subject} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} /></Field>
                <Field label="Text" hint="**tučně** · [text](https://url) · [[Tlačítko|https://url]] · řádky „- “ = odrážky · prázdný řádek = odstavec">
                  <textarea ref={bodyRef} rows={16} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} />
                </Field>
                <div className="field">
                  <label>Proměnné (klikněte pro vložení)</label>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    {meta?.variables.map((v) => <button key={v} type="button" className="btn secondary small mono" onClick={() => insertVar(v)}>{`{{${v}}}`}</button>)}
                  </div>
                </div>
                <div className="form-row">
                  <Field label="URL loga"><input type="url" value={draft.logoUrl ?? ''} onChange={(e) => setDraft({ ...draft, logoUrl: e.target.value })} /></Field>
                  <Field label="Barva"><input type="color" value={draft.primaryColor} onChange={(e) => setDraft({ ...draft, primaryColor: e.target.value.toUpperCase() })} /></Field>
                </div>
                <div className="form-actions" style={{ justifyContent: 'space-between' }}>
                  <button className="btn ghost" onClick={async () => setDraft({ ...draft, ...(await api.post<{ subject: string; body: string; primaryColor: string }>(`/admin/email-templates/${sel._id}/restore-default`)) })}>Načíst výchozí text</button>
                  <button className="btn" onClick={() => void save()}>Uložit verzi</button>
                </div>
                <div className="section-head" style={{ marginTop: 24 }}><h3>Testovací e-mail</h3></div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input type="email" placeholder="adresa@firma.cz" value={testTo} onChange={(e) => setTestTo(e.target.value)} />
                  <button className="btn secondary" disabled={!testTo} onClick={async () => {
                    try {
                      const r = await api.post<{ status: string; error?: string }>(`/admin/email-templates/${sel._id}/test`, { to: testTo });
                      toast(r.status === 'failed' ? `Odeslání selhalo: ${r.error}` : r.status === 'logged' ? 'Zaznamenáno do logu (vývojový režim bez SMTP)' : 'Testovací e-mail odeslán', r.status === 'failed' ? 'error' : 'ok');
                    } catch (e) {
                      toast(errorText(e), 'error');
                    }
                  }}>Odeslat test</button>
                </div>
                <p className="small muted">Test se odesílá s uloženou verzí šablony a vzorovými hodnotami.</p>
              </div>
              <div>
                <div className="mono muted" style={{ marginBottom: 6 }}>NÁHLED · {preview?.subject}</div>
                {preview?.unknownVariables.length ? <Alert kind="warn">Neznámé proměnné: {preview.unknownVariables.join(', ')}</Alert> : null}
                <iframe title="Náhled e-mailu" className="email-preview" sandbox="" srcDoc={preview?.html ?? ''} />
                <div className="section-head" style={{ marginTop: 24 }}><h3>Historie úprav</h3></div>
                <ul className="timeline">
                  {versions.map((v) => (
                    <li key={v._id}>
                      <div className="when">v{v.version} · {dateTime(v.savedAt)} · {v.savedBy}</div>
                      <button className="btn ghost small" style={{ padding: 0, minHeight: 0 }} onClick={() => setDraft({ ...draft, subject: v.subject, body: v.body, logoUrl: v.logoUrl ?? '', primaryColor: v.primaryColor })}>Načíst do editoru</button>
                    </li>
                  ))}
                  {!versions.length && <li className="muted small">Výchozí systémová verze, zatím bez úprav.</li>}
                </ul>
              </div>
            </div>
          </div>
        )}
      </div>
      {newVariant && sel && (
        <NewVariantModal
          keyName={sel.key}
          base={draft!}
          onClose={() => setNewVariant(false)}
          onCreated={async (id) => { setNewVariant(false); await list.reload(); setSelId(id); }}
        />
      )}
    </>
  );
}

function NewVariantModal({ keyName, base, onClose, onCreated }: { keyName: string; base: { name: string; subject: string; body: string; primaryColor: string; logoUrl?: string }; onClose: () => void; onCreated: (id: string) => void }) {
  const [variant, setVariant] = useState('');
  const [err, setErr] = useState<string | null>(null);
  return (
    <Modal title="Nová varianta šablony" onClose={onClose}>
      {err && <Alert kind="error">{err}</Alert>}
      <p className="muted">Varianta vznikne jako kopie aktuálního textu. Pro automatické odesílání ji pak nastavte jako aktivní.</p>
      <Field label="Název varianty"><input type="text" value={variant} onChange={(e) => setVariant(e.target.value)} placeholder="např. stručná" /></Field>
      <div className="form-actions">
        <button className="btn secondary" onClick={onClose}>Zrušit</button>
        <button className="btn" disabled={!variant.trim()} onClick={async () => {
          try {
            const r = await api.post<{ _id: string }>('/admin/email-templates', { ...base, logoUrl: base.logoUrl || undefined, key: keyName, variant: variant.trim(), name: `${base.name} – ${variant.trim()}` });
            onCreated(r._id);
          } catch (e) {
            setErr(errorText(e));
          }
        }}>Vytvořit</button>
      </div>
    </Modal>
  );
}
