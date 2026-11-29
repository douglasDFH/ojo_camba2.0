/**
 * Opción `trustProxy` de Fastify a partir de TRUST_PROXY.
 *
 * En producción el gateway está detrás del proxy de Coolify: sin esta opción
 * `request.ip` es la IP del proxy para todos y el límite de intentos por IP
 * se volvería global. Solo debe activarse detrás de un proxy, porque permite
 * que el cliente declare su IP con X-Forwarded-For.
 *
 * - vacío o "false": no confía en ningún proxy (por defecto).
 * - número (p. ej. "1"): confía en esa cantidad de saltos de proxy.
 * - "true": confía en cualquier proxy.
 * - lista separada por comas: IPs o rangos CIDR de los proxies de confianza.
 */
export function leerTrustProxy(valor = process.env.TRUST_PROXY): boolean | number | string[] {
  const texto = valor?.trim() ?? '';
  if (texto === '' || texto === 'false') return false;
  if (texto === 'true') return true;
  if (/^\d+$/.test(texto)) return parseInt(texto, 10);
  return texto
    .split(',')
    .map((parte) => parte.trim())
    .filter(Boolean);
}
