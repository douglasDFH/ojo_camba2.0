import { ClientProxy } from '@nestjs/microservices';
import { TCP_PATTERNS } from '@ojo-camba/common';
import { of } from 'rxjs';
import { EventsGateway } from './events/events.gateway';
import { LIMITE_MAXIMO, paginacion } from './paginacion';
import { ReportesController } from './reportes.controller';

describe('paginacion', () => {
  it('sin parámetros deja que el servicio use sus valores por defecto', () => {
    expect(paginacion()).toEqual({ page: undefined, limit: undefined });
  });

  it('respeta una página y un límite normales', () => {
    expect(paginacion('3', '20')).toEqual({ page: 3, limit: 20 });
  });

  it('recorta un límite enorme al máximo', () => {
    expect(paginacion(undefined, '1000000').limit).toBe(LIMITE_MAXIMO);
  });

  it.each(['0', '-5'])('lleva el límite %s al mínimo de 1', (limit) => {
    expect(paginacion(undefined, limit).limit).toBe(1);
  });

  // Una página 0 o negativa producía un OFFSET negativo y un 500.
  it.each(['0', '-3'])('lleva la página %s a la primera', (page) => {
    expect(paginacion(page).page).toBe(1);
  });

  it('ignora valores que no son número', () => {
    expect(paginacion('abc', 'muchos')).toEqual({ page: undefined, limit: undefined });
  });
});

describe('GET /reportes con un límite desmedido', () => {
  it('pide al microservicio como máximo LIMITE_MAXIMO filas', async () => {
    const send = jest.fn().mockReturnValue(of({ data: [], total: 0 }));
    const controlador = new ReportesController(
      { send } as unknown as ClientProxy,
      {} as unknown as EventsGateway,
    );

    await controlador.list({}, { limit: '1000000', page: '-1' });

    expect(send).toHaveBeenCalledWith(
      TCP_PATTERNS.REGISTER.LIST_REPORTS,
      expect.objectContaining({ limit: LIMITE_MAXIMO, page: 1 }),
    );
  });
});
