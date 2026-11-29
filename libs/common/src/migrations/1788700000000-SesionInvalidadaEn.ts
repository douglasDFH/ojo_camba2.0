import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Cerrar sesión solo revocaba el refresh token: el access token seguía siendo
 * válido hasta vencer. Con esta marca, ms-auth rechaza los access tokens
 * emitidos antes del último cierre de sesión de la cuenta.
 *
 * Nula = la cuenta nunca cerró sesión; no invalida ningún token existente.
 */
export class SesionInvalidadaEn1788700000000 implements MigrationInterface {
  name = 'SesionInvalidadaEn1788700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "usuarios" ADD COLUMN IF NOT EXISTS "sesion_invalidada_en" TIMESTAMP WITH TIME ZONE`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "usuarios" DROP COLUMN IF EXISTS "sesion_invalidada_en"`);
  }
}
