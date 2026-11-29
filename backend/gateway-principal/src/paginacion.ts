/** Máximo de filas por página que puede pedir un cliente. */
export const LIMITE_MAXIMO = 100;

/**
 * Lee `page` y `limit` de la query de un listado.
 *
 * - limit se recorta a 1..LIMITE_MAXIMO: sin tope, `?limit=1000000` hacía que
 *   el servicio cargara la tabla entera en memoria.
 * - page empieza en 1: una página 0 o negativa producía un OFFSET negativo y la
 *   consulta fallaba con 500.
 * - Un valor ausente o que no es número queda undefined y el microservicio usa
 *   su valor por defecto.
 */
export function paginacion(
  page?: string,
  limit?: string,
): { page: number | undefined; limit: number | undefined } {
  const numero = (valor?: string) => {
    const n = valor === undefined ? NaN : parseInt(valor, 10);
    return Number.isNaN(n) ? undefined : n;
  };
  const p = numero(page);
  const l = numero(limit);
  return {
    page: p === undefined ? undefined : Math.max(1, p),
    limit: l === undefined ? undefined : Math.min(LIMITE_MAXIMO, Math.max(1, l)),
  };
}
