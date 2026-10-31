import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, loadToken, saveToken, setUnauthorizedHandler } from './api';

export type Cap = 'stock.view' | 'stock.receive' | 'stores.view' | 'rates.view' | 'cost.view' | string;

export interface Me {
  user: { id: number; full_name: string; username: string; role: string; is_sales_rep: boolean; is_warehouse: boolean };
  caps: Cap[];
}

interface Auth {
  me: Me | null;
  ready: boolean;
  signIn: (username: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  can: (cap: Cap) => boolean;
}

const AuthContext = createContext<Auth>(null!);
export const useAuth = () => useContext(AuthContext);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [ready, setReady] = useState(false);

  const clear = useCallback(async () => {
    await saveToken(null);
    setMe(null);
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => { clear(); });
    (async () => {
      if (await loadToken()) {
        try { setMe(await api<Me>('/auth/me')); } catch { await saveToken(null); }
      }
      setReady(true);
    })();
  }, [clear]);

  const signIn = async (username: string, password: string) => {
    const { token } = await api<{ token: string }>('/auth/login', { username, password, mobile: true });
    await saveToken(token);
    setMe(await api<Me>('/auth/me'));
  };

  const signOut = async () => {
    await api('/auth/logout', {}).catch(() => {});
    await clear();
  };

  const can = (cap: Cap) => !!me?.caps.includes(cap);

  return <AuthContext.Provider value={{ me, ready, signIn, signOut, can }}>{children}</AuthContext.Provider>;
}

export function roleText(u: Me['user']) {
  if (u.role === 'SUPER_ADMIN') return 'Super Admin';
  if (u.role === 'SALES_ADMIN') return 'Sales Admin';
  return [u.is_sales_rep && 'Sales Rep', u.is_warehouse && 'Warehouse'].filter(Boolean).join(' + ');
}
