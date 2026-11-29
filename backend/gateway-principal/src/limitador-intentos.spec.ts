import { HttpException, HttpStatus } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { of } from 'rxjs';
import { AuthController } from './auth.controller';
import { LimitadorIntentos } from './limitador-intentos';
import { leerTrustProxy } from './trust-proxy';

const MINUTO = 60_000;

describe('LimitadorIntentos', () => {
  let reloj: number;
  const limitador = () => new LimitadorIntentos(3, 15 * MINUTO, () => reloj);

  beforeEach(() => {
    reloj = 1_000_000;
  });

  it('deja pasar hasta el máximo y rechaza el siguiente con 429', () => {
    const l = limitador();
    for (let i = 0; i < 3; i++) {
      expect(() => l.exigirDisponible('k')).not.toThrow();
      l.registrar('k');
    }
    expect(() => l.exigirDisponible('k')).toThrow(
      expect.objectContaining({ status: HttpStatus.TOO_MANY_REQUESTS }),
    );
  });

  it('indica cuántos minutos faltan', () => {
    const l = limitador();
    for (let i = 0; i < 3; i++) l.registrar('k');
    reloj += 10 * MINUTO;
    expect(() => l.exigirDisponible('k')).toThrow('Vuelve a intentarlo en 5 minutos.');
  });

  it('los intentos vencen al salir de la ventana', () => {
    const l = limitador();
    for (let i = 0; i < 3; i++) l.registrar('k');
    reloj += 15 * MINUTO + 1;
    expect(() => l.exigirDisponible('k')).not.toThrow();
  });

  it('las claves no se mezclan y limpiar reinicia el contador', () => {
    const l = limitador();
    for (let i = 0; i < 3; i++) l.registrar('a');
    expect(() => l.exigirDisponible('b')).not.toThrow();
    l.limpiar('a');
    expect(() => l.exigirDisponible('a')).not.toThrow();
  });
});

describe('POST /auth/login y /auth/register con límite de intentos', () => {
  const credenciales = { email: 'Ana@X.com', password: 'mala' };
  const desde = (ip: string) => ({ ip });

  /** Cliente TCP que responde como ms-auth: error 401 o una sesión. */
  const controlador = (respuesta: () => unknown) =>
    new AuthController({ send: jest.fn(() => of(respuesta())) } as unknown as ClientProxy);
  const rechazo = () => ({ status: 'error', message: 'Credenciales invalidas', statusCode: 401 });
  const sesion = () => ({ access_token: 't', refresh_token: 'r', user: { id: 1 } });

  const fallar = async (ctl: AuthController, ip: string, email = credenciales.email) =>
    ctl
      .login(desde(ip), { ...credenciales, email })
      .catch((error: HttpException) => error.getStatus());

  it('tras 5 contraseñas erróneas desde la misma IP responde 429', async () => {
    const ctl = controlador(rechazo);
    for (let i = 0; i < 5; i++) await expect(fallar(ctl, '1.1.1.1')).resolves.toBe(401);
    await expect(fallar(ctl, '1.1.1.1')).resolves.toBe(429);
  });

  it('cuenta igual el email con otras mayúsculas o espacios', async () => {
    const ctl = controlador(rechazo);
    for (const email of ['ana@x.com', 'ANA@X.COM', ' Ana@x.com', 'ana@X.com', 'Ana@X.com']) {
      await fallar(ctl, '1.1.1.1', email);
    }
    await expect(fallar(ctl, '1.1.1.1', 'ana@x.com')).resolves.toBe(429);
  });

  it('otra IP sigue pudiendo intentar con ese email', async () => {
    const ctl = controlador(rechazo);
    for (let i = 0; i < 5; i++) await fallar(ctl, '1.1.1.1');
    await expect(fallar(ctl, '2.2.2.2')).resolves.toBe(401);
  });

  it('un ataque repartido entre IP se frena a los 20 fallos del email', async () => {
    const ctl = controlador(rechazo);
    for (let i = 0; i < 20; i++) await fallar(ctl, `10.0.0.${i}`);
    await expect(fallar(ctl, '10.0.1.1')).resolves.toBe(429);
  });

  it('un login correcto reinicia el contador', async () => {
    let correcto = false;
    const ctl = controlador(() => (correcto ? sesion() : rechazo()));
    for (let i = 0; i < 4; i++) await fallar(ctl, '1.1.1.1');
    correcto = true;
    await expect(ctl.login(desde('1.1.1.1'), credenciales)).resolves.toHaveProperty('access_token');
    correcto = false;
    for (let i = 0; i < 4; i++) await expect(fallar(ctl, '1.1.1.1')).resolves.toBe(401);
  });

  it('un error que no es de credenciales no cuenta como intento fallido', async () => {
    const ctl = controlador(() => ({ status: 'error', message: 'caído', statusCode: 503 }));
    for (let i = 0; i < 6; i++) await expect(fallar(ctl, '1.1.1.1')).resolves.toBe(503);
  });

  it('registro: 20 por hora desde una IP y luego 429', async () => {
    const ctl = controlador(sesion);
    const registrar = (ip: string) =>
      ctl
        .register(desde(ip), { nombre: 'A', email: 'a@x.com', password: 'secret123' })
        .then(() => 201)
        .catch((error: HttpException) => error.getStatus());
    for (let i = 0; i < 20; i++) await expect(registrar('3.3.3.3')).resolves.toBe(201);
    await expect(registrar('3.3.3.3')).resolves.toBe(429);
    await expect(registrar('4.4.4.4')).resolves.toBe(201);
  });
});

describe('leerTrustProxy', () => {
  it.each([
    [undefined, false],
    ['', false],
    ['false', false],
    ['true', true],
    ['1', 1],
    ['10.0.0.0/8, 127.0.0.1', ['10.0.0.0/8', '127.0.0.1']],
  ] as const)('TRUST_PROXY=%p → %p', (valor, esperado) => {
    expect(leerTrustProxy(valor)).toEqual(esperado);
  });
});
