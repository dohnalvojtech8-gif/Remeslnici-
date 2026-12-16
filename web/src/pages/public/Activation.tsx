import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { AuthLayout } from '../../components/AuthLayout';
import { Alert, Field } from '../../components/ui';
import { api, errorText } from '../../lib/api';

/** Aktivace firemního prostředí majitelem (jednorázový klíč + ověření e-mailu). */
export function Activation() {
  const nav = useNavigate();
  const initialKey = new URLSearchParams(window.location.hash.slice(1)).get('klic') ?? '';
  const [key, setKey] = useState(initialKey);
  const [step, setStep] = useState<'key' | 'account'>('key');
  const [info, setInfo] = useState<{ challengeId: string; companyName: string; contactName: string; emailMasked: string } | null>(null);
  const [f, setF] = useState({ code: '', email: '', firstName: '', lastName: '', password: '', again: '' });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const verify = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      const r = await api.post<NonNullable<typeof info>>('/activation/verify', { key });
      setInfo(r);
      const [first, ...rest] = r.contactName.split(' ');
      setF((x) => ({ ...x, firstName: first ?? '', lastName: rest.join(' ') }));
      setStep('account');
      // Klíč z adresy odstraníme, aby nezůstal v historii prohlížeče.
      history.replaceState(null, '', window.location.pathname);
    } catch (e2) {
      setErr(errorText(e2));
    } finally {
      setBusy(false);
    }
  };

  const complete = async (e: FormEvent) => {
    e.preventDefault();
    if (f.password !== f.again) return setErr('Hesla se neshodují');
    setErr(null);
    setBusy(true);
    try {
      await api.post('/activation/complete', { key, challengeId: info!.challengeId, code: f.code, email: f.email, firstName: f.firstName, lastName: f.lastName, password: f.password });
      nav('/firma', { replace: true });
    } catch (e2) {
      setErr(errorText(e2));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout eyebrow="AKTIVACE" headline={<>Vaše firma, <span className="copper">vaše prostředí.</span></>}>
      <div className="mono" style={{ color: 'var(--copper)', marginBottom: 8 }}>{step === 'key' ? 'KROK 1 / 2 · LICENCE' : 'KROK 2 / 2 · MAJITELSKÝ ÚČET'}</div>
      <h2 style={{ fontSize: 28, marginBottom: 20 }}>{step === 'key' ? 'Aktivace firemního prostředí' : info?.companyName}</h2>
      {err && <Alert kind="error">{err}</Alert>}
      {step === 'key' ? (
        <form onSubmit={verify}>
          <Field label="Aktivační klíč" hint="Najdete jej v e-mailu s aktivačními instrukcemi nebo v instalačním návodu.">
            <input type="text" className="mono" autoComplete="off" spellCheck={false} placeholder="RMSL-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX" value={key} onChange={(e) => setKey(e.target.value.toUpperCase())} required />
          </Field>
          <button className="btn" style={{ width: '100%' }} disabled={busy}>{busy ? 'Ověřuji…' : 'Ověřit licenci'}</button>
        </form>
      ) : (
        <form onSubmit={complete}>
          <Alert kind="ok">Licence je platná. Na adresu <strong>{info?.emailMasked}</strong> jsme odeslali 6místný ověřovací kód.</Alert>
          <Field label="Ověřovací kód z e-mailu"><input type="text" inputMode="numeric" maxLength={6} autoComplete="one-time-code" required value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.replace(/\D/g, '') })} /></Field>
          <Field label="E-mail firmy" hint="Stejný e-mail, na který přišel kód – bude vaším přihlašovacím jménem."><input type="email" autoComplete="username" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          <div className="form-row">
            <Field label="Jméno"><input type="text" required value={f.firstName} onChange={(e) => setF({ ...f, firstName: e.target.value })} /></Field>
            <Field label="Příjmení"><input type="text" required value={f.lastName} onChange={(e) => setF({ ...f, lastName: e.target.value })} /></Field>
          </div>
          <Field label="Heslo" hint="Alespoň 10 znaků, písmena i číslice"><input type="password" autoComplete="new-password" required value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
          <Field label="Heslo znovu"><input type="password" autoComplete="new-password" required value={f.again} onChange={(e) => setF({ ...f, again: e.target.value })} /></Field>
          <button className="btn" style={{ width: '100%' }} disabled={busy}>{busy ? 'Aktivuji…' : 'Vytvořit účet a aktivovat'}</button>
        </form>
      )}
    </AuthLayout>
  );
}
