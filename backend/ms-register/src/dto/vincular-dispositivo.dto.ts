import { IsInt, IsUUID } from 'class-validator';

export class VincularDispositivoDto {
  /** Sale del token en el gateway, nunca del cuerpo de la petición. */
  @IsInt()
  usuario_id: number;

  /**
   * La app ciudadana genera un UUID aleatorio por dispositivo (lib/device.ts) y
   * nadie más lo conoce: funciona como el secreto que prueba que el reporte
   * anónimo salió de ese teléfono. Un valor que no es UUID no salió de la app.
   */
  @IsUUID()
  device_id: string;
}
