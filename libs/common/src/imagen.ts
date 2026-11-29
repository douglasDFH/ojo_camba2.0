/**
 * Validación de las fotos que llegan como data URL (reportes ciudadanos,
 * bitácora y evidencia de campo). Es una función pura: cada microservicio
 * convierte ImagenInvalidaError en su propia respuesta 400.
 */

/** Tamaño máximo de la foto ya decodificada. */
export const MAX_IMAGEN_BYTES = 5 * 1024 * 1024;

export class ImagenInvalidaError extends Error {}

export interface ImagenDecodificada {
  buffer: Buffer;
  ext: 'jpg' | 'png' | 'webp';
  contentType: 'image/jpeg' | 'image/png' | 'image/webp';
}

const FIRMAS: {
  ext: ImagenDecodificada['ext'];
  contentType: ImagenDecodificada['contentType'];
  coincide: (b: Buffer) => boolean;
}[] = [
  {
    ext: 'jpg',
    contentType: 'image/jpeg',
    coincide: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  },
  {
    ext: 'png',
    contentType: 'image/png',
    coincide: (b) =>
      b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  },
  {
    ext: 'webp',
    contentType: 'image/webp',
    coincide: (b) =>
      b.subarray(0, 4).toString('ascii') === 'RIFF' &&
      b.subarray(8, 12).toString('ascii') === 'WEBP',
  },
];

const DATA_URL_IMAGEN = /^data:image\/[\w.+-]+;base64,(.+)$/;

export function esDataUrlImagen(valor: string): boolean {
  return valor.startsWith('data:image/');
}

/**
 * Decodifica la foto y decide su tipo por los bytes reales del archivo, no por
 * lo que declara el cliente: así no se guarda en el bucket algo que no es una
 * imagen ni se sirve con un Content-Type inventado.
 */
export function decodificarImagen(dataUrl: string): ImagenDecodificada {
  const match = dataUrl.match(DATA_URL_IMAGEN);
  if (!match) {
    throw new ImagenInvalidaError(
      'Formato de imagen invalido. Se espera data:image/...;base64,...',
    );
  }
  const buffer = Buffer.from(match[1], 'base64');
  if (buffer.length === 0) throw new ImagenInvalidaError('La imagen está vacía.');
  if (buffer.length > MAX_IMAGEN_BYTES) {
    throw new ImagenInvalidaError(
      `La imagen pesa ${(buffer.length / 1024 / 1024).toFixed(1)} MB; el máximo es 5 MB.`,
    );
  }
  const tipo = FIRMAS.find((firma) => firma.coincide(buffer));
  if (!tipo) throw new ImagenInvalidaError('El archivo no es una imagen JPEG, PNG ni WebP.');
  return { buffer, ext: tipo.ext, contentType: tipo.contentType };
}
