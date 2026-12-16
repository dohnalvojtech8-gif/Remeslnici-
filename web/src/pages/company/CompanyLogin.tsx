import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { AuthLayout } from '../../components/AuthLayout';
import { Alert, Field } from '../../components/ui';
import { api, errorText } from '../../lib/api';
import { PasswordResetForm } from '../admin/PasswordReset';
import { SCREEN_ROUTE } from '../../components/CompanyLayout';

export function CompanyLogin() {
  const nav = useNavigate();
  const [sp] = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await api.post('/auth/login', { email, password });
      const me = await api.get<{ config: { defaultScreen: string }; nav: { id: string }[]; user: { role: string } }>('/company/me');
      // Zaměstnanecká aplikace: z ikony na ploše, z odkazu aplikace, nebo zaměstnanec na telefonu.
      const standalone = window.matchMedia?.('(display-mode: standalone)').matches;
      const phone = window.matchMedia?.('(max-width: 700px)').matches;
      if (sp.get('app') === '1' || standalone || (phone && me.user.role === 'employee')) return nav('/app', { replace: true });
      const screen = me.nav.some((n) => n.id === me.config.defaultScreen) ? me.config.defaultScreen : 'home';
      nav(SCREEN_ROUTE[screen] ?? '/firma', { replace: true });
    } catch (e2) {
      setErr(errorText(e2));
    } finally {
      setBusy(false);
    }
  };
  return (
    <AuthLayout eyebrow="FIREMNÍ ROZHRANÍ" headline={<>Stavby, lidé a práce <span className="copper">na jednom místě.</span></>}>
      <h2 style={{ fontSize: 28, marginBottom: 24 }}>Přihlášení</h2>
      {err && <Alert kind="error">{err}</Alert>}
      <form onSubmit={submit}>
        <Field label="E-mail"><input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        <Field label="Heslo"><input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        <button className="btn" style={{ width: '100%' }} disabled={busy}>Přihlásit</button>
      </form>
      <p className="small" style={{ marginTop: 24 }}><Link to="/firma/obnova-hesla">Zapomenuté heslo</Link> · <Link to="/aktivace">Mám aktivační klíč</Link></p>
    </AuthLayout>
  );
}

export function CompanyPasswordReset() {
  return (
    <AuthLayout eyebrow="FIREMNÍ ROZHRANÍ" headline={<>Bezpečný <span className="copper">přístup.</span></>}>
      <PasswordResetForm base="/auth" loginUrl="/firma/prihlaseni" />
    </AuthLayout>
  );
}
