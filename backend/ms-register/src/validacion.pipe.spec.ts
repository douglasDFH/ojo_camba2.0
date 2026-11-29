import { Controller, INestMicroservice } from '@nestjs/common';
import {
  ClientProxy,
  ClientProxyFactory,
  MessagePattern,
  Payload,
  Transport,
} from '@nestjs/microservices';
import { Test } from '@nestjs/testing';
import { firstValueFrom } from 'rxjs';
import { CreateReporteDto } from './dto/create-reporte.dto';
import { HeatmapDetalladoDto } from './dto/heatmap.dto';
import { RpcExceptionFilter } from './rpc-exception.filter';
import { crearValidationPipe } from './validacion.pipe';

/** Devuelve lo que el handler recibe de verdad, después de pasar por el pipe. */
@Controller()
class EcoController {
  @MessagePattern('eco.reporte')
  reporte(@Payload() dto: CreateReporteDto) {
    return { recibido: dto, tipoLat: typeof dto.lat };
  }

  @MessagePattern('eco.heatmap')
  heatmap(@Payload() dto: HeatmapDetalladoDto) {
    return { recibido: dto, tipoResolucion: typeof dto.resolution };
  }
}

const REPORTE_VALIDO = {
  device_id: 'dispositivo-1',
  lat: -17.78,
  lng: -63.18,
  categoria_id: 1,
  gravedad: 'Media',
  imagen_base64: 'data:image/png;base64,AAAA',
};

/**
 * Levanta un microservicio TCP real configurado igual que main.ts: así se
 * prueba que el pipe actúa sobre @Payload(), no solo que el DTO es correcto.
 */
describe('crearValidationPipe en un microservicio TCP', () => {
  const port = 41000 + Math.floor(Math.random() * 1000);
  let server: INestMicroservice;
  let client: ClientProxy;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ controllers: [EcoController] }).compile();
    server = moduleRef.createNestMicroservice({
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port },
    });
    server.useGlobalFilters(new RpcExceptionFilter());
    server.useGlobalPipes(crearValidationPipe());
    await server.listen();
    client = ClientProxyFactory.create({
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port },
    });
    await client.connect();
  });

  afterAll(async () => {
    await client.close();
    await server.close();
  });

  const enviar = (patron: string, payload: unknown) =>
    firstValueFrom(client.send<Record<string, unknown>>(patron, payload));

  it('deja pasar un reporte válido', async () => {
    const respuesta = await enviar('eco.reporte', REPORTE_VALIDO);
    expect(respuesta.recibido).toEqual(REPORTE_VALIDO);
    expect(respuesta.tipoLat).toBe('number');
  });

  it('descarta los campos que el DTO no declara', async () => {
    const respuesta = await enviar('eco.reporte', {
      ...REPORTE_VALIDO,
      estado: 'Aceptado',
      admitido_por_usuario_id: 1,
    });
    expect(respuesta.recibido).toEqual(REPORTE_VALIDO);
  });

  it('rechaza con 400 una latitud que no es número', async () => {
    const respuesta = await enviar('eco.reporte', { ...REPORTE_VALIDO, lat: '-17.78' });
    expect(respuesta).toMatchObject({ status: 'error', statusCode: 400 });
    expect(respuesta.message).toContain('lat');
  });

  it('rechaza un reporte sin device_id', async () => {
    // JSON no transporta undefined: el payload llega sin la clave device_id.
    const respuesta = await enviar('eco.reporte', { ...REPORTE_VALIDO, device_id: undefined });
    expect(respuesta).toMatchObject({ status: 'error', statusCode: 400 });
    expect(respuesta.message).toContain('device_id');
  });

  it('rechaza una gravedad fuera del catálogo', async () => {
    const respuesta = await enviar('eco.reporte', { ...REPORTE_VALIDO, gravedad: 'Apocalíptica' });
    expect(respuesta).toMatchObject({ status: 'error', statusCode: 400 });
  });

  it.each([8, 11, 13])('acepta la resolución H3 %i', async (resolution) => {
    const respuesta = await enviar('eco.heatmap', { resolution });
    expect(respuesta.recibido).toEqual({ resolution });
  });

  it('convierte a número una resolución que llega como texto', async () => {
    const respuesta = await enviar('eco.heatmap', { resolution: '11' });
    expect(respuesta.tipoResolucion).toBe('number');
  });

  it('rechaza una resolución sin columna h3_res_N antes de llegar al SQL', async () => {
    const respuesta = await enviar('eco.heatmap', { resolution: 9 });
    expect(respuesta).toMatchObject({ status: 'error', statusCode: 400 });
    expect(respuesta.message).toContain('resolution');
  });
});
