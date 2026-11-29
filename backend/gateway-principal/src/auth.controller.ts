import {
  Controller,
  Post,
  Get,
  Body,
  HttpException,
  HttpStatus,
  Param,
  Inject,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { ROLES, TCP_PATTERNS } from '@ojo-camba/common';
import { sendRpc } from './rpc.helper';
import { paginacion } from './paginacion';
import { LimitadorIntentos } from './limitador-intentos';

const QUINCE_MINUTOS = 15 * 60_000;
const UNA_HORA = 60 * 60_000;
import {
  exigirPropioOGestion,
  RequireRoles,
  RolesGuard,
  type TokenValidation,
} from './roles.guard';

type AuthenticatedRequest = { user: TokenValidation };

@Controller('auth')
export class AuthController {
  constructor(@Inject('MS_AUTH') private readonly client: ClientProxy) {}

  /**
   * Límites contra fuerza bruta. Por IP+email frena a quien prueba contraseñas
   * sobre una cuenta; por email frena el mismo ataque repartido entre muchas
   * IP, con un umbral alto para que un tercero no bloquee fácil a la víctima.
   * La IP es la del cliente solo si TRUST_PROXY está configurado detrás del
   * proxy (ver main.ts); si no, todos comparten la IP del proxy.
   */
  private readonly fallosPorIpYEmail = new LimitadorIntentos(5, QUINCE_MINUTOS);
  private readonly fallosPorEmail = new LimitadorIntentos(20, QUINCE_MINUTOS);
  private readonly registrosPorIp = new LimitadorIntentos(20, UNA_HORA);

  @Post('register')
  async register(
    @Req() request: { ip: string },
    @Body() dto: { nombre: string; email: string; password: string },
  ) {
    // Cuenta cada intento, también los exitosos: frena la creación masiva de
    // cuentas y la consulta de qué emails ya están registrados.
    this.registrosPorIp.exigirDisponible(request.ip);
    this.registrosPorIp.registrar(request.ip);
    return sendRpc(this.client.send(TCP_PATTERNS.AUTH.REGISTER, dto));
  }

  @Post('login')
  async login(@Req() request: { ip: string }, @Body() dto: { email: string; password: string }) {
    const email = typeof dto?.email === 'string' ? dto.email.trim().toLowerCase() : '';
    const claveIp = `${request.ip}|${email}`;
    this.fallosPorIpYEmail.exigirDisponible(claveIp);
    this.fallosPorEmail.exigirDisponible(email);

    try {
      const sesion = await sendRpc(this.client.send(TCP_PATTERNS.AUTH.LOGIN, dto));
      this.fallosPorIpYEmail.limpiar(claveIp);
      this.fallosPorEmail.limpiar(email);
      return sesion;
    } catch (error) {
      // sendRpc reconstruye el 401 de ms-auth como HttpException genérica.
      if (error instanceof HttpException && error.getStatus() === HttpStatus.UNAUTHORIZED) {
        this.fallosPorIpYEmail.registrar(claveIp);
        this.fallosPorEmail.registrar(email);
      }
      throw error;
    }
  }

  @Post('refresh')
  refresh(@Body() dto: { refresh_token: string }) {
    return sendRpc(this.client.send(TCP_PATTERNS.AUTH.REFRESH, dto));
  }

  /** Cierra la sesión del dueño del token; el cuerpo no decide a quién. */
  @Post('logout')
  @UseGuards(RolesGuard)
  logout(@Req() request: AuthenticatedRequest) {
    return sendRpc(this.client.send(TCP_PATTERNS.AUTH.LOGOUT, { user_id: request.user.user_id }));
  }

  @Post('validate')
  validate(@Body() dto: { token: string }) {
    return sendRpc(this.client.send(TCP_PATTERNS.AUTH.VALIDATE_TOKEN, dto));
  }

  /** Listado de cuentas para la página Usuarios del Back Office (encargado de IT). */
  @Get('users')
  @UseGuards(RolesGuard)
  @RequireRoles(ROLES.ENCARGADO_IT)
  listUsers(@Query('page') page?: string, @Query('limit') limit?: string, @Query('q') q?: string) {
    return sendRpc(
      this.client.send(TCP_PATTERNS.AUTH.LIST_USERS, {
        ...paginacion(page, limit),
        q: q?.trim() || undefined,
      }),
    );
  }

  @Get('profile/:id')
  @UseGuards(RolesGuard)
  profile(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    const userId = parseInt(id, 10);
    exigirPropioOGestion(request.user, userId);
    return sendRpc(this.client.send(TCP_PATTERNS.AUTH.GET_PROFILE, { user_id: userId }));
  }
}
