import { HttpException, HttpStatus } from '@nestjs/common';

/** Por encima de este tamaño se barren las claves vencidas para no crecer sin límite. */
const CLAVES_ANTES_DE_BARRER = 10_000;

/**
 * Cuenta intentos por clave en una ventana deslizante, en memoria.
 *
 * Basta con una instancia del gateway (el despliegue actual). Con varias
 * réplicas cada una contaría por su lado y habría que llevarlo a Redis.
 */
export class LimitadorIntentos {
  private readonly intentos = new Map<string, number[]>();

  constructor(
    readonly maximo: number,
    readonly ventanaMs: number,
    private readonly ahora: () => number = Date.now,
  ) {}

  /** Lanza 429 si la clave ya agotó sus intentos en la ventana. */
  exigirDisponible(clave: string): void {
    const vigentes = this.vigentes(clave);
    if (vigentes.length < this.maximo) return;
    const minutos = Math.max(1, Math.ceil((vigentes[0] + this.ventanaMs - this.ahora()) / 60_000));
    throw new HttpException(
      `Demasiados intentos. Vuelve a intentarlo en ${minutos} minuto${minutos === 1 ? '' : 's'}.`,
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  registrar(clave: string): void {
    if (this.intentos.size > CLAVES_ANTES_DE_BARRER) this.barrer();
    this.intentos.set(clave, [...this.vigentes(clave), this.ahora()]);
  }

  limpiar(clave: string): void {
    this.intentos.delete(clave);
  }

  private vigentes(clave: string): number[] {
    const desde = this.ahora() - this.ventanaMs;
    return (this.intentos.get(clave) ?? []).filter((t) => t > desde);
  }

  private barrer(): void {
    for (const clave of [...this.intentos.keys()]) {
      if (this.vigentes(clave).length === 0) this.intentos.delete(clave);
    }
  }
}
