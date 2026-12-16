import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, ApiError } from './api';
import { cacheGet, cacheSet } from './offline';

export interface CompanyMe {
  user: { id: string; email: string | null; firstName: string; lastName: string; role: string; roleName: string; photoUrl: string | null };
  tenant: { tenantId: string; companyName: string; branding: { displayName: string; logoUrl?: string; primaryColor: string; accentColor: string }; modules: string[]; status: string; activatedAt: string };
  subscription: { planCode: string; expiresAt: string; billingPeriod: string } | null;
  permissions: string[];
  projectScope: 'all' | 'assigned';
  nav: { id: string; label: string }[];
  config: { menu: { id: string; hidden?: boolean }[]; defaultScreen: string; dashboard: { id: string; size: 'S' | 'M' | 'L'; hidden?: boolean }[]; shortcuts: string[] };
  employeeAppUrl: string;
  unreadNotifications: number;
}

interface Ctx {
  me: CompanyMe | null;
  error: ApiError | null;
  loading: boolean;
  reload: () => Promise<void>;
  can: (perm: string) => boolean;
  hasModule: (m: string) => boolean;
}

const C = createContext<Ctx>({ me: null, error: null, loading: true, reload: async () => {}, can: () => false, hasModule: () => false });

export function CompanyProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<CompanyMe | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(true);
  const reload = useCallback(async () => {
    try {
      const m = await api.get<CompanyMe>('/company/me');
      setMe(m);
      setError(null);
      void cacheSet('me', m);
    } catch (e) {
      // Bez signálu (zaměstnanecká aplikace) použijeme poslední známý profil; oprávnění stejně ověřuje server.
      const cached = !(e instanceof ApiError) ? await cacheGet<CompanyMe>('me') : undefined;
      if (cached) {
        setMe(cached.value);
        setError(null);
        return;
      }
      setMe(null);
      setError(e instanceof ApiError ? e : new ApiError(0, 'ERROR', String(e)));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  const can = useCallback((p: string) => !!me?.permissions.includes(p), [me]);
  const hasModule = useCallback((m: string) => !!me?.tenant.modules.includes(m), [me]);
  return <C.Provider value={{ me, error, loading, reload, can, hasModule }}>{children}</C.Provider>;
}

export const useCompany = () => useContext(C);
