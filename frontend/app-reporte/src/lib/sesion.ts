import { clearAuth, getRefreshToken, getToken, setRefreshToken, setToken } from './auth';

/** Se emite en window cuando la sesión no se pudo renovar y quedó cerrada. */
export const EVENTO_SESION_CERRADA = 'ojo-camba:sesion-cerrada';

let renovacionEnCurso: Promise<boolean> | null = null;

/**
 * Pide un access token nuevo con el refresh token guardado.
 *
 * `tokenVencido` es el access token con el que llegó el 401: si al obtener el
 * turno ya hay otro distinto, otra petición u otra pestaña lo renovó y no se
 * vuelve a pedir. Es importante: el backend revoca todas las sesiones de la
 * cuenta si ve reutilizado un refresh token ya rotado.
 *
 * Devuelve true si hay un token nuevo para reintentar. Si el servidor rechaza
 * el refresh token, cierra la sesión y avisa con EVENTO_SESION_CERRADA; un
 * error de red no la cierra (puede ser solo falta de conexión).
 */
export function renovarSesion(apiUrl: string, tokenVencido: string | null): Promise<boolean> {
  if (!getRefreshToken()) return Promise.resolve(false);
  renovacionEnCurso ??= conCandado(() => pedirTokens(apiUrl, tokenVencido)).finally(() => {
    renovacionEnCurso = null;
  });
  return renovacionEnCurso;
}

async function pedirTokens(apiUrl: string, tokenVencido: string | null): Promise<boolean> {
  const vigente = getToken();
  if (vigente && vigente !== tokenVencido) return true;

  const refreshToken = getRefreshToken();
  if (!refreshToken) return false;
  try {
    const res = await fetch(`${apiUrl}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: refreshToken }),
    });
    if (!res.ok) {
      if (res.status === 401) cerrarSesionLocal();
      return false;
    }
    const tokens = (await res.json()) as { access_token: string; refresh_token: string };
    setToken(tokens.access_token);
    setRefreshToken(tokens.refresh_token);
    return true;
  } catch {
    return false;
  }
}

/** Un solo refresh a la vez entre pestañas, si el navegador tiene Web Locks. */
async function conCandado(tarea: () => Promise<boolean>): Promise<boolean> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (!locks) return tarea();
  return (await locks.request('ojo-camba-renovar-sesion', tarea)) as boolean;
}

function cerrarSesionLocal() {
  clearAuth();
  window.dispatchEvent(new Event(EVENTO_SESION_CERRADA));
}

/**
 * Avisa al servidor que la sesión termina, para que revoque el refresh token y
 * deje de aceptar el access token. No espera respuesta: el cierre local no
 * depende de que haya conexión.
 */
export function cerrarSesionEnServidor(apiUrl: string) {
  const token = getToken();
  if (!token) return;
  void fetch(`${apiUrl}/auth/logout`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    keepalive: true,
  }).catch(() => {});
}
