import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { BadRequestException } from '@nestjs/common';
import {
  Reporte,
  Dispositivo,
  GrupoReporte,
  ActualizacionCaso,
  Categoria,
  Cuadrilla,
  Especialidad,
  EstadoCaso,
  EstadoReporte,
} from '@ojo-camba/common';
import { AdminService, type DashboardInsight } from './admin.service';
import { OperacionService } from './operacion.service';

function makeRepoMock() {
  return {
    findOne: jest.fn(),
    find: jest.fn(),
    findAndCount: jest.fn(),
    count: jest.fn().mockResolvedValue(0),
    create: jest.fn((x) => x),
    save: jest.fn((x) => Promise.resolve(Array.isArray(x) ? x : { id: 1, ...x })),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
    createQueryBuilder: jest.fn(),
    query: jest.fn().mockResolvedValue([]),
  };
}

// QueryBuilder falso encadenable: cada metodo de encadenado se devuelve a si
// mismo; los metodos terminales (getRawMany/getCount) resuelven el valor dado.
function makeQb(rawMany: unknown[] = [], count = 0) {
  const qb: Record<string, jest.Mock> = {};
  const chain = [
    'select',
    'addSelect',
    'innerJoin',
    'leftJoin',
    'where',
    'andWhere',
    'groupBy',
    'addGroupBy',
    'orderBy',
    'skip',
    'take',
  ];
  for (const m of chain) qb[m] = jest.fn(() => qb);
  qb.getRawMany = jest.fn().mockResolvedValue(rawMany);
  qb.getCount = jest.fn().mockResolvedValue(count);
  qb.getRawAndEntities = jest.fn().mockResolvedValue({ entities: [], raw: [] });
  qb.getMany = jest.fn().mockResolvedValue([]);
  qb.getManyAndCount = jest.fn().mockResolvedValue([[], 0]);
  qb.getOne = jest.fn().mockResolvedValue(null);
  return qb;
}

describe('AdminService', () => {
  let service: AdminService;
  let reporteRepo: ReturnType<typeof makeRepoMock>;
  let grupoRepo: ReturnType<typeof makeRepoMock>;
  let actualizacionRepo: ReturnType<typeof makeRepoMock>;
  let dispositivoRepo: ReturnType<typeof makeRepoMock>;
  let cuadrillaRepo: ReturnType<typeof makeRepoMock>;
  let especialidadRepo: ReturnType<typeof makeRepoMock>;
  let gamifyClient: { emit: jest.Mock };

  let secuencia = 0;
  let fakeManagerQuery: jest.Mock;

  beforeEach(async () => {
    reporteRepo = makeRepoMock();
    grupoRepo = makeRepoMock();
    actualizacionRepo = makeRepoMock();
    dispositivoRepo = makeRepoMock();
    cuadrillaRepo = makeRepoMock();
    especialidadRepo = makeRepoMock();
    grupoRepo.createQueryBuilder.mockReturnValue(makeQb());
    gamifyClient = { emit: jest.fn().mockReturnValue({ subscribe: jest.fn() }) };

    // acceptReport corre dentro de reporteRepo.manager.transaction(); el manager
    // fake enruta findOne/save/count/create al mock de Reporte o GrupoReporte segun
    // la entidad pasada, replicando el comportamiento real de EntityManager.
    const fakeManager = {
      findOne: jest.fn((entity: unknown, opts: unknown) =>
        entity === GrupoReporte ? grupoRepo.findOne(opts) : reporteRepo.findOne(opts),
      ),
      count: jest.fn((entity: unknown) =>
        entity === GrupoReporte ? grupoRepo.count() : reporteRepo.count(),
      ),
      create: jest.fn((entity: unknown, x: unknown) =>
        entity === GrupoReporte
          ? grupoRepo.create(x)
          : entity === ActualizacionCaso
            ? actualizacionRepo.create(x)
            : reporteRepo.create(x),
      ),
      update: jest.fn((entity: unknown, criterio: unknown, cambios: unknown) =>
        entity === GrupoReporte
          ? grupoRepo.update(criterio, cambios)
          : reporteRepo.update(criterio, cambios),
      ),
      // nextval('codigo_obra_seq'): la secuencia se simula con un contador.
      query: jest.fn(() => Promise.resolve([{ numero: String(++secuencia) }])),
      createQueryBuilder: jest.fn((entity: unknown, alias: string) =>
        entity === GrupoReporte
          ? grupoRepo.createQueryBuilder(alias)
          : reporteRepo.createQueryBuilder(alias),
      ),
      save: jest.fn((x: Record<string, unknown>) =>
        x && 'comentario' in x
          ? actualizacionRepo.save(x)
          : x && ('codigo_obra' in x || 'estado_actual' in x)
            ? grupoRepo.save(x)
            : reporteRepo.save(x),
      ),
    };
    secuencia = 0;
    fakeManagerQuery = fakeManager.query;
    const managerConTransaccion = {
      transaction: jest.fn((cb: (m: typeof fakeManager) => unknown) => cb(fakeManager)),
    };
    // acceptReport usa el manager de Reporte; createGroup y updateCase, el de
    // GrupoReporte. En TypeORM es el mismo EntityManager.
    (reporteRepo as unknown as { manager: unknown }).manager = managerConTransaccion;
    (grupoRepo as unknown as { manager: unknown }).manager = managerConTransaccion;

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AdminService,
        { provide: getRepositoryToken(Reporte), useValue: reporteRepo },
        { provide: getRepositoryToken(Dispositivo), useValue: dispositivoRepo },
        { provide: getRepositoryToken(GrupoReporte), useValue: grupoRepo },
        { provide: getRepositoryToken(ActualizacionCaso), useValue: actualizacionRepo },
        { provide: getRepositoryToken(Categoria), useValue: makeRepoMock() },
        { provide: getRepositoryToken(Cuadrilla), useValue: cuadrillaRepo },
        { provide: getRepositoryToken(Especialidad), useValue: especialidadRepo },
        {
          provide: OperacionService,
          useValue: {
            validarCapacidad: jest.fn().mockResolvedValue({
              admite_asignacion: true,
              proyeccion: 0,
              umbral_maximo: 10,
            }),
            crearVisitaAlAsignarCuadrilla: jest.fn().mockResolvedValue({ id: 1 }),
          },
        },
        { provide: 'MS_GAMIFY', useValue: gamifyClient },
      ],
    }).compile();

    service = module.get(AdminService);
  });

  describe('codigo_obra', () => {
    it('acceptReport sin grupo_id toma el número de la secuencia (issue #3)', async () => {
      reporteRepo.findOne.mockResolvedValue({
        id: 1,
        estado: EstadoReporte.Reportado,
        usuario_id: null,
        categoria_id: 1,
      });

      const result = await service.acceptReport({ report_id: 1, moderador_id: 1 });

      const yy = String(new Date().getFullYear()).slice(-2);
      expect(result.codigo_obra).toBe(`O-${yy}-0000001`);
      expect(result.codigo_obra).toMatch(/^O-\d{2}-\d{7}$/);
      expect(fakeManagerQuery).toHaveBeenCalledWith(expect.stringContaining('codigo_obra_seq'));
      // Ya no cuenta filas: contar repetía códigos con aceptaciones simultáneas.
      expect(grupoRepo.count).not.toHaveBeenCalled();
    });

    it('dos casos seguidos reciben códigos distintos aunque el conteo no cambie', async () => {
      reporteRepo.find.mockResolvedValue([
        { id: 1, estado: EstadoReporte.Reportado, categoria_id: 1 },
        { id: 2, estado: EstadoReporte.Reportado, categoria_id: 1 },
      ]);
      grupoRepo.count.mockResolvedValue(4);

      const primero = await service.createGroup({ report_ids: [1, 2], creado_por_usuario_id: 1 });
      const segundo = await service.createGroup({ report_ids: [1, 2], creado_por_usuario_id: 1 });

      expect(primero.codigo_obra).not.toBe(segundo.codigo_obra);
      expect(segundo.codigo_obra).toMatch(/^O-\d{2}-0000002$/);
    });
  });

  describe('createGroup — agrupacion por proximidad, no por celda H3 estricta', () => {
    it('permite agrupar reportes aunque pertenezcan a hexagonos H3 distintos (decision de producto)', async () => {
      // Los dos reportes simulan celdas H3 distintas: el servicio no las compara,
      // solo valida existencia + estado "Reportado". El backoffice decide la cercania.
      reporteRepo.find.mockResolvedValue([
        { id: 1, estado: EstadoReporte.Reportado, categoria_id: 1, h3_res_11: 'cellA' },
        { id: 2, estado: EstadoReporte.Reportado, categoria_id: 1, h3_res_11: 'cellB' },
      ]);
      grupoRepo.count.mockResolvedValue(0);

      await expect(
        service.createGroup({ report_ids: [1, 2], creado_por_usuario_id: 1 }),
      ).resolves.toMatchObject({ reportes_agrupados: 2 });
    });

    it('rechaza con menos de 2 reportes', async () => {
      await expect(
        service.createGroup({ report_ids: [1], creado_por_usuario_id: 1 }),
      ).rejects.toThrow(BadRequestException);
    });

    it('rechaza si algun reporte no esta en estado Reportado', async () => {
      reporteRepo.find.mockResolvedValue([
        { id: 1, estado: EstadoReporte.Reportado, categoria_id: 1 },
        { id: 2, estado: EstadoReporte.Aceptado, categoria_id: 1 },
      ]);
      await expect(
        service.createGroup({ report_ids: [1, 2], creado_por_usuario_id: 1 }),
      ).rejects.toThrow(BadRequestException);
    });

    it('permite corregir categorías ciudadanas distintas con el triaje de Backoffice', async () => {
      reporteRepo.find.mockResolvedValue([
        { id: 1, estado: EstadoReporte.Reportado, categoria_id: 1 },
        { id: 2, estado: EstadoReporte.Reportado, categoria_id: 2 },
      ]);
      grupoRepo.count.mockResolvedValue(0);

      await expect(
        service.createGroup({ report_ids: [1, 2], creado_por_usuario_id: 1, categoria_id: 1 }),
      ).resolves.toMatchObject({ reportes_agrupados: 2 });
      expect(reporteRepo.update).toHaveBeenCalledWith(
        [1, 2],
        expect.objectContaining({ categoria_id: 1 }),
      );
    });

    it('pide el triaje final cuando las categorías ciudadanas son distintas', async () => {
      reporteRepo.find.mockResolvedValue([
        { id: 1, estado: EstadoReporte.Reportado, categoria_id: 1 },
        { id: 2, estado: EstadoReporte.Reportado, categoria_id: 2 },
      ]);

      await expect(
        service.createGroup({ report_ids: [1, 2], creado_por_usuario_id: 1 }),
      ).rejects.toThrow('categoría final del triaje');
    });
  });

  describe('updateCase', () => {
    it('permite bitacora sin cambiar estado (HU-05)', async () => {
      grupoRepo.findOne.mockResolvedValue({ id: 1, estado_actual: EstadoCaso.PendienteAsignacion });
      actualizacionRepo.create.mockReturnValue({
        id: 10,
        comentario: 'avance',
        estado_nuevo: null,
      });
      actualizacionRepo.save.mockResolvedValue({
        id: 10,
        comentario: 'avance',
        estado_nuevo: null,
        creado_en: new Date(),
      });

      const result = await service.updateCase({ grupo_id: 1, usuario_id: 2, comentario: 'avance' });

      expect(result.estado_nuevo).toBeNull();
      expect(grupoRepo.save).not.toHaveBeenCalled();
      expect(reporteRepo.update).not.toHaveBeenCalled();
    });

    it('cambia estado del grupo y conserva reportes como aceptados (PendienteAsignacion -> PlanificadoVisita)', async () => {
      grupoRepo.findOne.mockResolvedValue({
        id: 1,
        estado_actual: EstadoCaso.PendienteAsignacion,
      });
      actualizacionRepo.create.mockImplementation((x) => x);
      actualizacionRepo.save.mockImplementation((x) =>
        Promise.resolve({ id: 11, creado_en: new Date(), ...x }),
      );

      await service.updateCase({
        grupo_id: 1,
        usuario_id: 2,
        comentario: 'inicio',
        estado_nuevo: EstadoCaso.PlanificadoVisita,
      });

      expect(grupoRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ estado_actual: EstadoCaso.PlanificadoVisita }),
      );
      expect(reporteRepo.update).toHaveBeenCalledWith(
        { grupo_id: 1 },
        { estado: EstadoReporte.Aceptado },
      );
    });

    it('rechaza estado_nuevo invalido', async () => {
      grupoRepo.findOne.mockResolvedValue({ id: 1, estado_actual: EstadoCaso.PendienteAsignacion });
      actualizacionRepo.create.mockReturnValue({});
      actualizacionRepo.save.mockResolvedValue({});

      await expect(
        service.updateCase({
          grupo_id: 1,
          usuario_id: 2,
          comentario: 'x',
          estado_nuevo: 'NoExiste',
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('updateCase — flujo secuencial obligatorio (trazabilidad)', () => {
    beforeEach(() => {
      actualizacionRepo.create.mockImplementation((x) => x);
      actualizacionRepo.save.mockImplementation((x) =>
        Promise.resolve({ id: 99, creado_en: new Date(), ...x }),
      );
    });

    const transicionesLegales: [EstadoCaso, EstadoCaso][] = [
      [EstadoCaso.PendienteAsignacion, EstadoCaso.PlanificadoVisita],
      [EstadoCaso.PlanificadoVisita, EstadoCaso.ValidacionCampo],
      [EstadoCaso.ValidacionCampo, EstadoCaso.Reencolado],
      [EstadoCaso.ValidacionCampo, EstadoCaso.EnTrabajo],
      [EstadoCaso.ValidacionCampo, EstadoCaso.Derivado],
      [EstadoCaso.ValidacionCampo, EstadoCaso.RechazadoCampo],
      [EstadoCaso.Reencolado, EstadoCaso.PlanificadoVisita],
      [EstadoCaso.EnTrabajo, EstadoCaso.PlanificadoVisita],
      [EstadoCaso.EnTrabajo, EstadoCaso.Finalizado],
    ];

    it.each(transicionesLegales)('permite %s -> %s', async (desde, hasta) => {
      grupoRepo.findOne.mockResolvedValue({ id: 1, estado_actual: desde });

      await expect(
        service.updateCase({ grupo_id: 1, usuario_id: 2, comentario: 'ok', estado_nuevo: hasta }),
      ).resolves.toBeDefined();
      expect(grupoRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ estado_actual: hasta }),
      );
    });

    const transicionesIlegales: [EstadoCaso, EstadoCaso][] = [
      [EstadoCaso.PendienteAsignacion, EstadoCaso.EnTrabajo],
      [EstadoCaso.PlanificadoVisita, EstadoCaso.Finalizado],
      [EstadoCaso.ValidacionCampo, EstadoCaso.Finalizado],
      [EstadoCaso.EnTrabajo, EstadoCaso.ValidacionCampo],
      [EstadoCaso.Derivado, EstadoCaso.PlanificadoVisita],
    ];

    it.each(transicionesIlegales)('rechaza %s -> %s con mensaje claro', async (desde, hasta) => {
      grupoRepo.findOne.mockResolvedValue({ id: 1, estado_actual: desde });

      await expect(
        service.updateCase({ grupo_id: 1, usuario_id: 2, comentario: 'x', estado_nuevo: hasta }),
      ).rejects.toThrow(BadRequestException);
      expect(grupoRepo.save).not.toHaveBeenCalled();
    });

    it('Finalizado es terminal: cualquier estado_nuevo posterior se rechaza', async () => {
      grupoRepo.findOne.mockResolvedValue({ id: 1, estado_actual: EstadoCaso.Finalizado });

      await expect(
        service.updateCase({
          grupo_id: 1,
          usuario_id: 2,
          comentario: 'x',
          estado_nuevo: EstadoCaso.EnTrabajo,
        }),
      ).rejects.toThrow(/estado terminal/i);
    });

    it('persiste estado_anterior en la bitacora al cambiar de estado', async () => {
      grupoRepo.findOne.mockResolvedValue({
        id: 1,
        estado_actual: EstadoCaso.ValidacionCampo,
      });

      await service.updateCase({
        grupo_id: 1,
        usuario_id: 2,
        comentario: 'avanza',
        estado_nuevo: EstadoCaso.EnTrabajo,
      });

      expect(actualizacionRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          estado_anterior: EstadoCaso.ValidacionCampo,
          estado_nuevo: EstadoCaso.EnTrabajo,
        }),
      );
    });

    it('estado_anterior queda null cuando no hay cambio de estado', async () => {
      grupoRepo.findOne.mockResolvedValue({ id: 1, estado_actual: EstadoCaso.PendienteAsignacion });

      await service.updateCase({ grupo_id: 1, usuario_id: 2, comentario: 'solo avance' });

      expect(actualizacionRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ estado_anterior: null, estado_nuevo: null }),
      );
    });
  });

  describe('acceptReport', () => {
    it('vincula automáticamente a un Caso activo equivalente en la misma celda H3', async () => {
      const candidatoQb = makeQb();
      candidatoQb.getOne.mockResolvedValue({ id: 8, codigo_obra: 'O-26-0000008' });
      grupoRepo.createQueryBuilder.mockReturnValue(candidatoQb);
      reporteRepo.findOne.mockResolvedValue({
        id: 1,
        estado: EstadoReporte.Reportado,
        categoria_id: 1,
        h3_res_11: '88abc',
      });
      grupoRepo.findOne.mockResolvedValue({ id: 8, codigo_obra: 'O-26-0000008' });

      const result = await service.acceptReport({ report_id: 1, moderador_id: 9 });

      expect(result.grupo_id).toBe(8);
      expect(grupoRepo.create).not.toHaveBeenCalled();
      expect(reporteRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          grupo_id: 8,
          admitido_por_usuario_id: 9,
          admitido_en: expect.any(Date),
        }),
      );
    });

    it('rechaza aceptar un reporte que no esta en estado Reportado', async () => {
      reporteRepo.findOne.mockResolvedValue({ id: 1, estado: EstadoReporte.Aceptado });
      await expect(service.acceptReport({ report_id: 1, moderador_id: 1 })).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('cambios de estado simultáneos', () => {
    it('rejectReport lee el reporte con bloqueo dentro de una transacción', async () => {
      reporteRepo.findOne.mockResolvedValue({ id: 4, estado: EstadoReporte.Reportado });

      await service.rejectReport({
        report_id: 4,
        moderador_id: 12,
        motivo: 'evidencia_insuficiente',
      });

      expect(reporteRepo.findOne).toHaveBeenCalledWith({
        where: { id: 4 },
        lock: { mode: 'pessimistic_write' },
      });
    });

    it('rejectReport no pisa un reporte que otro moderador acaba de aceptar', async () => {
      reporteRepo.findOne.mockResolvedValue({ id: 4, estado: EstadoReporte.Aceptado, grupo_id: 9 });

      await expect(
        service.rejectReport({ report_id: 4, moderador_id: 12, motivo: 'evidencia_insuficiente' }),
      ).rejects.toThrow(BadRequestException);
      expect(reporteRepo.save).not.toHaveBeenCalled();
    });

    it('updateCase vuelve a validar la transición sobre la fila bloqueada', async () => {
      // Al leer, el caso estaba EnTrabajo; al bloquearlo, otro usuario ya lo
      // había finalizado. El segundo "Finalizado" no debe registrarse.
      grupoRepo.findOne
        .mockResolvedValueOnce({ id: 1, estado_actual: EstadoCaso.EnTrabajo })
        .mockResolvedValueOnce({ id: 1, estado_actual: EstadoCaso.Finalizado });

      await expect(
        service.updateCase({
          grupo_id: 1,
          usuario_id: 2,
          comentario: 'terminado',
          estado_nuevo: EstadoCaso.Finalizado,
        }),
      ).rejects.toThrow(BadRequestException);
      expect(grupoRepo.findOne).toHaveBeenLastCalledWith({
        where: { id: 1 },
        lock: { mode: 'pessimistic_write' },
      });
      expect(actualizacionRepo.save).not.toHaveBeenCalled();
      expect(grupoRepo.save).not.toHaveBeenCalled();
    });
  });

  describe('rechazo y calidad de Backoffice (ISSUE-30)', () => {
    it('exige un motivo estandarizado y deja el descarte digital auditado', async () => {
      const reporte = { id: 4, estado: EstadoReporte.Reportado };
      reporteRepo.findOne.mockResolvedValue(reporte);

      const result = await service.rejectReport({
        report_id: 4,
        moderador_id: 12,
        motivo: 'evidencia_insuficiente',
      });

      expect(result).toEqual(expect.objectContaining({ estado: EstadoReporte.Rechazado }));
      expect(reporteRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          motivo_descarte_digital: 'evidencia_insuficiente',
          descartado_por_usuario_id: 12,
          descartado_en: expect.any(Date),
        }),
      );
    });

    it('calcula la proporción de rechazos de campo por categoría sobre admisiones', async () => {
      const admisionesQb = makeQb([], 10);
      const rechazosQb = makeQb([
        { categoria_id: '7', categoria: 'No existe problema', total: '2' },
      ]);
      reporteRepo.createQueryBuilder
        .mockReturnValueOnce(admisionesQb)
        .mockReturnValueOnce(rechazosQb);

      const resultado = await service.getRejectionQuality('2026-07-01', '2026-07-31');

      expect(resultado.total_admisiones).toBe(10);
      expect(resultado.total_rechazos_campo).toBe(2);
      expect(resultado.proporcion_rechazo).toBe(20);
      expect(resultado.por_categoria[0]).toEqual(
        expect.objectContaining({ categoria: 'No existe problema', proporcion: 20 }),
      );
    });
  });

  describe('resolveRango (filtro de fechas del Dashboard, Sprint 3)', () => {
    it('sin desde ni hasta devuelve null (sin filtro, comportamiento historico)', () => {
      const rango = (
        service as unknown as { resolveRango: (d?: string, h?: string) => unknown }
      ).resolveRango(undefined, undefined);
      expect(rango).toBeNull();
    });

    it('con desde y hasta arma el rango en ISO con horas de inicio/fin de dia', () => {
      const rango = (
        service as unknown as {
          resolveRango: (d?: string, h?: string) => { desde: string; hasta: string };
        }
      ).resolveRango('2026-06-01', '2026-06-30');
      expect(rango.desde).toBe(new Date('2026-06-01T00:00:00.000').toISOString());
      expect(rango.hasta).toBe(new Date('2026-06-30T23:59:59.999').toISOString());
    });

    it('con solo "hasta" usa 2000-01-01 como limite inferior', () => {
      const rango = (
        service as unknown as { resolveRango: (d?: string, h?: string) => { desde: string } }
      ).resolveRango(undefined, '2026-06-30');
      expect(rango.desde).toBe(new Date('2000-01-01T00:00:00.000').toISOString());
    });
  });

  describe('buildInsights (Dashboard DSS — Knowledge-driven, Sprint final)', () => {
    type Kpis = {
      pendientes: number;
      dispositivos_baneados: number;
      tasa_resolucion: number;
      por_categoria: { categoria_id: number; nombre: string; total: number }[];
    };

    function build(kpis: Kpis): DashboardInsight[] {
      return (
        service as unknown as { buildInsights: (k: Kpis) => DashboardInsight[] }
      ).buildInsights(kpis);
    }

    const sano: Kpis = {
      pendientes: 3,
      dispositivos_baneados: 1,
      tasa_resolucion: 90,
      por_categoria: [
        { categoria_id: 1, nombre: 'Bache', total: 3 },
        { categoria_id: 2, nombre: 'Alumbrado', total: 3 },
        { categoria_id: 3, nombre: 'Residuos', total: 3 },
      ],
    };

    it('tasa de resolucion bajo 70% genera alerta con link a casos en trabajo', () => {
      const insights = build({ ...sano, tasa_resolucion: 65 });
      const alerta = insights.find((i) => i.kpi === 'tasa_resolucion');
      expect(alerta?.nivel).toBe('alerta');
      expect(alerta?.link).toBe('/casos?estado=EnTrabajo');
    });

    it('tasa de resolucion en 70% o mas no genera alerta', () => {
      const insights = build({ ...sano, tasa_resolucion: 70 });
      expect(insights.find((i) => i.kpi === 'tasa_resolucion')).toBeUndefined();
    });

    it('backlog de pendientes mayor a 10 genera alerta con link a revisar', () => {
      const insights = build({ ...sano, pendientes: 11 });
      const alerta = insights.find((i) => i.kpi === 'pendientes');
      expect(alerta?.nivel).toBe('alerta');
      expect(alerta?.link).toBe('/revisar');
    });

    it('categoria dominante (>40% del total) genera atencion mencionando su nombre', () => {
      const insights = build({
        ...sano,
        por_categoria: [
          { categoria_id: 1, nombre: 'Bache', total: 9 },
          { categoria_id: 2, nombre: 'Alumbrado', total: 1 },
        ],
      });
      const atencion = insights.find((i) => i.kpi === 'por_categoria');
      expect(atencion?.nivel).toBe('atencion');
      expect(atencion?.mensaje).toContain('Bache');
    });

    it('mas de 5 dispositivos baneados genera atencion con link a usuarios', () => {
      const insights = build({ ...sano, dispositivos_baneados: 6 });
      const atencion = insights.find((i) => i.kpi === 'dispositivos_baneados');
      expect(atencion?.nivel).toBe('atencion');
      expect(atencion?.link).toBe('/usuarios');
    });

    it('sin ninguna regla activada, devuelve exactamente un insight positivo', () => {
      const insights = build(sano);
      expect(insights).toHaveLength(1);
      expect(insights[0].nivel).toBe('positivo');
    });

    it('nunca devuelve mas de 4 insights, ordenados por severidad', () => {
      const insights = build({
        pendientes: 20,
        dispositivos_baneados: 20,
        tasa_resolucion: 10,
        por_categoria: [
          { categoria_id: 1, nombre: 'Bache', total: 9 },
          { categoria_id: 2, nombre: 'Alumbrado', total: 1 },
        ],
      });
      expect(insights.length).toBeLessThanOrEqual(4);
      const niveles = insights.map((i) => i.nivel);
      const primerAtencion = niveles.indexOf('atencion');
      const ultimaAlerta = niveles.lastIndexOf('alerta');
      if (primerAtencion !== -1 && ultimaAlerta !== -1) {
        expect(ultimaAlerta).toBeLessThan(primerAtencion);
      }
    });
  });

  describe('getDashboardKpis', () => {
    it('sin rango, aplica fallback de "ultimos 6 meses" en las 3 agregaciones filtrables', async () => {
      const reportesPorPeriodoQb = makeQb([{ periodo: '2026-06', total: '5' }]);
      const porCategoriaQb = makeQb([{ categoria_id: '1', nombre: 'bache', total: '3' }]);
      const casosPorEstadoQb = makeQb([{ estado: 'Finalizado', total: '2' }]);

      reporteRepo.createQueryBuilder = jest
        .fn()
        .mockImplementationOnce(() => makeQb([], 0)) // pendientes (getDashboard)
        .mockImplementationOnce(() => makeQb([], 0)) // aceptadosHoy (getDashboard)
        .mockImplementationOnce(() => makeQb([], 0)) // reportesActivos (getDashboard)
        .mockImplementationOnce(() => reportesPorPeriodoQb)
        .mockImplementationOnce(() => porCategoriaQb);
      grupoRepo.createQueryBuilder = jest
        .fn()
        .mockImplementationOnce(() => makeQb([], 0)) // casosActivos (getDashboard)
        .mockImplementationOnce(() => casosPorEstadoQb);
      actualizacionRepo.createQueryBuilder = jest.fn().mockImplementationOnce(() => makeQb([], 0)); // finalizadosPorPeriodo

      const result = await service.getDashboardKpis();

      // Sin rango explicito, reportes/categoria caen al fallback de 6 meses
      // (nunca all-time — esa inconsistencia inflaba tasa_resolucion). Casos
      // por estado es distinto: es poblacion "a hoy", no una cohorte, asi que
      // solo aplica un limite superior (<=hasta), nunca uno inferior.
      expect(reportesPorPeriodoQb.where).toHaveBeenCalledWith(
        'r.creado_en >= :desde',
        expect.any(Object),
      );
      expect(porCategoriaQb.andWhere).toHaveBeenCalledWith(
        'r.creado_en >= :desde',
        expect.any(Object),
      );
      expect(casosPorEstadoQb.where).toHaveBeenCalledWith(
        'g.creado_en <= :hasta',
        expect.any(Object),
      );
      expect(result.rango_aplicado).toBeNull();
      expect(result.tasa_resolucion).toBe(100);
      expect(result.insights.length).toBeGreaterThan(0);
    });

    it('incluye reportes_activos (metrica a nivel Reporte, distinta y complementaria a casos_activos/obras)', async () => {
      const reportesActivosQb = makeQb([], 42);
      reporteRepo.createQueryBuilder = jest
        .fn()
        .mockImplementationOnce(() => makeQb([], 0)) // pendientes
        .mockImplementationOnce(() => makeQb([], 0)) // aceptadosHoy
        .mockImplementationOnce(() => reportesActivosQb)
        .mockImplementationOnce(() => makeQb([], 0)) // reportesPorPeriodo
        .mockImplementationOnce(() => makeQb([], 0)); // porCategoria
      grupoRepo.createQueryBuilder = jest
        .fn()
        .mockImplementationOnce(() => makeQb([], 0)) // casosActivos
        .mockImplementationOnce(() => makeQb([], 0)); // casosPorEstado
      actualizacionRepo.createQueryBuilder = jest.fn().mockImplementationOnce(() => makeQb([], 0)); // finalizadosPorPeriodo

      const result = await service.getDashboardKpis();

      expect(result.reportes_activos).toBe(42);
      expect(reportesActivosQb.where).toHaveBeenCalledWith(
        'r.estado NOT IN (:...estadosFinalesR)',
        {
          estadosFinalesR: [EstadoReporte.Rechazado, EstadoReporte.Finalizado],
        },
      );
    });

    it('con desde/hasta, aplica BETWEEN en las 3 agregaciones filtrables y devuelve rango_aplicado', async () => {
      const reportesPorPeriodoQb = makeQb([{ periodo: '2026-06', total: '5' }]);
      const porCategoriaQb = makeQb([{ categoria_id: '1', nombre: 'bache', total: '3' }]);
      const casosPorEstadoQb = makeQb([
        { estado: 'Finalizado', total: '1' },
        { estado: 'Aceptado', total: '1' },
      ]);

      reporteRepo.createQueryBuilder = jest
        .fn()
        .mockImplementationOnce(() => makeQb([], 0)) // pendientes
        .mockImplementationOnce(() => makeQb([], 0)) // aceptadosHoy
        .mockImplementationOnce(() => makeQb([], 0)) // reportesActivos
        .mockImplementationOnce(() => reportesPorPeriodoQb)
        .mockImplementationOnce(() => porCategoriaQb);
      grupoRepo.createQueryBuilder = jest
        .fn()
        .mockImplementationOnce(() => makeQb([], 0)) // casosActivos
        .mockImplementationOnce(() => casosPorEstadoQb);
      actualizacionRepo.createQueryBuilder = jest.fn().mockImplementationOnce(() => makeQb([], 0)); // finalizadosPorPeriodo

      const result = await service.getDashboardKpis('2026-06-01', '2026-06-30');

      expect(reportesPorPeriodoQb.where).toHaveBeenCalledWith(
        'r.creado_en BETWEEN :desde AND :hasta',
        expect.any(Object),
      );
      expect(porCategoriaQb.andWhere).toHaveBeenCalledWith(
        'r.creado_en BETWEEN :desde AND :hasta',
        expect.any(Object),
      );
      expect(casosPorEstadoQb.where).toHaveBeenCalledWith(
        'g.creado_en <= :hasta',
        expect.any(Object),
      );
      expect(result.rango_aplicado).toEqual({ desde: '2026-06-01', hasta: '2026-06-30' });
      expect(result.tasa_resolucion).toBe(50);
    });

    it('casos_por_estado usa poblacion "a hoy" (<=hasta), no cohorte por fecha de creacion: coincide con el ultimo punto del historico', async () => {
      // Bug real reportado: con un rango explicito, casos_por_estado (cohorte
      // BETWEEN) daba un total distinto al ultimo punto de
      // casos_por_estado_historico (poblacion completa <=hasta) — 301 vs 637
      // en datos reales, mismo "estado actual" con dos numeros distintos.
      // Ambas consultas deben usar el mismo criterio: creado antes de un
      // limite superior, sin piso por fecha de creacion.
      reporteRepo.createQueryBuilder = jest
        .fn()
        .mockImplementationOnce(() => makeQb([], 0))
        .mockImplementationOnce(() => makeQb([], 0))
        .mockImplementationOnce(() => makeQb([], 0))
        .mockImplementationOnce(() => makeQb([], 0))
        .mockImplementationOnce(() => makeQb([], 0));
      const casosPorEstadoQb = makeQb([{ estado: 'Finalizado', total: '5' }]);
      grupoRepo.createQueryBuilder = jest
        .fn()
        .mockImplementationOnce(() => makeQb([], 0))
        .mockImplementationOnce(() => casosPorEstadoQb);
      actualizacionRepo.createQueryBuilder = jest.fn().mockImplementationOnce(() => makeQb([], 0)); // finalizadosPorPeriodo

      await service.getDashboardKpis('2026-02-01', '2026-07-02');

      expect(casosPorEstadoQb.where).toHaveBeenCalledWith('g.creado_en <= :hasta', {
        hasta: expect.any(String),
      });
      // Nunca debe agregarse un piso por fecha de creacion (BETWEEN o >=) —
      // esa cohorte es justamente lo que causaba la incoherencia.
      expect(casosPorEstadoQb.andWhere).not.toHaveBeenCalledWith(
        expect.stringContaining('BETWEEN'),
        expect.anything(),
      );
    });
  });

  describe('getCasosPorEstadoHistorico (evolucion del pipeline, Dashboard DSS)', () => {
    it('transforma filas crudas de la consulta SQL en series por dia y estado', async () => {
      grupoRepo.query.mockResolvedValue([
        { dia: '2026-06-01', estado: 'Aceptado', total: '5' },
        { dia: '2026-06-01', estado: 'Finalizado', total: '10' },
        { dia: '2026-06-02', estado: 'Aceptado', total: '4' },
      ]);

      const historico = await (
        service as unknown as {
          getCasosPorEstadoHistorico: (
            d?: string,
            h?: string,
          ) => Promise<{ dia: string; estado: string; total: number }[]>;
        }
      ).getCasosPorEstadoHistorico('2026-06-01', '2026-06-02');

      expect(historico).toEqual([
        { dia: '2026-06-01', estado: 'Aceptado', total: 5 },
        { dia: '2026-06-01', estado: 'Finalizado', total: 10 },
        { dia: '2026-06-02', estado: 'Aceptado', total: 4 },
      ]);
    });

    it('pasa el rango desde/hasta y la granularidad como parametros de la consulta SQL cruda', async () => {
      await (
        service as unknown as {
          getCasosPorEstadoHistorico: (d?: string, h?: string) => Promise<unknown>;
        }
      ).getCasosPorEstadoHistorico('2026-06-01', '2026-06-05');

      expect(grupoRepo.query).toHaveBeenCalledWith(expect.any(String), [
        '2026-06-01',
        '2026-06-05',
        '1 day',
        'YYYY-MM-DD',
        null,
        null,
        null,
        null,
      ]);
    });

    it('sin rango, usa los ultimos 30 dias por defecto', async () => {
      await (
        service as unknown as {
          getCasosPorEstadoHistorico: (d?: string, h?: string) => Promise<unknown>;
        }
      ).getCasosPorEstadoHistorico();

      const [, params] = grupoRepo.query.mock.calls[0] as [string, [string, string, ...unknown[]]];
      const [desde, hasta] = params;
      const dias = Math.round(
        (new Date(hasta).getTime() - new Date(desde).getTime()) / (1000 * 60 * 60 * 24),
      );
      expect(dias).toBe(29);
    });

    it('la consulta reconstruye poblacion (stock), no eventos de transicion (flujo): usa generate_series + LATERAL JOIN sobre grupos_reportes, no GROUP BY sobre actualizaciones_caso.creado_en', async () => {
      await (
        service as unknown as {
          getCasosPorEstadoHistorico: (d?: string, h?: string) => Promise<unknown>;
        }
      ).getCasosPorEstadoHistorico('2026-06-01', '2026-06-05');

      const [sql] = grupoRepo.query.mock.calls[0] as [string, unknown[]];
      expect(sql).toContain('generate_series');
      expect(sql).toContain('LEFT JOIN LATERAL');
      expect(sql).toContain('CROSS JOIN grupos_reportes g');
    });

    it('desempata por id cuando dos actualizaciones del mismo grupo comparten exactamente el mismo creado_en', async () => {
      // Bug real: el seed puede backdatear varias etapas de una misma bitacora
      // al mismo instante (todas clampeadas contra "hoy"). "ORDER BY creado_en
      // DESC" solo no alcanza para elegir la ultima etapa real cuando hay
      // empate — sin un desempate estable, Postgres puede devolver cualquiera
      // de las filas empatadas (ej. "ValidacionEnCampo" en vez de
      // "Finalizado"), aunque los ids reflejan el orden real de insercion.
      await (
        service as unknown as {
          getCasosPorEstadoHistorico: (d?: string, h?: string) => Promise<unknown>;
        }
      ).getCasosPorEstadoHistorico('2026-06-01', '2026-06-05');

      const [sql] = grupoRepo.query.mock.calls[0] as [string, unknown[]];
      expect(sql).toContain('ORDER BY a.creado_en DESC, a.id DESC');
    });

    it('propaga filtros include/exclude de categoria y estado como arrays (o null si no hay filtro)', async () => {
      await (
        service as unknown as {
          getCasosPorEstadoHistorico: (
            d?: string,
            h?: string,
            g?: 'mes' | 'semana' | 'dia',
            catIn?: string[],
            catOut?: string[],
            estIn?: string[],
            estOut?: string[],
          ) => Promise<unknown>;
        }
      ).getCasosPorEstadoHistorico(
        '2026-06-01',
        '2026-06-05',
        'dia',
        ['bache'],
        [],
        ['EnTrabajo', 'ValidacionEnCampo'],
        [],
      );

      expect(grupoRepo.query).toHaveBeenCalledWith(expect.any(String), [
        '2026-06-01',
        '2026-06-05',
        '1 day',
        'YYYY-MM-DD',
        ['bache'],
        null,
        ['EnTrabajo', 'ValidacionEnCampo'],
        null,
      ]);
    });

    it('getDashboardKpis incluye casos_por_estado_historico en la respuesta', async () => {
      reporteRepo.createQueryBuilder = jest
        .fn()
        .mockImplementationOnce(() => makeQb([], 0)) // pendientes (getDashboard)
        .mockImplementationOnce(() => makeQb([], 0)) // aceptadosHoy (getDashboard)
        .mockImplementationOnce(() => makeQb([], 0)) // reportesActivos (getDashboard)
        .mockImplementationOnce(() => makeQb([], 0)) // reportesPorPeriodo
        .mockImplementationOnce(() => makeQb([], 0)); // porCategoria
      grupoRepo.createQueryBuilder = jest
        .fn()
        .mockImplementationOnce(() => makeQb([], 0)) // casosActivos (getDashboard)
        .mockImplementationOnce(() => makeQb([], 0)); // casosPorEstado
      actualizacionRepo.createQueryBuilder = jest.fn().mockImplementationOnce(() => makeQb([], 0)); // finalizadosPorPeriodo
      grupoRepo.query.mockResolvedValue([{ dia: '2026-07-01', estado: 'Aceptado', total: '1' }]);

      const result = await service.getDashboardKpis();

      expect(result.casos_por_estado_historico).toEqual([
        { dia: '2026-07-01', estado: 'Aceptado', total: 1 },
      ]);
    });

    it('incluye "Finalizado" en casos_por_estado_historico para permitir graficar la evolucion acumulada del pipeline completo', async () => {
      reporteRepo.createQueryBuilder = jest
        .fn()
        .mockImplementationOnce(() => makeQb([], 0)) // pendientes
        .mockImplementationOnce(() => makeQb([], 0)) // aceptadosHoy
        .mockImplementationOnce(() => makeQb([], 0)) // reportesActivos
        .mockImplementationOnce(() => makeQb([], 0)) // reportesPorPeriodo
        .mockImplementationOnce(() => makeQb([], 0)); // porCategoria
      grupoRepo.createQueryBuilder = jest
        .fn()
        .mockImplementationOnce(() => makeQb([], 0)) // casosActivos
        .mockImplementationOnce(() => makeQb([], 0)); // casosPorEstado
      const finalizadosPorPeriodoQb = makeQb([{ periodo: '2026-07', total: '327' }]);
      actualizacionRepo.createQueryBuilder = jest
        .fn()
        .mockImplementationOnce(() => finalizadosPorPeriodoQb);
      grupoRepo.query.mockResolvedValue([
        { dia: '2026-07-01', estado: 'Aceptado', total: '5' },
        { dia: '2026-07-01', estado: 'Finalizado', total: '1732' },
        { dia: '2026-07-01', estado: 'EnTrabajo', total: '10' },
      ]);

      const result = await service.getDashboardKpis();

      expect(result.casos_por_estado_historico).toEqual([
        { dia: '2026-07-01', estado: 'Aceptado', total: 5 },
        { dia: '2026-07-01', estado: 'Finalizado', total: 1732 },
        { dia: '2026-07-01', estado: 'EnTrabajo', total: 10 },
      ]);
      expect(result.finalizados_por_periodo).toEqual([{ periodo: '2026-07', total: 327 }]);
      expect(finalizadosPorPeriodoQb.where).toHaveBeenCalledWith('a.estado_nuevo = :finalizado', {
        finalizado: EstadoReporte.Finalizado,
      });
    });
  });

  describe('asignarCuadrilla', () => {
    const GRUPO = { id: 12, codigo_obra: 'O-26-0000012', cuadrilla_id: null };

    it('asigna la cuadrilla y deja el movimiento en la bitacora', async () => {
      grupoRepo.findOne.mockResolvedValue({ ...GRUPO });
      cuadrillaRepo.findOne.mockResolvedValue({ id: 3, nombre: 'Bacheo Norte', activa: true });

      const result = await service.asignarCuadrilla({
        grupo_id: 12,
        cuadrilla_id: 3,
        usuario_id: 1,
      });

      expect(result.cuadrilla_id).toBe(3);
      expect(grupoRepo.save).toHaveBeenCalledWith(expect.objectContaining({ cuadrilla_id: 3 }));
      // El historial de reasignaciones se lee del timeline: no hay tabla aparte.
      expect(actualizacionRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ comentario: 'Cuadrilla asignada: "Bacheo Norte".' }),
      );
    });

    it('registra la reasignacion nombrando la cuadrilla anterior', async () => {
      grupoRepo.findOne.mockResolvedValue({ ...GRUPO, cuadrilla_id: 2 });
      cuadrillaRepo.findOne
        .mockResolvedValueOnce({ id: 2, nombre: 'Bacheo Sur', activa: true }) // anterior
        .mockResolvedValueOnce({ id: 3, nombre: 'Bacheo Norte', activa: true }); // nueva

      await service.asignarCuadrilla({ grupo_id: 12, cuadrilla_id: 3, usuario_id: 1 });

      expect(actualizacionRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          comentario: 'Cuadrilla reasignada: "Bacheo Sur" → "Bacheo Norte".',
        }),
      );
    });

    it('rechaza una cuadrilla dada de baja', async () => {
      grupoRepo.findOne.mockResolvedValue({ ...GRUPO });
      cuadrillaRepo.findOne.mockResolvedValue({ id: 1, nombre: 'Bacheo Este', activa: false });

      await expect(
        service.asignarCuadrilla({ grupo_id: 12, cuadrilla_id: 1, usuario_id: 1 }),
      ).rejects.toThrow(BadRequestException);
      expect(grupoRepo.save).not.toHaveBeenCalled();
    });

    it('cuadrilla_id null desasigna sin romper la bitacora', async () => {
      grupoRepo.findOne.mockResolvedValue({ ...GRUPO, cuadrilla_id: 2 });
      cuadrillaRepo.findOne.mockResolvedValue({ id: 2, nombre: 'Bacheo Sur', activa: true });

      const result = await service.asignarCuadrilla({
        grupo_id: 12,
        cuadrilla_id: null,
        usuario_id: 1,
      });

      expect(result.cuadrilla_id).toBeNull();
      expect(actualizacionRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ comentario: 'Cuadrilla desasignada ("Bacheo Sur").' }),
      );
    });
  });

  describe('listCuadrillas', () => {
    it('resuelve la especialidad y la carga de casos activos de cada cuadrilla', async () => {
      cuadrillaRepo.find.mockResolvedValue([
        { id: 3, nombre: 'Bacheo Norte', especialidad_id: 1, activa: true },
        { id: 10, nombre: 'Apoyo', especialidad_id: null, activa: true },
      ]);
      especialidadRepo.find.mockResolvedValue([
        { id: 1, nombre: 'Bacheo y pavimento', categoria_id: 1 },
      ]);
      grupoRepo.createQueryBuilder = jest
        .fn()
        .mockImplementation(() => makeQb([{ cuadrilla_id: 3, total: '4' }]));

      const result = await service.listCuadrillas(true);

      expect(result).toEqual([
        expect.objectContaining({
          id: 3,
          especialidad_nombre: 'Bacheo y pavimento',
          especialidad_categoria_id: 1,
          casos_activos: 4,
        }),
        expect.objectContaining({
          id: 10,
          especialidad_nombre: null,
          especialidad_categoria_id: null,
          casos_activos: 0,
        }),
      ]);
    });
  });
});
