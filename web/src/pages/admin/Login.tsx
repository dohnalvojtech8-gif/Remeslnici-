import { useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { AuthLayout } from '../../components/AuthLayout';
import { Alert, Field } from '../../components/ui';
import { api, errorText } from '../../lib/api';
import { useAdmin } from '../../lib/adminAuth';

export function AdminLogin() {
  const { admin, refresh } = useAdmin();
  const nav = useNavigate();
  const loc = useLocation();
  const [step, setStep] = useState<'password' | 'mfa'>('password');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (admin && !admin.mfaSetupRequired) return <Navigate to="/admin" replace />;

  const done = async () => {
    await refresh();
    nav((loc.state as { from?: string })?.from ?? '/admin', { replace: true });
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      if (step === 'password') {
        const r = await api.post<{ mfaRequired: boolean }>('/admin/auth/login', { email, password });
        if (r.mfaRequired) setStep('mfa');
        else await done();
      } else {
        await api.post('/admin/auth/login/mfa', { code });
        await done();
      }
    } catch (e2) {
      setErr(errorText(e2));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout eyebrow="CONTROL CENTER" headline={<>Řízení pronájmů <span className="copper">pod kontrolou.</span></>}>
      <div className="eyebrow mono" style={{ color: 'var(--copper)', marginBottom: 8 }}>{step === 'password' ? '01 / PŘIHLÁŠENÍ' : '02 / DRUHÝ FAKTOR'}</div>
      <h2 style={{ fontSize: 28, marginBottom: 24 }}>{step === 'password' ? 'Přihlášení administrátora' : 'Ověřovací kód'}</h2>
      {err && <Alert kind="error">{err}</Alert>}
      <form onSubmit={submit}>
        {step === 'password' ? (
          <>
            <Field label="E-mail"><input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
            <Field label="Heslo"><input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
          </>
        ) : (
          <Field label="Kód z aplikace autentizátoru" hint="6místný kód (Google Authenticator, Microsoft Authenticator, 1Password…)">
            <input type="text" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
          </Field>
        )}
        <button className="btn" style={{ width: '100%' }} disabled={busy}>{busy ? 'Ověřuji…' : step === 'password' ? 'Pokračovat' : 'Přihlásit'}</button>
      </form>
      <p className="small" style={{ marginTop: 24 }}><Link to="/admin/obnova-hesla">Zapomenuté heslo</Link></p>
    </AuthLayout>
  );
}
