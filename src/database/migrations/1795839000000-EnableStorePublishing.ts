import type { MigrationInterface, QueryRunner } from 'typeorm';

export class EnableStorePublishing1795839000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE catalog.proveedores
      DROP CONSTRAINT "CHK_3d06321dd040c2dd463b900d1a",
      ADD CONSTRAINT "CHK_3d06321dd040c2dd463b900d1a"
      CHECK (estado IN ('pendiente','registrado','verificado','suspendido','rechazado'))`);
    await queryRunner.query(`ALTER TABLE catalog.archivos_producto
      ADD COLUMN contenido bytea,
      ADD COLUMN tipo_mime varchar(24),
      ADD CONSTRAINT ck_archivo_producto_imagen_alojada CHECK (
        (contenido IS NULL AND tipo_mime IS NULL) OR (
          contenido IS NOT NULL AND octet_length(contenido) BETWEEN 1 AND 2097152
          AND tipo_mime IS NOT NULL AND tipo_mime IN ('image/jpeg','image/png','image/webp') AND tipo_archivo = 'imagen'
        )
      )`);
  }

  down(): Promise<void> {
    return Promise.reject(
      new Error(
        'La reversión automática eliminaría fotos y estados de tiendas.',
      ),
    );
  }
}
