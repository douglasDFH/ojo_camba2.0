import { BadRequestException, ValidationError, ValidationPipe } from '@nestjs/common';

/**
 * Valida cada payload TCP contra su DTO antes de que llegue al servicio.
 *
 * - whitelist: descarta los campos que el DTO no declara, así un cliente no
 *   puede colar columnas que el servicio no esperaba.
 * - transform: el handler recibe una instancia del DTO con los tipos ya
 *   convertidos (@Type) en vez del objeto crudo.
 *
 * Solo actúa sobre handlers tipados con una clase; los payloads tipados con una
 * interfaz o un tipo en línea pasan sin cambios.
 *
 * El error viaja como BadRequestException: RpcExceptionFilter le agrega el
 * statusCode y el gateway responde 400 con el detalle de cada campo.
 */
export function crearValidationPipe(): ValidationPipe {
  return new ValidationPipe({
    whitelist: true,
    transform: true,
    exceptionFactory: (errores) =>
      new BadRequestException(`Datos inválidos: ${describirErrores(errores).join('; ')}`),
  });
}

/** Aplana los errores de class-validator, incluidos los de objetos anidados. */
export function describirErrores(errores: ValidationError[]): string[] {
  return errores.flatMap((error) => [
    ...Object.values(error.constraints ?? {}),
    ...describirErrores(error.children ?? []),
  ]);
}
