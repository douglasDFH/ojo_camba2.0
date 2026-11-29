import { S3Client } from '@aws-sdk/client-s3';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import {
  ConfiguracionOperativa,
  CuadrillaMiembro,
  DerivacionCaso,
  ActualizacionCaso,
  EstadoCaso,
  GrupoReporte,
  PropuestaVisita,
  Reporte,
  UsuarioRol,
  VisitaCaso,
} from '@ojo-camba/common';
import { OperacionService, UMBRALES_OPERATIVOS } from './operacion.service';

function repoMock() {
  return {
    find: jest.fn().mockResolvedValue([]),
    findOne: jest.fn(),
    create: jest.fn((value) => value),
    save: jest.fn((value) => Promise.resolve({ id: 1, ...value })),
    update: jest.fn(),
    findAndCount: jest.fn(),
    count: jest.fn().mockResolvedValue(0),
    createQueryBuilder: jest.fn(),
  };
}

describe('OperacionService', () => {
  let service: OperacionService;
  let configRepo: ReturnType<typeof repoMock>;
  let reporteRepo: ReturnType<typeof repoMock>;
  let derivacionRepo: ReturnType<typeof repoMock>;
  let miembroRepo: ReturnType<typeof repoMock>;
  let actualizacionRepo: ReturnType<typeof repoMock>;
  let usuarioRolRepo: ReturnType<typeof repoMock>;
  let visitaRepo: ReturnType<typeof repoMock>;
  let grupoRepo: ReturnType<typeof repoMock>;
  let propuestaRepo: ReturnType<typeof repoMock>;
  let usuarioRepo: ReturnType<typeof repoMock>;

  beforeEach(async () => {
    configRepo = repoMock();
    reporteRepo = repoMock();
    derivacionRepo = repoMock();
    miembroRepo = repoMock();
    actualizacionRepo = repoMock();
    usuarioRolRepo = repoMock();
    visitaRepo = repoMock();
    grupoRepo = repoMock();
    propuestaRepo = repoMock();
    usuarioRepo = repoMock();
    // El servicio llega a la tabla de usuarios por el manager de usuario_roles.
    Object.assign(usuarioRolRepo, { manager: { getRepository: () => usuarioRepo } });
    const modulo = await Test.createTestingModule({
      providers: [
        OperacionService,
        { provide: getRepositoryToken(CuadrillaMiembro), useValue: miembroRepo },
        { provide: getRepositoryToken(ConfiguracionOperativa), useValue: configRepo },
        { provide: getRepositoryToken(DerivacionCaso), useValue: derivacionRepo },
        { provide: getRepositoryToken(GrupoReporte), useValue: grupoRepo },
        { provide: getRepositoryToken(Reporte), useValue: reporteRepo },
        { provide: getRepositoryToken(ActualizacionCaso), useValue: actualizacionRepo },
        { provide: getRepositoryToken(UsuarioRol), useValue: usuarioRolRepo },
        { provide: getRepositoryToken(VisitaCaso), useValue: visitaRepo },
        { provide: getRepositoryToken(PropuestaVisita), useValue: propuestaRepo },
      ],
    }).compile();
    service = modulo.get(OperacionService);
  });

  it('alerta desde 8 y bloquea la asignación que superaría 10 reportes abiertos', async () => {
    configRepo.find.mockResolvedValue([
      { clave: UMBRALES_OPERATIVOS.CARGA_ALERTA, valor: 8 },
      { clave: UMBRALES_OPERATIVOS.CARGA_MAXIMA, valor: 10 },
    ]);
    const qb: Record<string, jest.Mock> = {};
    for (const method of ['innerJoin', 'where', 'andWhere']) qb[method] = jest.fn(() => qb);
    qb.getCount = jest.fn().mockResolvedValue(8);
    reporteRepo.createQueryBuilder.mockReturnValue(qb);
    reporteRepo.count.mockResolvedValue(3);

    await expect(service.validarCapacidad(4, 19)).resolves.toEqual(
      expect.objectContaining({
        reportes_abiertos: 8,
        reportes_entrantes: 3,
        proyeccion: 11,
        alerta_preventiva: true,
        admite_asignacion: false,
      }),
    );
  });

  it('persiste una derivación con evidencia y el técnico responsable autenticado', async () => {
    jest.spyOn(service, 'verificarAsignacionTecnica').mockResolvedValue({
      grupo: { id: 7 } as GrupoReporte,
      miembro: { es_responsable: true } as CuadrillaMiembro,
    });

    await service.registrarDerivacion({
      grupo_id: 7,
      entidad_destino: 'CRE',
      motivo: 'Cable de media tensión expuesto',
      evidencia_url: 'actualizaciones/evidencia.jpg',
      usuario_id: 3,
    });

    expect(derivacionRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        grupo_id: 7,
        entidad_destino: 'CRE',
        confirmado_por_usuario_id: 3,
      }),
    );
  });

  describe('registrarDerivacion (POST /operacion/tecnico/groups/:id/derivaciones)', () => {
    const derivacion = {
      grupo_id: 7,
      entidad_destino: 'CRE',
      motivo: 'Cable de media tensión expuesto',
      usuario_id: 3,
    };

    beforeEach(() => {
      grupoRepo.findOne.mockResolvedValue({ id: 7, cuadrilla_id: 2 });
      miembroRepo.findOne.mockResolvedValue({ usuario_id: 3, es_responsable: true });
    });

    it('solo el responsable de la cuadrilla asignada puede derivar', async () => {
      miembroRepo.findOne.mockResolvedValue({ usuario_id: 3, es_responsable: false });
      await expect(
        service.registrarDerivacion({ ...derivacion, evidencia_url: 'evidencias/a.jpg' }),
      ).rejects.toThrow('no tiene permiso');
      expect(derivacionRepo.save).not.toHaveBeenCalled();
    });

    it('sube la foto de evidencia validada y guarda solo la clave', async () => {
      const s3 = jest.spyOn(S3Client.prototype, 'send').mockResolvedValue({} as never);

      await service.registrarDerivacion({
        ...derivacion,
        evidencia_url: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==',
      });

      expect(s3).toHaveBeenCalledTimes(1);
      expect(derivacionRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ evidencia_url: expect.stringMatching(/^evidencias\/.+\.jpg$/) }),
      );
      s3.mockRestore();
    });

    it('rechaza una evidencia que no es foto ni clave propia', async () => {
      await expect(
        service.registrarDerivacion({
          ...derivacion,
          evidencia_url: 'https://sitio-ajeno.example/foto.png',
        }),
      ).rejects.toThrow('La foto debe enviarse desde la cámara');
      expect(derivacionRepo.save).not.toHaveBeenCalled();
    });

    it('responde 400 y no 500 si entidad o motivo no son texto', async () => {
      await expect(
        service.registrarDerivacion({
          ...derivacion,
          entidad_destino: 42 as unknown as string,
          evidencia_url: 'evidencias/a.jpg',
        }),
      ).rejects.toThrow('requiere entidad, motivo y evidencia');
    });
  });

  it('no expone trabajos a un técnico sin membresía de cuadrilla', async () => {
    miembroRepo.find.mockResolvedValue([]);
    await expect(service.gruposDelTecnico(99)).resolves.toEqual({
      data: [],
      total: 0,
      page: 1,
      limit: 20,
    });
  });

  it('Mis obras solo devuelve visitas abiertas asignadas al técnico solicitado', async () => {
    visitaRepo.findAndCount.mockResolvedValue([
      [{ id: 8, grupo_id: 14, tecnico_id: 9, fecha_planificada: '2026-08-01' }],
      1,
    ]);
    grupoRepo.find.mockResolvedValue([{ id: 14, codigo_obra: 'O-26-0000014' }]);

    const resultado = await service.visitasDelTecnico(9, 1, 20);

    expect(visitaRepo.findAndCount).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ tecnico_id: 9 }),
      }),
    );
    expect(resultado.data).toEqual([
      expect.objectContaining({ caso: expect.objectContaining({ codigo_obra: 'O-26-0000014' }) }),
    ]);
  });

  it('no permite agregar a una cuadrilla a una persona sin el rol tecnico', async () => {
    usuarioRolRepo.find.mockResolvedValue([{ rol: { nombre: 'ciudadano' } }]);

    await expect(service.asignarMiembro(1, 9)).rejects.toThrow('debe tener el rol tecnico');
  });

  it('el responsable asigna una visita a un técnico de su propia cuadrilla y queda trazabilidad', async () => {
    visitaRepo.findOne.mockResolvedValue({
      id: 8,
      grupo_id: 14,
      cuadrilla_id: 3,
      cerrada_en: null,
    });
    miembroRepo.findOne
      .mockResolvedValueOnce({ cuadrilla_id: 3, usuario_id: 4, es_responsable: true })
      .mockResolvedValueOnce({ cuadrilla_id: 3, usuario_id: 9, es_responsable: false });

    await service.asignarVisitaTecnico({
      visita_id: 8,
      responsable_id: 4,
      tecnico_id: 9,
      fecha_planificada: '2026-08-01',
      orden_ruta: 2,
    });

    expect(visitaRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ tecnico_id: 9, orden_ruta: 2 }),
    );
    expect(actualizacionRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ grupo_id: 14, usuario_id: 4 }),
    );
  });

  it('impide que el responsable distribuya una visita de otra cuadrilla', async () => {
    visitaRepo.findOne.mockResolvedValue({
      id: 8,
      grupo_id: 14,
      cuadrilla_id: 3,
      cerrada_en: null,
    });
    miembroRepo.findOne.mockResolvedValue(null);

    await expect(
      service.asignarVisitaTecnico({
        visita_id: 8,
        responsable_id: 4,
        tecnico_id: 9,
        fecha_planificada: '2026-08-01',
        orden_ruta: 1,
      }),
    ).rejects.toThrow('Solo el responsable de esta cuadrilla');
  });

  it('solo permite registrar llegada al técnico asignado a la visita', async () => {
    visitaRepo.findOne.mockResolvedValue({
      id: 8,
      grupo_id: 14,
      cuadrilla_id: 3,
      tecnico_id: 9,
      cerrada_en: null,
    });

    await expect(
      service.registrarLlegada({ visita_id: 8, tecnico_id: 10, lat: -17.78, lng: -63.18 }),
    ).rejects.toThrow('Solo el técnico asignado');
  });

  it('devuelve la obra con la agrupación completa de reportes al técnico asignado', async () => {
    visitaRepo.findOne.mockResolvedValue({ id: 8, grupo_id: 14, cuadrilla_id: 3, tecnico_id: 9 });
    grupoRepo.findOne.mockResolvedValue({ id: 14, codigo_obra: 'O-26-0000014' });
    reporteRepo.find.mockResolvedValue([{ id: 101 }, { id: 102 }, { id: 103 }]);

    await expect(service.detalleVisitaParaTecnico(8, 9)).resolves.toEqual(
      expect.objectContaining({
        visita: expect.objectContaining({ id: 8 }),
        caso: expect.objectContaining({ codigo_obra: 'O-26-0000014' }),
        agrupacion: expect.objectContaining({ total_reportes: 3 }),
      }),
    );
  });

  it('el técnico asignado propone finalización con evidencia, sin cerrar el Caso por sí mismo', async () => {
    visitaRepo.findOne.mockResolvedValue({
      id: 8,
      grupo_id: 14,
      cuadrilla_id: 3,
      tecnico_id: 9,
      llegada_en: new Date(),
      cerrada_en: null,
    });
    propuestaRepo.save.mockImplementation((value) => Promise.resolve({ id: 25, ...value }));

    const propuesta = await service.proponerResultadoVisita({
      visita_id: 8,
      tecnico_id: 9,
      estado_propuesto: EstadoCaso.Finalizado,
      comentario: 'Se repuso la tapa y se aseguró el perímetro.',
      evidencia_url: 'actualizaciones/final.jpg',
    });

    expect(propuesta).toEqual(expect.objectContaining({ decision: 'Pendiente' }));
    expect(grupoRepo.save).not.toHaveBeenCalled();
  });

  it('rechaza una propuesta terminal sin evidencia', async () => {
    visitaRepo.findOne.mockResolvedValue({
      id: 8,
      grupo_id: 14,
      cuadrilla_id: 3,
      tecnico_id: 9,
      llegada_en: new Date(),
      cerrada_en: null,
    });

    await expect(
      service.proponerResultadoVisita({
        visita_id: 8,
        tecnico_id: 9,
        estado_propuesto: EstadoCaso.Finalizado,
        comentario: 'Trabajo realizado.',
      }),
    ).rejects.toThrow('requiere evidencia');
  });

  it('aplica EnTrabajo como resultado no terminal sin enviarlo a confirmación', async () => {
    visitaRepo.findOne.mockResolvedValue({
      id: 8,
      grupo_id: 14,
      cuadrilla_id: 3,
      tecnico_id: 9,
      llegada_en: new Date(),
      cerrada_en: null,
    });
    grupoRepo.findOne.mockResolvedValue({ id: 14, estado_actual: EstadoCaso.ValidacionCampo });

    await expect(
      service.proponerResultadoVisita({
        visita_id: 8,
        tecnico_id: 9,
        estado_propuesto: EstadoCaso.EnTrabajo,
        comentario: 'Se requiere material para completar el bacheo.',
      }),
    ).resolves.toEqual({ requiere_confirmacion: false, estado_actual: EstadoCaso.EnTrabajo });
    expect(propuestaRepo.save).not.toHaveBeenCalled();
    expect(grupoRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ estado_actual: EstadoCaso.EnTrabajo }),
    );
    // Seguimiento de obra: nueva visita abierta para el mismo técnico.
    expect(visitaRepo.save).toHaveBeenLastCalledWith(
      expect.objectContaining({ grupo_id: 14, cuadrilla_id: 3, tecnico_id: 9, cerrada_en: null }),
    );
  });

  it('solo Coordinación confirma RechazadoCampo y deja categoría para el indicador de calidad', async () => {
    propuestaRepo.findOne.mockResolvedValue({
      id: 22,
      visita_id: 8,
      estado_propuesto: EstadoCaso.RechazadoCampo,
      categoria_rechazo_id: 4,
      decision: 'Pendiente',
    });
    visitaRepo.findOne.mockResolvedValue({
      id: 8,
      grupo_id: 14,
      cuadrilla_id: 3,
      cerrada_en: null,
    });
    grupoRepo.findOne.mockResolvedValue({ id: 14, estado_actual: EstadoCaso.ValidacionCampo });
    usuarioRolRepo.find.mockResolvedValue([{ rol: { nombre: 'coordinador_operativo' } }]);

    await service.confirmarPropuestaVisita({ propuesta_id: 22, usuario_id: 5 });

    expect(grupoRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        estado_actual: EstadoCaso.RechazadoCampo,
        categoria_rechazo_campo_id: 4,
        rechazado_campo_por_usuario_id: 5,
        rechazado_campo_en: expect.any(Date),
      }),
    );
  });

  it('el responsable ve solamente visitas abiertas de su propia cuadrilla', async () => {
    miembroRepo.find.mockResolvedValue([{ cuadrilla_id: 3, usuario_id: 4, es_responsable: true }]);
    visitaRepo.findAndCount.mockResolvedValue([
      [{ id: 8, grupo_id: 14, cuadrilla_id: 3, tecnico_id: null, cerrada_en: null }],
      1,
    ]);
    grupoRepo.find.mockResolvedValue([{ id: 14, codigo_obra: 'O-26-0000014' }]);

    await expect(service.visitasDeCuadrillaResponsable(4)).resolves.toEqual(
      expect.objectContaining({
        total: 1,
        data: [expect.objectContaining({ caso: expect.objectContaining({ id: 14 }) })],
      }),
    );
  });
  describe('flujo de campo (issue #2)', () => {
    const visitaAbierta = (extra: Record<string, unknown> = {}) => ({
      id: 8,
      grupo_id: 14,
      cuadrilla_id: 3,
      tecnico_id: 9,
      llegada_en: null,
      cerrada_en: null,
      ...extra,
    });

    it('la llegada pasa el caso de PlanificadoVisita a ValidacionCampo y lo deja en la bitácora', async () => {
      visitaRepo.findOne.mockResolvedValue(visitaAbierta());
      grupoRepo.findOne.mockResolvedValue({ id: 14, estado_actual: EstadoCaso.PlanificadoVisita });

      await service.registrarLlegada({ visita_id: 8, tecnico_id: 9, lat: -17.78, lng: -63.18 });

      expect(grupoRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ estado_actual: EstadoCaso.ValidacionCampo }),
      );
      expect(actualizacionRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          estado_anterior: EstadoCaso.PlanificadoVisita,
          estado_nuevo: EstadoCaso.ValidacionCampo,
        }),
      );
    });

    it('la llegada a una visita de seguimiento no cambia un caso EnTrabajo', async () => {
      visitaRepo.findOne.mockResolvedValue(visitaAbierta());
      grupoRepo.findOne.mockResolvedValue({ id: 14, estado_actual: EstadoCaso.EnTrabajo });

      await service.registrarLlegada({ visita_id: 8, tecnico_id: 9, lat: -17.78, lng: -63.18 });

      expect(grupoRepo.save).not.toHaveBeenCalled();
    });

    it('no registra dos veces la llegada de la misma visita', async () => {
      visitaRepo.findOne.mockResolvedValue(visitaAbierta({ llegada_en: new Date() }));

      await expect(
        service.registrarLlegada({ visita_id: 8, tecnico_id: 9, lat: -17.78, lng: -63.18 }),
      ).rejects.toThrow('ya está registrada');
    });

    it('no acepta un resultado antes de registrar la llegada', async () => {
      visitaRepo.findOne.mockResolvedValue(visitaAbierta());

      await expect(
        service.proponerResultadoVisita({
          visita_id: 8,
          tecnico_id: 9,
          estado_propuesto: EstadoCaso.EnTrabajo,
          comentario: 'Falta material.',
        }),
      ).rejects.toThrow('Registra la llegada');
    });

    it('no acepta una segunda propuesta mientras otra espera decisión', async () => {
      visitaRepo.findOne.mockResolvedValue(visitaAbierta({ llegada_en: new Date() }));
      propuestaRepo.findOne.mockResolvedValue({ id: 30, decision: 'Pendiente' });

      await expect(
        service.proponerResultadoVisita({
          visita_id: 8,
          tecnico_id: 9,
          estado_propuesto: EstadoCaso.Finalizado,
          comentario: 'Listo.',
          evidencia_url: 'evidencias/a.jpg',
        }),
      ).rejects.toThrow('esperando decisión');
    });

    it('Reencolado devuelve el caso a la bandeja del responsable con una visita sin técnico', async () => {
      visitaRepo.findOne.mockResolvedValue(visitaAbierta({ llegada_en: new Date() }));
      grupoRepo.findOne.mockResolvedValue({ id: 14, estado_actual: EstadoCaso.ValidacionCampo });

      await service.proponerResultadoVisita({
        visita_id: 8,
        tecnico_id: 9,
        estado_propuesto: EstadoCaso.Reencolado,
        comentario: 'Zona inundada, no se puede trabajar hoy.',
      });

      expect(visitaRepo.save).toHaveBeenLastCalledWith(
        expect.objectContaining({ grupo_id: 14, tecnico_id: null, cerrada_en: null }),
      );
    });

    it('al repartir la visita de un caso reencolado, el caso vuelve a PlanificadoVisita', async () => {
      visitaRepo.findOne.mockResolvedValue(visitaAbierta({ tecnico_id: null }));
      miembroRepo.findOne
        .mockResolvedValueOnce({ usuario_id: 4, es_responsable: true })
        .mockResolvedValueOnce({ usuario_id: 9, es_responsable: false });
      grupoRepo.findOne.mockResolvedValue({ id: 14, estado_actual: EstadoCaso.Reencolado });

      await service.asignarVisitaTecnico({
        visita_id: 8,
        responsable_id: 4,
        tecnico_id: 9,
        fecha_planificada: '2026-11-20',
        orden_ruta: 1,
      });

      expect(grupoRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ estado_actual: EstadoCaso.PlanificadoVisita }),
      );
    });

    it('sube la foto de evidencia a S3 y guarda solo la clave', async () => {
      const s3 = jest.spyOn(S3Client.prototype, 'send').mockResolvedValue({} as never);
      visitaRepo.findOne.mockResolvedValue(visitaAbierta({ llegada_en: new Date() }));
      propuestaRepo.findOne.mockResolvedValue(null);

      await service.proponerResultadoVisita({
        visita_id: 8,
        tecnico_id: 9,
        estado_propuesto: EstadoCaso.Finalizado,
        comentario: 'Bache reparado.',
        // Cabecera JPEG real (FF D8 FF E0 ... JFIF): la evidencia se valida por sus bytes.
        evidencia_url: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==',
      });

      expect(s3).toHaveBeenCalledTimes(1);
      expect(propuestaRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ evidencia_url: expect.stringMatching(/^evidencias\/.+\.jpg$/) }),
      );
      s3.mockRestore();
    });

    it('el responsable descarta una propuesta con motivo y la visita sigue abierta', async () => {
      propuestaRepo.findOne.mockResolvedValue({
        id: 25,
        visita_id: 8,
        estado_propuesto: EstadoCaso.Finalizado,
        decision: 'Pendiente',
      });
      visitaRepo.findOne.mockResolvedValue(visitaAbierta({ llegada_en: new Date() }));
      miembroRepo.findOne.mockResolvedValue({ usuario_id: 4, es_responsable: true });

      await service.descartarPropuestaVisita({
        propuesta_id: 25,
        usuario_id: 4,
        motivo_decision: 'La foto no muestra la tapa colocada.',
      });

      expect(propuestaRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ decision: 'Descartada', decidido_por_usuario_id: 4 }),
      );
      expect(visitaRepo.save).not.toHaveBeenCalled();
      expect(grupoRepo.save).not.toHaveBeenCalled();
    });

    it('descartar exige un motivo', async () => {
      await expect(
        service.descartarPropuestaVisita({ propuesta_id: 25, usuario_id: 4, motivo_decision: ' ' }),
      ).rejects.toThrow('por qué se descarta');
    });

    it('un técnico que no es responsable no puede descartar la propuesta', async () => {
      propuestaRepo.findOne.mockResolvedValue({
        id: 25,
        visita_id: 8,
        estado_propuesto: EstadoCaso.Finalizado,
        decision: 'Pendiente',
      });
      visitaRepo.findOne.mockResolvedValue(visitaAbierta({ llegada_en: new Date() }));
      miembroRepo.findOne.mockResolvedValue({ usuario_id: 9, es_responsable: false });

      await expect(
        service.descartarPropuestaVisita({
          propuesta_id: 25,
          usuario_id: 9,
          motivo_decision: 'No me gusta.',
        }),
      ).rejects.toThrow('Solo el responsable');
    });

    it('el responsable ve las propuestas pendientes de sus cuadrillas con el nombre del técnico', async () => {
      miembroRepo.find.mockResolvedValue([
        { cuadrilla_id: 3, usuario_id: 4, es_responsable: true },
      ]);
      visitaRepo.find
        .mockResolvedValueOnce([{ id: 8, grupo_id: 14, cuadrilla_id: 3 }])
        .mockResolvedValueOnce([{ id: 8, grupo_id: 14, cuadrilla_id: 3 }]);
      propuestaRepo.find.mockResolvedValue([
        { id: 25, visita_id: 8, propuesto_por_usuario_id: 9, estado_propuesto: 'Finalizado' },
      ]);
      grupoRepo.find.mockResolvedValue([{ id: 14, codigo_obra: 'O-26-0000014' }]);
      usuarioRepo.find.mockResolvedValue([{ id: 9, nombre: 'Técnico Demo Uno' }]);

      await expect(
        service.propuestasPendientes({ usuario_id: 4, alcance: 'cuadrilla' }),
      ).resolves.toEqual([
        expect.objectContaining({
          id: 25,
          tecnico_nombre: 'Técnico Demo Uno',
          caso: expect.objectContaining({ codigo_obra: 'O-26-0000014' }),
        }),
      ]);
    });

    it('la bandeja de reparto incluye a los miembros de la cuadrilla con su nombre', async () => {
      miembroRepo.find
        .mockResolvedValueOnce([{ cuadrilla_id: 3, usuario_id: 4, es_responsable: true }])
        .mockResolvedValueOnce([
          { cuadrilla_id: 3, usuario_id: 4, es_responsable: true },
          { cuadrilla_id: 3, usuario_id: 9, es_responsable: false },
        ]);
      visitaRepo.findAndCount.mockResolvedValue([[], 0]);
      usuarioRepo.find.mockResolvedValue([
        { id: 4, nombre: 'Responsable' },
        { id: 9, nombre: 'Técnico Demo Uno' },
      ]);

      const bandeja = await service.visitasDeCuadrillaResponsable(4);

      expect(bandeja.miembros).toEqual([
        expect.objectContaining({ usuario_id: 4, nombre: 'Responsable', es_responsable: true }),
        expect.objectContaining({ usuario_id: 9, nombre: 'Técnico Demo Uno' }),
      ]);
    });
  });
});
