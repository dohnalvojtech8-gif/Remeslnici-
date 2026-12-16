import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api } from './api';

export interface AdminMe {
  id: string;
  email: string;
  name: string;
  role: 'superadmin' | 'admin';
  totpEnabled: boolean;
  mfaSetupRequired: boolean;
}

interface Ctx {
  admin: AdminMe | null;
  loading: boolean;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
}

const AdminCtx = createContext<Ctx>({ admin: null, loading: true, refresh: async () => {}, logout: async () => {} });

export function AdminAuthProvider({ children }: { children: ReactNode }) {
  const [admin, setAdmin] = useState<AdminMe | null>(null);
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async () => {
    try {
      const r = await api.get<{ admin: AdminMe }>('/admin/auth/me');
      setAdmin(r.admin);
    } catch {
      setAdmin(null);
    } finally {
      setLoading(false);
    }
  }, []);
  const logout = useCallback(async () => {
    await api.post('/admin/auth/logout');
    setAdmin(null);
  }, []);
  useEffect(() => {
    void refresh();
    const onUnauth = () => setAdmin(null);
    window.addEventListener('admin-unauthorized', onUnauth);
    return () => window.removeEventListener('admin-unauthorized', onUnauth);
  }, [refresh]);
  return <AdminCtx.Provider value={{ admin, loading, refresh, logout }}>{children}</AdminCtx.Provider>;
}

export const useAdmin = () => useContext(AdminCtx);
