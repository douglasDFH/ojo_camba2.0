import { Transform } from 'class-transformer';

/**
 * Forma canónica de un email: sin espacios alrededor y en minúsculas. Así
 * "Ana@X.com " y "ana@x.com" son la misma cuenta, al registrarse y al entrar.
 */
export function normalizarEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Aplica normalizarEmail al campo antes de validarlo (requiere transform: true). */
export const EmailNormalizado = () =>
  Transform(({ value }) => (typeof value === 'string' ? normalizarEmail(value) : value));
