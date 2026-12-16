import '@fontsource/inter-tight/400.css';
import '@fontsource/inter-tight/600.css';
import '@fontsource/inter-tight/700.css';
import '@fontsource/inter-tight/800.css';
import '@fontsource/nunito/400.css';
import '@fontsource/nunito/600.css';
import '@fontsource/nunito/700.css';
import '@fontsource/nunito/800.css';
import '@fontsource/nunito/900.css';
import '@fontsource/manrope/400.css';
import '@fontsource/manrope/600.css';
import '@fontsource/manrope/700.css';
import '@fontsource/archivo/700.css';
import '@fontsource/archivo/800.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { AdminLayout } from './components/AdminLayout';
import { ToastProvider } from './components/ui';
import { AdminAuthProvider } from './lib/adminAuth';
import { AdminLogin } from './pages/admin/Login';
import { AdminPasswordReset } from './pages/admin/PasswordReset';
import { TwoFactorSetup } from './pages/admin/TwoFactorSetup';
import { Dashboard } from './pages/admin/Dashboard';
import { TenantList } from './pages/admin/TenantList';
import { TenantWizard } from './pages/admin/TenantWizard';
import { TenantDetail } from './pages/admin/TenantDetail';
import { Subscriptions } from './pages/admin/Subscriptions';
import { Licenses } from './pages/admin/Licenses';
import { Bulk } from './pages/admin/Bulk';
import { Templates } from './pages/admin/Templates';
import { AuditPage } from './pages/admin/Audit';
import { Settings } from './pages/admin/Settings';
import { Activation } from './pages/public/Activation';
import { CompanyLogin, CompanyPasswordReset } from './pages/company/CompanyLogin';
import { Backups, Flags, Monitoring } from './pages/admin/Platform';
import { ApiKeys, Servicing } from './pages/admin/Servicing';
import { Subscription } from './pages/company/Subscription';
import { OffersAdmin } from './pages/admin/OffersAdmin';
import { SupportDesk, SupportTicket } from './pages/admin/SupportDesk';
import { Offers } from './pages/company/Offers';
import { Support, SupportDetail } from './pages/company/Support';
import { CompanyHome } from './pages/company/CompanyHome';
import { CompanyLayout, RequirePerm } from './components/CompanyLayout';
import { CompanyProvider } from './lib/company';
import { Employees } from './pages/company/Employees';
import { CompanySettings } from './pages/company/CompanySettings';
import { Projects } from './pages/company/Projects';
import { ProjectDetail } from './pages/company/ProjectDetail';
import { Planning } from './pages/company/Planning';
import { Attendance } from './pages/company/Attendance';
import { Materials } from './pages/company/Materials';
import { Expenses } from './pages/company/Expenses';
import { Finance } from './pages/company/Finance';
import { Statistics } from './pages/company/Statistics';
import { Invitation } from './pages/public/Invitation';
import { EmployeeApp } from './pages/app/EmployeeApp';
import { registerServiceWorker } from './lib/pwa';

registerServiceWorker();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ToastProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/aktivace" element={<Activation />} />
          <Route path="/firma/prihlaseni" element={<CompanyLogin />} />
          <Route path="/firma/obnova-hesla" element={<CompanyPasswordReset />} />
          <Route path="/pozvanka" element={<Invitation />} />
          <Route path="/firma/*" element={<CompanyRoutes />} />
          <Route path="/app/*" element={<EmployeeApp />} />
          <Route path="/admin/*" element={<AdminRoutes />} />
          <Route path="*" element={<Navigate to="/firma" replace />} />
        </Routes>
      </BrowserRouter>
    </ToastProvider>
  </StrictMode>,
);

function AdminRoutes() {
  return (
    <AdminAuthProvider>
      <Routes>
        <Route path="prihlaseni" element={<AdminLogin />} />
        <Route path="obnova-hesla" element={<AdminPasswordReset />} />
        <Route path="2fa" element={<TwoFactorSetup />} />
        <Route element={<AdminLayout />}>
          <Route index element={<Dashboard />} />
          <Route path="pronajmy" element={<TenantList />} />
          <Route path="pronajmy/novy" element={<TenantWizard />} />
          <Route path="pronajmy/:id" element={<TenantDetail />} />
          <Route path="predplatna" element={<Subscriptions />} />
          <Route path="licence" element={<Licenses />} />
          <Route path="hromadne" element={<Bulk />} />
          <Route path="sablony" element={<Templates />} />
          <Route path="podpora" element={<SupportDesk />} />
          <Route path="podpora/:id" element={<SupportTicket />} />
          <Route path="nabidky" element={<OffersAdmin />} />
          <Route path="prepinace" element={<Flags />} />
          <Route path="monitoring" element={<Monitoring />} />
          <Route path="zalohy" element={<Backups />} />
          <Route path="servis" element={<Servicing />} />
          <Route path="api-klice" element={<ApiKeys />} />
          <Route path="audit" element={<AuditPage />} />
          <Route path="nastaveni" element={<Settings />} />
        </Route>
      </Routes>
    </AdminAuthProvider>
  );
}

function CompanyRoutes() {
  return (
    <CompanyProvider>
      <Routes>
        <Route element={<CompanyLayout />}>
          <Route index element={<CompanyHome />} />
          <Route path="zamestnanci" element={<RequirePerm perm="employees:view"><Employees /></RequirePerm>} />
          <Route path="stavby" element={<RequirePerm perm="projects:view"><Projects /></RequirePerm>} />
          <Route path="stavby/:id" element={<RequirePerm perm="projects:view"><ProjectDetail /></RequirePerm>} />
          <Route path="planovani" element={<RequirePerm perm="planning:view"><Planning /></RequirePerm>} />
          <Route path="dochazka" element={<Attendance />} />
          <Route path="material" element={<Materials />} />
          <Route path="vydaje" element={<Expenses />} />
          <Route path="finance" element={<Finance />} />
          <Route path="statistiky" element={<RequirePerm perm="statistics:view"><Statistics /></RequirePerm>} />
          <Route path="nastaveni" element={<RequirePerm perm="settings:view"><CompanySettings /></RequirePerm>} />
          <Route path="podpora" element={<Support />} />
          <Route path="predplatne" element={<RequirePerm perm="settings:view"><Subscription /></RequirePerm>} />
          <Route path="podpora/:id" element={<SupportDetail />} />
          <Route path="nabidky" element={<Offers />} />
          <Route path="*" element={<CompanyHome />} />
        </Route>
      </Routes>
    </CompanyProvider>
  );
}
