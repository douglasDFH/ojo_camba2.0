import { BadRequestException } from '@nestjs/common';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { MAX_IMAGEN_BYTES } from '@ojo-camba/common';
import { guardarImagenCaso } from './imagen-caso';

const PNG_1x1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

describe('guardarImagenCaso (bitácora y evidencia de campo)', () => {
  let s3: { send: jest.Mock };
  const guardar = (valor?: string | null) =>
    guardarImagenCaso(s3 as unknown as S3Client, 'reportes', 'actualizaciones', valor);
  const subido = () => (s3.send.mock.calls[0][0] as PutObjectCommand).input;

  beforeEach(() => {
    s3 = { send: jest.fn().mockResolvedValue({}) };
  });

  it('sin foto no sube nada', async () => {
    await expect(guardar(undefined)).resolves.toBeNull();
    await expect(guardar('  ')).resolves.toBeNull();
    expect(s3.send).not.toHaveBeenCalled();
  });

  it('sube una foto válida y guarda solo la clave', async () => {
    const clave = await guardar(`data:image/png;base64,${PNG_1x1}`);
    expect(clave).toMatch(/^actualizaciones\/[0-9a-f-]+\.png$/);
    expect(subido()).toMatchObject({ Bucket: 'reportes', Key: clave, ContentType: 'image/png' });
  });

  // Antes el tipo salía del data URL: "data:image/html" se guardaba y servía como image/html.
  it('el tipo sale de los bytes, no de lo que declara el cliente', async () => {
    const clave = await guardar(`data:image/svg+xml;base64,${PNG_1x1}`);
    expect(clave).toMatch(/\.png$/);
    expect(subido().ContentType).toBe('image/png');
  });

  it('rechaza un archivo que no es imagen aunque diga serlo', async () => {
    const html = Buffer.from('<html><script>alert(1)</script></html>').toString('base64');
    await expect(guardar(`data:image/png;base64,${html}`)).rejects.toThrow(BadRequestException);
    expect(s3.send).not.toHaveBeenCalled();
  });

  it('rechaza una foto de más de 5 MB', async () => {
    const grande = Buffer.alloc(MAX_IMAGEN_BYTES + 1, 0xff).toString('base64');
    await expect(guardar(`data:image/jpeg;base64,${grande}`)).rejects.toThrow('máximo es 5 MB');
    expect(s3.send).not.toHaveBeenCalled();
  });

  it('conserva una clave que el servicio ya guardó', async () => {
    await expect(guardar('evidencias/3f1c2b9e.jpg')).resolves.toBe('evidencias/3f1c2b9e.jpg');
    expect(s3.send).not.toHaveBeenCalled();
  });

  it.each([
    'https://sitio-ajeno.example/rastreo.png',
    'javascript:alert(1)',
    '../reportes/otro-objeto.jpg',
    'actualizaciones/../../secreto.jpg',
  ])('rechaza %s', async (valor) => {
    await expect(guardar(valor)).rejects.toThrow(BadRequestException);
    expect(s3.send).not.toHaveBeenCalled();
  });
});
