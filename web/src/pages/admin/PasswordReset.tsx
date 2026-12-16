import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { AuthLayout } from '../../components/AuthLayout';
import { Alert, Field } from '../../components/ui';
import { api, errorText } from '../../lib/api';

/** Společná komponenta pro obnovu hesla (administrátor i firma). */
export function PasswordResetForm({ base, loginUrl }: { base: string; loginUrl: string }) {
  const token = new URLSearchParams(window.location.hash.slice(1)).get('token');
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      if (token) {
        if (pw !== pw2) throw new Error('Hesla se neshodují');
        await api.post(`${base}/password-reset/confirm`, { token, newPassword: pw });
        history.replaceState(null, '', window.location.pathname);
        setMsg({ kind: 'ok', text: 'Heslo bylo nastaveno. Nyní se můžete přihlásit.' });
      } else {
        await api.post(`${base}/password-reset/request`, { email });
        setMsg({ kind: 'ok', text: 'Pokud účet existuje, odeslali jsme na e-mail odkaz pro nastavení hesla.' });
      }
    } catch (e2) {
      setMsg({ kind: 'error', text: errorText(e2) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <h2 style={{ fontSize: 28, marginBottom: 24 }}>{token ? 'Nové heslo' : 'Obnovení hesla'}</h2>
      {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
      {msg?.kind !== 'ok' && (
        <form onSubmit={submit}>
          {token ? (
            <>
              <Field label="Nové heslo" hint="Alespoň 10 znaků, písmena i číslice"><input type="password" autoComplete="new-password" required value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
              <Field label="Heslo znovu"><input type="password" autoComplete="new-password" required value={pw2} onChange={(e) => setPw2(e.target.value)} /></Field>
            </>
          ) : (
            <Field label="E-mail"><input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
          )}
          <button className="btn" style={{ width: '100%' }} disabled={busy}>{token ? 'Nastavit heslo' : 'Odeslat odkaz'}</button>
        </form>
      )}
      <p className="small" style={{ marginTop: 24 }}><Link to={loginUrl}>Zpět na přihlášení</Link></p>
    </>
  );
}

export function AdminPasswordReset() {
  return (
    <AuthLayout eyebrow="CONTROL CENTER" headline={<>Bezpečný <span className="copper">přístup.</span></>}>
      <PasswordResetForm base="/admin/auth" loginUrl="/admin/prihlaseni" />
    </AuthLayout>
  );
}
