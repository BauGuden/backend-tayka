import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddGoogleIdentityAndWalletChallenges1795838940000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE identity.usuarios ADD COLUMN google_subject varchar(255)`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX unico_usuario_google ON identity.usuarios (google_subject) WHERE google_subject IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS unico_usuario_correo_vigente ON identity.usuarios (lower(correo_electronico)) WHERE eliminado_en IS NULL`,
    );
    await queryRunner.query(`CREATE TABLE identity.desafios_billetera (
      sesion_id uuid PRIMARY KEY REFERENCES identity.sesiones(id) ON DELETE CASCADE,
      direccion_publica varchar(100),
      mensaje text,
      ticket_hash text UNIQUE,
      vence_en timestamptz NOT NULL
    )`);
    await queryRunner.query(`INSERT INTO blockchain.redes (nombre, frase_red, url_rpc)
      VALUES ('Solana Devnet', 'solana:devnet', 'https://api.devnet.solana.com') ON CONFLICT (nombre) DO NOTHING`);
  }

  down(): Promise<void> {
    return Promise.reject(
      new Error(
        'La reversión automática eliminaría identidades vinculadas y desafíos activos.',
      ),
    );
  }
}
