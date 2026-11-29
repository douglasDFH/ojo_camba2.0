import { getToken } from './auth';
import { renovarSesion } from './sesion';

export const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3000';

const RUTAS_SIN_RENOVAR = /^\/auth\/(login|register|refresh)\b/;

/**
 * Cabeceras comunes: el token si el ciudadano inició sesión y, solo cuando la
 * petición lleva cuerpo, Content-Type JSON (Fastify rechaza con 400 un
 * application/json vacío, por ejemplo en POST /auth/logout).
 */
export function authHeaders(conCuerpo = true): Record<string, string> {
  const token = getToken();
  return {
    ...(conCuerpo ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

/**
 * Mensaje que devolvió el servidor (el gateway responde JSON con "message").
 * Si no hay uno legible, devuelve null para usar un texto genérico.
 */
export function mensajeDelServidor(err: unknown): string | null {
  if (!(err instanceof Error)) return null;
  try {
    const cuerpo = JSON.parse(err.message) as { message?: unknown };
    return typeof cuerpo.message === 'string' ? cuerpo.message : null;
  } catch {
    return null;
  }
}

export function getImageUrl(url_imagen: string | null): string {
  if (!url_imagen) return '';
  if (url_imagen.startsWith('http')) return url_imagen;
  return API_URL + (url_imagen.startsWith('/') ? url_imagen : '/' + url_imagen);
}

export async function fetchAPI<T>(path: string, options?: RequestInit): Promise<T> {
  const enviar = () =>
    fetch(`${API_URL}${path}`, {
      ...options,
      headers: {
        ...authHeaders(options?.body !== undefined),
        ...(options?.headers as Record<string, string> | undefined),
      },
    });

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
