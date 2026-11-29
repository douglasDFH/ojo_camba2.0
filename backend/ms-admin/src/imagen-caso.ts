import { BadRequestException } from '@nestjs/common';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { decodificarImagen, esDataUrlImagen, ImagenInvalidaError } from '@ojo-camba/common';
import * as crypto from 'crypto';

export type CarpetaImagenCaso = 'actualizaciones' | 'evidencias';

/** Clave que este servicio ya guardó en el bucket (p. ej. al confirmar una propuesta). */
const CLAVE_PROPIA = /^(actualizaciones|evidencias)\/[\w-]+\.(jpg|png|webp)$/;

/**
 * Guarda la foto de la bitácora o de la evidencia de campo y devuelve su clave
 * en S3.
 *
 * - data URL: se valida por sus bytes reales (JPEG, PNG o WebP, máximo 5 MB),
 *   igual que la foto del reporte ciudadano, y se sube con el tipo detectado.
 * - Clave propia del bucket: se conserva (la evidencia de una propuesta pasa a
 *   la bitácora al confirmarse).
 * - Cualquier otra cosa se rechaza: una URL externa se mostraría tal cual en
 *   los frontends (`<img src>`), y una ruta arbitraria apuntaría a otro objeto.
 */
export async function guardarImagenCaso(
  s3: S3Client,
  bucket: string,
  carpeta: CarpetaImagenCaso,
  valor?: string | null,
): Promise<string | null> {
  const texto = valor?.trim();
  if (!texto) return null;

  if (!esDataUrlImagen(texto)) {
    if (CLAVE_PROPIA.test(texto)) return texto;
    throw new BadRequestException(
      'La foto debe enviarse desde la cámara como imagen (data:image/...;base64,...).',
    );
  }

  let imagen;
  try {
    imagen = decodificarImagen(texto);
  } catch (error) {
    if (error instanceof ImagenInvalidaError) throw new BadRequestException(error.message);
    throw error;
  }

  const key = `${carpeta}/${crypto.randomUUID()}.${imagen.ext}`;
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: imagen.buffer,
      ContentType: imagen.contentType,
    }),
  );
  return key;
}
