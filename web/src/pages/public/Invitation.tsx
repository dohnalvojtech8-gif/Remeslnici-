import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { AuthLayout } from '../../components/AuthLayout';
import { Alert, Field } from '../../components/ui';
import { api, errorText } from '../../lib/api';

/** Přijetí pozvánky zaměstnance (odkaz z e-mailu nebo jednorázový kód). */
export function Invitation() {
  const nav = useNavigate();
  const hash = new URLSearchParams(window.location.hash.slice(1));
  const [ref] = useState<{ token?: string; code?: string }>(() => (hash.get('token') ? { token: hash.get('token')! } : hash.get('kod') ? { code: hash.get('kod')! } : {}));
  const [code, setCode] = useState(ref.code ?? '');
  const [info, setInfo] = useState<{ companyName: string; firstName: string; lastName: string; email: string | null } | null>(null);
  const [f, setF] = useState({ email: '', password: '', again: '' });
  const [err, setErr] = useState<string | null>(null);
  const body = () => (ref.token ? { token: ref.token } : { code });
  const verify = async (e?: FormEvent) => {
    e?.preventDefault();
    setErr(null);
    try {
      const r = await api.post<NonNullable<typeof info>>('/invitations/verify', body());
      setInfo(r);
      setF((x) => ({ ...x, email: r.email ?? '' }));
      history.replaceState(null, '', window.location.pathname);
    } catch (e2) {
      setErr(errorText(e2));
    }
  };
  const accept = async (e: FormEvent) => {
    e.preventDefault();
    if (f.password !== f.again) return setErr('Hesla se neshodují');
    try {
      await api.post('/invitations/accept', { ...body(), email: f.email, password: f.password });
      nav('/firma', { replace: true });
    } catch (e2) {
      setErr(errorText(e2));
    }
  };
  return (
    <AuthLayout eyebrow="POZVÁNKA" headline={<>Vítejte <span className="copper">v týmu.</span></>}>
      {err && <Alert kind="error">{err}</Alert>}
      {!info ? (
        <form onSubmit={verify}>
          <h2 style={{ fontSize: 28, marginBottom: 20 }}>Přijetí pozvánky</h2>
          {ref.token ? (
            <button className="btn" style={{ width: '100%' }} type="submit">Pokračovat</button>
          ) : (
            <>
              <Field label="Kód pozvánky" hint="8 znaků, např. ABCD-EFGH"><input type="text" className="mono" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} required /></Field>
              <button className="btn" style={{ width: '100%' }}>Ověřit kód</button>
            </>
          )}
        </form>
      ) : (
        <form onSubmit={accept}>
          <h2 style={{ fontSize: 26, marginBottom: 8 }}>{info.firstName} {info.lastName}</h2>
          <p className="muted">Firma <strong>{info.companyName}</strong> vás zve. Vytvořte si přihlášení.</p>
          <Field label="E-mail"><input type="email" autoComplete="username" required disabled={!!info.email} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          <Field label="Heslo" hint="Alespoň 10 znaků, písmena i číslice"><input type="password" autoComplete="new-password" required value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
          <Field label="Heslo znovu"><input type="password" autoComplete="new-password" required value={f.again} onChange={(e) => setF({ ...f, again: e.target.value })} /></Field>
          <button className="btn" style={{ width: '100%' }}>Vytvořit přihlášení</button>
        </form>
      )}
    </AuthLayout>
  );
}
