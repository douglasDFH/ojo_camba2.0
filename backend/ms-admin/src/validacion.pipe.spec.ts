import { BadRequestException } from '@nestjs/common';
import { AcceptReportDto, RejectReportDto, UpdateCaseDto } from './dto';
import { crearValidationPipe } from './validacion.pipe';

const pipe = crearValidationPipe();
const validar = <T>(metatype: new () => T, valor: unknown) =>
  pipe.transform(valor, { type: 'body', metatype }) as Promise<T>;

describe('DTO de ms-admin con el ValidationPipe global', () => {
  describe('UpdateCaseDto (bitácora del caso)', () => {
    const completa = {
      grupo_id: 7,
      usuario_id: 3,
      comentario: 'Se rellenó el bache con asfalto en frío.',
      url_imagen: 'data:image/jpeg;base64,AAAA',
      estado_nuevo: 'EnEjecucion',
      recursos_solicitados: '2 bolsas de asfalto',
      fecha_estimada_fin: '2026-12-15',
      lat_actualizada: -17.78,
      lng_actualizada: -63.18,
    };

    // whitelist borra todo campo sin decorador: si alguien agrega uno a la
    // bitácora y olvida decorarlo, este test lo detecta.
    it('conserva todos los campos que envían el backoffice y el técnico', async () => {
      await expect(validar(UpdateCaseDto, completa)).resolves.toEqual(completa);
    });

    it('acepta una entrada mínima de bitácora', async () => {
      const minima = { grupo_id: 7, usuario_id: 3, comentario: 'Visita sin novedades.' };
      await expect(validar(UpdateCaseDto, minima)).resolves.toEqual(minima);
    });

    it('rechaza una bitácora sin comentario', async () => {
      await expect(
        validar(UpdateCaseDto, { grupo_id: 7, usuario_id: 3, comentario: '' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rechaza una fecha estimada que no es fecha', async () => {
      await expect(
        validar(UpdateCaseDto, { ...completa, fecha_estimada_fin: 'la semana que viene' }),
      ).rejects.toThrow('fecha_estimada_fin');
    });

    it('rechaza coordenadas imposibles', async () => {
      await expect(validar(UpdateCaseDto, { ...completa, lat_actualizada: 123 })).rejects.toThrow(
        'lat_actualizada',
      );
    });
  });

  it('AcceptReportDto rechaza una gravedad fuera del catálogo', async () => {
    await expect(
      validar(AcceptReportDto, { report_id: 1, moderador_id: 2, gravedad: 'Extrema' }),
    ).rejects.toThrow('gravedad');
  });

  it('RejectReportDto rechaza un motivo que no está en la lista', async () => {
    await expect(
      validar(RejectReportDto, { report_id: 1, moderador_id: 2, motivo: 'no me gusta' }),
    ).rejects.toThrow('motivo');
  });
});
