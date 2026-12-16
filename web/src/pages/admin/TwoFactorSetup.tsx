import { useEffect, useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { AuthLayout } from '../../components/AuthLayout';
import { Alert, Field } from '../../components/ui';
import { api, errorText } from '../../lib/api';
import { useAdmin } from '../../lib/adminAuth';

export function TwoFactorSetup() {
  const { admin, loading, refresh } = useAdmin();
  const nav = useNavigate();
  const [setup, setSetup] = useState<{ secret: string; qrDataUrl: string } | null>(null);
  const [code, setCode] = useState('');
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (admin && !admin.totpEnabled && !setup) {
      api.post<{ secret: string; qrDataUrl: string }>('/admin/auth/2fa/setup').then(setSetup).catch((e) => setErr(errorText(e)));
    }
  }, [admin, setup]);
  if (loading) return null;
  if (!admin) return <Navigate to="/admin/prihlaseni" replace />;
  if (admin.totpEnabled) return <Navigate to="/admin" replace />;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    try {
      await api.post('/admin/auth/2fa/enable', { code });
      await refresh();
      nav('/admin', { replace: true });
    } catch (e2) {
      setErr(errorText(e2));
    }
  };
  return (
    <AuthLayout eyebrow="CONTROL CENTER" headline={<>Dvoufaktorové <span className="copper">ověření.</span></>}>
      <div className="mono" style={{ color: 'var(--copper)', marginBottom: 8 }}>POVINNÉ NASTAVENÍ</div>
      <h2 style={{ fontSize: 26, marginBottom: 12 }}>Zabezpečte svůj účet</h2>
      <p className="muted">Naskenujte QR kód v aplikaci autentizátoru a zadejte vygenerovaný kód. Bez 2FA není přístup do SUPERADMINU povolen.</p>
      {err && <Alert kind="error">{err}</Alert>}
      {setup && (
        <>
          <img src={setup.qrDataUrl} alt="QR kód pro aplikaci autentizátoru" width={200} height={200} style={{ border: '1px solid var(--grey)', background: '#fff', margin: '8px 0 12px' }} />
          <Field label="Nebo zadejte klíč ručně"><div className="mono" style={{ wordBreak: 'break-all', fontSize: 13 }}>{setup.secret}</div></Field>
          <form onSubmit={submit}>
            <Field label="Ověřovací kód"><input type="text" inputMode="numeric" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></Field>
            <button className="btn" style={{ width: '100%' }}>Zapnout 2FA</button>
          </form>
        </>
      )}
    </AuthLayout>
  );
}
