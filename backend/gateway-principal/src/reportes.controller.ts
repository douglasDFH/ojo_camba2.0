import {
  Controller,
  Post,
  Get,
  Body,
  Param,
  Inject,
  Query,
  Res,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import {
  exigirPropioOGestion,
  LecturaPublicaGuard,
  OptionalAuthGuard,
  puedeVerDatosInternos,
  RolesGuard,
  type TokenValidation,
} from './roles.guard';
import { ClientProxy } from '@nestjs/microservices';
import { firstValueFrom } from 'rxjs';
import { TCP_PATTERNS } from '@ojo-camba/common';
import { sendRpc } from './rpc.helper';
import { EventsGateway } from './events/events.gateway';
import type { FastifyReply } from 'fastify';

/**
 * Campos que identifican a quién hizo o revisó un reporte. El mapa y la ficha
 * pública no los necesitan, y device_id además sirve para vincular reportes
 * anónimos a una cuenta (POST /reportes/vincular).
 */
export const CAMPOS_PRIVADOS_REPORTE = [
  'device_id',
  'usuario_id',
  'admitido_por_usuario_id',
  'descartado_por_usuario_id',
] as const;

export function ocultarDatosPrivados<T extends Record<string, unknown>>(reporte: T) {
  const publico: Record<string, unknown> = { ...reporte };
  for (const campo of CAMPOS_PRIVADOS_REPORTE) delete publico[campo];
  return publico as Omit<T, (typeof CAMPOS_PRIVADOS_REPORTE)[number]>;
}

@Controller('reportes')
export class ReportesController {
  constructor(
    @Inject('MS_REGISTER') private readonly client: ClientProxy,
    private readonly events: EventsGateway,
  ) {}

  @Post()
  @UseGuards(OptionalAuthGuard)
  async create(
    @Req() request: { user?: TokenValidation },
    @Body()
    dto: {
      device_id: string;
      lat: number;
      lng: number;
      categoria_id: number;
      gravedad?: string;
      imagen_base64?: string;
    },
  ) {
    // El autor sale del token (si el ciudadano inició sesión), nunca del cuerpo:
    // así nadie puede atribuir reportes, ni sus puntos, a una cuenta ajena.
    const { device_id, lat, lng, categoria_id, gravedad, imagen_base64 } = dto;
    const reporte = await sendRpc(
      this.client.send(TCP_PATTERNS.REGISTER.CREATE_REPORT, {
        device_id,
        lat,
        lng,
        categoria_id,
        gravedad,
        imagen_base64,
        usuario_id: request.user?.user_id ?? undefined,
      }),
    );
    // Tiempo real: avisar al backoffice del reporte nuevo (CU moderación).
    this.events.emitNewReport(reporte);
    return reporte;
  }

  @Get()
  @UseGuards(LecturaPublicaGuard)
  async list(
    @Req() request: { user?: TokenValidation },
    @Query()
    query: {
      page?: string;
      limit?: string;
      estado?: string;
      categoria_id?: string;
      h3_res_8?: string;
      device_id?: string;
      usuario_id?: string;
      h3_cell?: string;
      h3_resolution?: string;
      grupo_id?: string;
    },
  ) {
    // Filtrar por cuenta revela qué reportó una persona: solo ella o gestión.
    // El filtro por device_id no se restringe: el id del dispositivo solo lo
    // conoce su dueño, ahora que las respuestas públicas ya no lo muestran.
    const usuarioId = query.usuario_id ? parseInt(query.usuario_id, 10) : undefined;
    if (usuarioId !== undefined) {
      if (!request.user) {
        throw new UnauthorizedException('Inicia sesión para ver los reportes de una cuenta.');
      }
      exigirPropioOGestion(request.user, usuarioId);
    }

    const resultado = await sendRpc(
      this.client.send<{ data: Record<string, unknown>[] }>(TCP_PATTERNS.REGISTER.LIST_REPORTS, {
        page: query.page ? parseInt(query.page, 10) : undefined,
        limit: query.limit ? parseInt(query.limit, 10) : undefined,
        estado: query.estado,
        categoria_id: query.categoria_id ? parseInt(query.categoria_id, 10) : undefined,
        h3_res_8: query.h3_res_8,
        device_id: query.device_id,
        usuario_id: usuarioId,
        h3_cell: query.h3_cell,
        h3_resolution: query.h3_resolution ? parseInt(query.h3_resolution, 10) : undefined,
        grupo_id: query.grupo_id ? parseInt(query.grupo_id, 10) : undefined,
      }),
    );
    if (puedeVerDatosInternos(request.user)) return resultado;
    return { ...resultado, data: resultado.data.map(ocultarDatosPrivados) };
  }

  @Get('heatmap')
  heatmap(@Query('resolution') resolution?: string) {
    return sendRpc(
      this.client.send(TCP_PATTERNS.REGISTER.GET_HEATMAP, {
        resolution: resolution ? parseInt(resolution, 10) : undefined,
      }),
    );
  }

  @Get('heatmap-detailed')
  heatmapDetailed(
    @Query('resolution') resolution?: string,
    @Query('solo_activos') soloActivos?: string,
  ) {
    return sendRpc(
      this.client.send(TCP_PATTERNS.REGISTER.GET_HEATMAP_DETAILED, {
        resolution: resolution ? parseInt(resolution, 10) : undefined,
        solo_activos: soloActivos !== 'false',
      }),
    );
  }

  @Get(':id')
  @UseGuards(LecturaPublicaGuard)
  async get(@Req() request: { user?: TokenValidation }, @Param('id') id: string) {
    const reporte = await sendRpc(
      this.client.send<Record<string, unknown>>(TCP_PATTERNS.REGISTER.GET_REPORT, {
        report_id: parseInt(id, 10),
      }),
    );
    return puedeVerDatosInternos(request.user) ? reporte : ocultarDatosPrivados(reporte);
  }

  @Post('vincular')
  @UseGuards(RolesGuard)
  vincular(@Req() request: { user: TokenValidation }, @Body() dto: { device_id: string }) {
    return sendRpc(
      this.client.send(TCP_PATTERNS.REGISTER.VINCULAR_DEVICE, {
        usuario_id: request.user.user_id,
        device_id: dto.device_id,
      }),
    );
  }

  @Get(':id/imagen')
  async getImagen(@Param('id') id: string, @Res() res: FastifyReply) {
    const { data, contentType } = await firstValueFrom(
      this.client.send(TCP_PATTERNS.REGISTER.GET_IMAGEN, parseInt(id, 10)),
    );
    const buffer = Buffer.from(data, 'base64');
    res
      .header('Content-Type', contentType)
      .header('Cache-Control', 'public, max-age=31536000, immutable')
      .send(buffer);
  }
}
