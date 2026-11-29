import { io, type Socket } from 'socket.io-client';
import { getToken } from './auth';
import { renovarSesion } from './sesion';

// socket.io comparte el mismo host/puerto que la API HTTP (gateway-principal).
const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3000';

let socket: Socket | null = null;

/** Singleton del socket.io-client conectado al gateway-principal. */
export function getSocket(): Socket {
  if (!socket) {
    socket = io(API_URL, {
      transports: ['websocket'],
      // Función: en cada (re)conexión se manda el token vigente, no el del arranque.
      auth: (cb) => cb({ token: getToken() }),
      autoConnect: true,
      reconnection: true,
    });
    const actual = socket;
    // El gateway desconecta con auth:error si el token venció. socket.io no
    // reintenta tras una desconexión hecha por el servidor, así que se renueva
    // la sesión y se reconecta a mano. Un solo intento por token: auth:error
    // también llega si la cuenta no tiene rol de gestión, y ahí renovar no
    // sirve y entraría en un bucle de refrescos.
    let tokenYaIntentado: string | null = null;
    actual.on('auth:error', async () => {
      const token = getToken();
      if (!token || token === tokenYaIntentado) return;
      tokenYaIntentado = token;
      if (await renovarSesion(API_URL, token)) actual.connect();
    });
  }
  return socket;
}

export function disconnectSocket() {
  if (socket) {
    socket.disconnect();
    socket = null;
  }
}
