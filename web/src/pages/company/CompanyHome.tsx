import { PageHead } from '../../components/ui';
import { useCompany } from '../../lib/company';
import { date } from '../../lib/format';

export function CompanyHome() {
  const { me } = useCompany();
  if (!me) return null;
  return (
    <>
      <PageHead eyebrow={new Date().toLocaleDateString('cs-CZ', { weekday: 'long', day: 'numeric', month: 'long' })} title={`Dobrý den, ${me.user.firstName}.`} />
      <div className="grid cols-2">
        <div className="panel">
          <h3 style={{ marginBottom: 12 }}>Předplatné</h3>
          <div className="kv">
            <div>Tarif</div><div>{me.subscription?.planCode}</div>
            <div>Platnost do</div><div className="num">{date(me.subscription?.expiresAt)}</div>
          </div>
        </div>
        <div className="panel">
          <h3 style={{ marginBottom: 12 }}>Zaměstnanecká aplikace</h3>
          <img src="/api/v1/public/qr/employee-app.svg" alt="QR kód pro stažení zaměstnanecké aplikace" width={140} height={140} />
          <p className="small muted">{me.employeeAppUrl}</p>
        </div>
      </div>
    </>
  );
}
