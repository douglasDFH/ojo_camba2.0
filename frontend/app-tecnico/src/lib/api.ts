import { getToken } from './auth';
import { renovarSesion } from './sesion';

export const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3000';

const RUTAS_SIN_RENOVAR = /^\/auth\/(login|register|refresh)\b/;

export function getImageUrl(url_imagen: string | null): string {
  if (!url_imagen) return '';
  if (url_imagen.startsWith('http')) return url_imagen;
  return API_URL + (url_imagen.startsWith('/') ? url_imagen : '/' + url_imagen);
}

export async function fetchAPI<T>(path: string, options?: RequestInit): Promise<T> {
  const enviar = () => {
    const token = getToken();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers['Authorization'] = `Bearer ${token}`;
    return fetch(`${API_URL}${path}`, { headers, ...options });
  };

  const tokenUsado = getToken();
  let res = await enviar();
  // Access token vencido: se renueva con el refresh token y se reintenta una
  // vez. Login, registro y refresh no se reintentan: ahí un 401 es la respuesta.
  if (res.status === 401 && tokenUsado && !RUTAS_SIN_RENOVAR.test(path)) {
    if (await renovarSesion(API_URL, tokenUsado)) res = await enviar();
  }
  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || `HTTP ${res.status}`);
  }
  return res.json();
}
