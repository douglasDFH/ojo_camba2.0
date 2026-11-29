import { useEffect } from 'react';
import { toast } from 'sonner';
import { contarPendientes, flush } from '../lib/offlineQueue';

const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3000';

/**
 * Envía la cola de reportes hechos sin conexión.
 *
 * Antes solo se enviaba al pasar de "sin conexión" a "con conexión" dentro de
 * la misma visita: si el ciudadano cerraba la app sin red y la reabría ya
 * conectado, o si un envío falló por red sin que el navegador se marcara
 * offline, los reportes quedaban en la cola para siempre. Ahora se intenta al
 * abrir la app y cada vez que vuelve la red.
 */
export function useOfflineWatcher() {
  useEffect(() => {
    const enviarPendientes = async () => {
      const enviados = await flush(API_URL);
      if (enviados > 0) {
        toast.success(
          `${enviados} reporte${enviados !== 1 ? 's' : ''} enviado${enviados !== 1 ? 's' : ''}`,
        );
      }
    };

    const handleOnline = () => {
      toast.dismiss('offline');
      void enviarPendientes();
    };

    const handleOffline = async () => {
      const pendientes = await contarPendientes();
      toast.warning(
        pendientes > 0
          ? `Sin conexion — ${pendientes} pendiente${pendientes !== 1 ? 's' : ''}`
          : 'Sin conexion',
        { id: 'offline', duration: Infinity },
      );
    };

    if (navigator.onLine) void enviarPendientes();
    else void handleOffline();

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      toast.dismiss('offline');
    };
  }, []);
}
