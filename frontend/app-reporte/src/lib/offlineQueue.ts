import { authHeaders } from './api';
import { getToken } from './auth';
import { renovarSesion } from './sesion';

/**
 * Cola de reportes hechos sin conexión, en IndexedDB.
 *
 * Antes vivía en localStorage, que tiene unos 5 MB: con pocas fotos
 * setItem fallaba y el reporte se perdía sin aviso. IndexedDB admite cientos
 * de MB y guarda cada reporte por separado.
 */

export interface ReportePendiente {
  device_id: string;
  lat: number;
  lng: number;
  categoria_id: number;
  gravedad: string;
  imagen_base64: string;
  createdAt: number;
}

const BASE = 'ojo-camba';
const ALMACEN = 'reportes-pendientes';
/** Clave de la cola anterior; se migra a IndexedDB y se borra. */
const CLAVE_LOCALSTORAGE = 'ojo_camba_offline_queue';

let conexion: Promise<IDBDatabase> | null = null;

function abrir(): Promise<IDBDatabase> {
  conexion ??= new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('Este navegador no permite guardar reportes sin conexión.'));
      return;
    }
    const peticion = indexedDB.open(BASE, 1);
    peticion.onupgradeneeded = () => {
      peticion.result.createObjectStore(ALMACEN, { autoIncrement: true });
    };
    peticion.onsuccess = () => resolve(peticion.result);
    peticion.onerror = () => reject(peticion.error);
  }).then(async (db) => {
    await migrarDesdeLocalStorage(db);
    return db;
  });
  // Si falla, el próximo intento vuelve a abrir en vez de quedar con el error.
  conexion.catch(() => (conexion = null));
  return conexion;
}

/** Ejecuta una operación en una transacción y espera a que se confirme. */
function transaccion<T>(
  db: IDBDatabase,
  modo: IDBTransactionMode,
  operar: (almacen: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(ALMACEN, modo);
    const peticion = operar(tx.objectStore(ALMACEN));
    tx.oncomplete = () => resolve(peticion.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

async function migrarDesdeLocalStorage(db: IDBDatabase) {
  const crudo = localStorage.getItem(CLAVE_LOCALSTORAGE);
  if (!crudo) return;
  let anteriores: ReportePendiente[] = [];
  try {
    anteriores = JSON.parse(crudo);
  } catch {
    anteriores = [];
  }
  for (const reporte of anteriores) {
    await transaccion(db, 'readwrite', (almacen) => almacen.add(reporte));
  }
  // Se borra solo después de copiar todo: si algo falla, se reintenta luego.
  localStorage.removeItem(CLAVE_LOCALSTORAGE);
}

/** Guarda el reporte. Rechaza si no se pudo: el llamador debe avisar. */
export async function enqueue(reporte: Omit<ReportePendiente, 'createdAt'>): Promise<void> {
  const db = await abrir();
  // La foto ya llega comprimida desde la cámara (lib/imagen.ts).
  await transaccion(db, 'readwrite', (almacen) =>
    almacen.add({ ...reporte, createdAt: Date.now() }),
  );
}

export async function contarPendientes(): Promise<number> {
  try {
    const db = await abrir();
    return await transaccion(db, 'readonly', (almacen) => almacen.count());
  } catch {
    return 0;
  }
}

async function pendientesConClave(db: IDBDatabase) {
  const [claves, reportes] = await Promise.all([
    transaccion(db, 'readonly', (almacen) => almacen.getAllKeys()),
    transaccion(db, 'readonly', (almacen) => almacen.getAll() as IDBRequest<ReportePendiente[]>),
  ]);
  return claves.map((clave, i) => ({ clave, reporte: reportes[i] }));
}

let envioEnCurso: Promise<number> | null = null;

/**
 * Envía los reportes pendientes, del más antiguo al más nuevo. Si ya hay un
 * envío en curso devuelve ese mismo: dos envíos simultáneos mandarían el
 * mismo reporte dos veces. Devuelve cuántos se enviaron.
 */
export function flush(baseUrl: string): Promise<number> {
  envioEnCurso ??= enviarPendientes(baseUrl).finally(() => {
    envioEnCurso = null;
  });
  return envioEnCurso;
}

async function enviarPendientes(baseUrl: string): Promise<number> {
  let db: IDBDatabase;
  try {
    db = await abrir();
  } catch {
    return 0;
  }

  let enviados = 0;
  for (const { clave, reporte } of await pendientesConClave(db)) {
    let res: Response;
    try {
      res = await enviar(baseUrl, reporte);
    } catch {
      break; // Sin red: se reintenta en la próxima conexión.
    }
    const definitivo =
      res.ok || (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429);
    // Rechazo definitivo (fuera del área, dispositivo bloqueado, foto inválida):
    // reintentar no lo arregla y bloquearía la cola para siempre.
    if (definitivo) await transaccion(db, 'readwrite', (almacen) => almacen.delete(clave));
    if (res.ok) enviados++;
  }
  return enviados;
}

async function enviar(baseUrl: string, reporte: ReportePendiente): Promise<Response> {
  const intentar = (anonimo = false) =>
    fetch(`${baseUrl}/reportes`, {
      method: 'POST',
      // El autor sale del token vigente al enviar, nunca de lo guardado.
      headers: anonimo ? { 'Content-Type': 'application/json' } : authHeaders(),
      body: JSON.stringify(reporte),
    });

  const tokenUsado = getToken();
  const res = await intentar();
  if (res.status !== 401) return res;
  // Sesión vencida: se renueva y, si no se puede, se envía como anónimo. Un 401
  // nunca debe borrar el reporte: vale más que su autoría.
  const renovada = tokenUsado ? await renovarSesion(baseUrl, tokenUsado) : false;
  return intentar(!renovada);
}
