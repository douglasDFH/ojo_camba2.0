import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { JwtService } from '@nestjs/jwt';
import { ConflictException, UnauthorizedException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { Usuario, UsuarioRol, Rol, RefreshToken } from '@ojo-camba/common';
import { FindOperator } from 'typeorm';
import { AuthService, emitidoAntesDelCierre } from './auth.service';
import { duracionAccessToken } from './auth.module';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { crearValidationPipe } from './validacion.pipe';

function makeRepoMock() {
  return {
    findOne: jest.fn(),
    find: jest.fn().mockResolvedValue([]),
    findAndCount: jest.fn(),
    create: jest.fn((x) => x),
    // Simula que TypeORM muta la entidad en sitio al asignar el id generado.
    save: jest.fn((x) => {
      if (x && x.id == null) x.id = 1;
      return Promise.resolve(x);
    }),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
    delete: jest.fn().mockResolvedValue({ affected: 1 }),
    increment: jest.fn().mockResolvedValue(undefined),
  };
}

describe('AuthService', () => {
  let service: AuthService;
  let usuarioRepo: ReturnType<typeof makeRepoMock>;
  let rolRepo: ReturnType<typeof makeRepoMock>;
  let usuarioRolRepo: ReturnType<typeof makeRepoMock>;
  let refreshTokenRepo: ReturnType<typeof makeRepoMock>;

  beforeEach(async () => {
    usuarioRepo = makeRepoMock();
    rolRepo = makeRepoMock();
    usuarioRolRepo = makeRepoMock();
    refreshTokenRepo = makeRepoMock();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: getRepositoryToken(Usuario), useValue: usuarioRepo },
        { provide: getRepositoryToken(UsuarioRol), useValue: usuarioRolRepo },
        { provide: getRepositoryToken(Rol), useValue: rolRepo },
        { provide: getRepositoryToken(RefreshToken), useValue: refreshTokenRepo },
        { provide: JwtService, useValue: new JwtService({ secret: 'test-secret' }) },
      ],
    }).compile();

    service = module.get(AuthService);
  });

  describe('register', () => {
    it('rechaza email ya registrado', async () => {
      usuarioRepo.findOne.mockResolvedValue({ id: 1, email: 'a@a.com' });
      await expect(
        service.register({ nombre: 'A', email: 'a@a.com', password: 'secret123' }),
      ).rejects.toThrow(ConflictException);
    });

    it('hashea el password y asigna el rol ciudadano', async () => {
      usuarioRepo.findOne.mockResolvedValue(null);
      rolRepo.findOne.mockResolvedValue({ id: 3, nombre: 'ciudadano' });

      const result = await service.register({
        nombre: 'A',
        email: 'a@a.com',
        password: 'secret123',
      });

      const savedUser = usuarioRepo.save.mock.calls[0][0];
      expect(savedUser.password_hash).not.toBe('secret123');
      expect(await bcrypt.compare('secret123', savedUser.password_hash)).toBe(true);
      expect(usuarioRolRepo.save).toHaveBeenCalledWith(expect.objectContaining({ rol_id: 3 }));
      expect(result.access_token).toBeTruthy();
      expect(result.refresh_token).toBeTruthy();
    });
  });

  describe('login', () => {
    it('rechaza credenciales con email inexistente', async () => {
      usuarioRepo.findOne.mockResolvedValue(null);
      await expect(service.login({ email: 'x@x.com', password: 'secret123' })).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('rechaza password incorrecto', async () => {
      const hash = await bcrypt.hash('correcto123', 10);
      usuarioRepo.findOne.mockResolvedValue({ id: 1, email: 'a@a.com', password_hash: hash });
      await expect(service.login({ email: 'a@a.com', password: 'incorrecto' })).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('genera tokens con credenciales validas', async () => {
      const hash = await bcrypt.hash('secret123', 10);
      usuarioRepo.findOne.mockResolvedValue({
        id: 1,
        nombre: 'A',
        email: 'a@a.com',
        password_hash: hash,
      });

      const result = await service.login({ email: 'a@a.com', password: 'secret123' });

      expect(result.access_token).toBeTruthy();
      expect(refreshTokenRepo.save).toHaveBeenCalled();
    });
  });

  describe('asegurarUsuarioDemo', () => {
    it('actualiza la contraseña y roles sin recrear el usuario existente', async () => {
      const existente = {
        id: 42,
        nombre: 'Nombre anterior',
        email: 'jefe.cuadrilla@ojocamba.bo',
        password_hash: 'anterior',
      };
      usuarioRepo.findOne.mockResolvedValue(existente);
      rolRepo.find.mockResolvedValue([
        { id: 1, nombre: 'ciudadano' },
        { id: 2, nombre: 'tecnico' },
      ]);

      const usuario = await service.asegurarUsuarioDemo({
        nombre: 'Responsable Cuadrilla Demo',
        email: existente.email,
        password: 'cuadrilla123',
        roles: ['tecnico'],
      });

      expect(usuario.id).toBe(42);
      expect(await bcrypt.compare('cuadrilla123', usuario.password_hash!)).toBe(true);
      expect(usuarioRepo.create).not.toHaveBeenCalled();
      expect(usuarioRolRepo.delete).toHaveBeenCalledWith({ usuario_id: 42 });
      expect(usuarioRolRepo.save).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({ usuario_id: 42, rol_id: 1 }),
          expect.objectContaining({ usuario_id: 42, rol_id: 2 }),
        ]),
      );
    });
  });

  describe('emails sin distinguir mayúsculas', () => {
    /** La búsqueda compara LOWER(email) con el email ya normalizado. */
    const buscaSinMayusculas = (email: string) => {
      const operador = usuarioRepo.findOne.mock.calls[0][0].where.email as FindOperator<string>;
      expect(operador.type).toBe('raw');
      expect(operador.objectLiteralParameters).toEqual({ email });
      expect(operador.getSql!('"email"')).toBe('LOWER("email") = :email');
    };

    it('register guarda el email en minúsculas y sin espacios', async () => {
      usuarioRepo.findOne.mockResolvedValue(null);
      rolRepo.findOne.mockResolvedValue({ id: 1, nombre: 'ciudadano' });

      const res = await service.register({
        nombre: 'Ana',
        email: '  Ana.Perez@Correo.BO ',
        password: 'secret123',
      });

      expect(usuarioRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ email: 'ana.perez@correo.bo' }),
      );
      expect(res.user.email).toBe('ana.perez@correo.bo');
      buscaSinMayusculas('ana.perez@correo.bo');
    });

    it('register rechaza "Ana@X.com" si ya existe una cuenta con otras mayúsculas', async () => {
      usuarioRepo.findOne.mockResolvedValue({ id: 1, email: 'ana@x.com' });
      await expect(
        service.register({ nombre: 'Ana', email: 'Ana@X.com', password: 'secret123' }),
      ).rejects.toThrow(ConflictException);
      buscaSinMayusculas('ana@x.com');
    });

    it('login encuentra una cuenta antigua guardada con mayúsculas', async () => {
      const hash = await bcrypt.hash('secret123', 4);
      usuarioRepo.findOne.mockResolvedValue({
        id: 3,
        nombre: 'Ana',
        email: 'Ana@X.com',
        password_hash: hash,
      });

      await expect(
        service.login({ email: 'ana@x.com', password: 'secret123' }),
      ).resolves.toHaveProperty('access_token');
      buscaSinMayusculas('ana@x.com');
    });
  });

  describe('RegisterDto y LoginDto con el ValidationPipe', () => {
    const pipe = crearValidationPipe();

    it.each([
      ['RegisterDto', RegisterDto, { nombre: 'Ana', email: ' ANA@X.com', password: 'secret123' }],
      ['LoginDto', LoginDto, { email: 'Ana@X.com ', password: 'secret123' }],
    ] as const)('%s normaliza el email antes de validarlo', async (_nombre, metatype, valor) => {
      const dto = (await pipe.transform(valor, { type: 'body', metatype })) as { email: string };
      expect(dto.email).toBe('ana@x.com');
    });
  });

  describe('validateToken', () => {
    it('token valido devuelve los roles del usuario', async () => {
      const tokens = await (
        service as unknown as { generateTokens: (id: number) => Promise<{ access_token: string }> }
      ).generateTokens(1);
      usuarioRepo.findOne.mockResolvedValue({ id: 1, sesion_invalidada_en: null });
      usuarioRolRepo.find.mockResolvedValue([{ rol: { nombre: 'moderador' } }]);

      const result = await service.validateToken(tokens.access_token);

      expect(result.valid).toBe(true);
      expect(result.user_id).toBe(1);
      expect(result.roles).toEqual(['moderador']);
    });

    it('token invalido devuelve valid:false sin lanzar excepcion', async () => {
      const result = await service.validateToken('token-malformado');
      expect(result).toEqual({ valid: false, user_id: null, email: null, roles: [] });
    });

    const tokenDe = (id: number) =>
      (service as unknown as { generateTokens: (id: number) => Promise<{ access_token: string }> })
        .generateTokens(id)
        .then((t) => t.access_token);

    it('rechaza un token emitido antes del último cierre de sesión', async () => {
      const token = await tokenDe(1);
      usuarioRepo.findOne.mockResolvedValue({
        id: 1,
        sesion_invalidada_en: new Date(Date.now() + 5_000),
      });
      await expect(service.validateToken(token)).resolves.toMatchObject({ valid: false });
    });

    it('acepta un token emitido después del cierre (nuevo login)', async () => {
      const token = await tokenDe(1);
      usuarioRepo.findOne.mockResolvedValue({
        id: 1,
        sesion_invalidada_en: new Date(Date.now() - 60_000),
      });
      await expect(service.validateToken(token)).resolves.toMatchObject({ valid: true });
    });

    it('rechaza el token de una cuenta que ya no existe', async () => {
      const token = await tokenDe(99);
      usuarioRepo.findOne.mockResolvedValue(null);
      await expect(service.validateToken(token)).resolves.toMatchObject({ valid: false });
    });
  });

  describe('logout', () => {
    it('revoca los refresh tokens y marca el cierre para invalidar los access tokens', async () => {
      await service.logout(7);
      expect(refreshTokenRepo.update).toHaveBeenCalledWith(
        { usuario_id: 7, revoked: false },
        { revoked: true },
      );
      expect(usuarioRepo.update).toHaveBeenCalledWith(
        { id: 7 },
        { sesion_invalidada_en: expect.any(Date) },
      );
    });
  });

  describe('emitidoAntesDelCierre', () => {
    const cierre = new Date('2026-11-29T12:00:00.500Z');
    const segundos = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);

    it('sin cierre registrado no invalida nada', () => {
      expect(emitidoAntesDelCierre(segundos('2020-01-01T00:00:00Z'), null)).toBe(false);
    });

    it('invalida lo emitido antes del cierre', () => {
      expect(emitidoAntesDelCierre(segundos('2026-11-29T11:59:59Z'), cierre)).toBe(true);
    });

    // iat tiene precisión de segundos: un login en el mismo segundo del cierre sigue valiendo.
    it('acepta lo emitido en el mismo segundo del cierre', () => {
      expect(emitidoAntesDelCierre(segundos('2026-11-29T12:00:00Z'), cierre)).toBe(false);
    });
  });

  describe('duracionAccessToken', () => {
    it.each([
      [undefined, '1h'],
      ['', '1h'],
      ['15m', '15m'],
      ['7d', '7d'],
      ['mucho', '1h'],
    ])('JWT_EXPIRES_IN=%p → %p', (valor, esperado) => {
      expect(duracionAccessToken({ JWT_EXPIRES_IN: valor })).toBe(esperado);
    });
  });
});
