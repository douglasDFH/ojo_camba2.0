import { create } from 'zustand';
import * as auth from '../lib/auth';
import { API_URL } from '../lib/api';
import { cerrarSesionEnServidor, EVENTO_SESION_CERRADA } from '../lib/sesion';

interface AuthState {
  user: { id: number; nombre: string; email: string; roles: string[] } | null;
  isLoggedIn: boolean;
  login: (data: {
    access_token: string;
    refresh_token: string;
    user: { id: number; nombre: string; email: string; roles: string[] };
  }) => void;
  logout: () => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  user: auth.getUser(),
  isLoggedIn: auth.isLoggedIn(),
  login: (data) => {
    auth.setToken(data.access_token);
    auth.setRefreshToken(data.refresh_token);
    auth.saveUser(data.user);
    set({ user: data.user, isLoggedIn: true });
  },
  logout: () => {
    // Antes solo se borraba el localStorage y el refresh token seguía valiendo
    // 30 días en el servidor.
    cerrarSesionEnServidor(API_URL);
    auth.clearAuth();
    set({ user: null, isLoggedIn: false });
  },
}));

// Si la sesión vence y no se pudo renovar, AuthGuard lleva al login.
window.addEventListener(EVENTO_SESION_CERRADA, () =>
  useAuthStore.setState({ user: null, isLoggedIn: false }),
);
