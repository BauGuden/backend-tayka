import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddSolanaLocalPayments1795839060000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE commerce.grupos_compra ADD COLUMN solana_localnet boolean NOT NULL DEFAULT false;
      ALTER TABLE commerce.participantes_grupo ADD COLUMN billetera_id uuid REFERENCES blockchain.billeteras(id);

      ALTER TABLE finance.medios_pago DROP CONSTRAINT "CHK_72f21a496e91c76c76d5ee36c8";
      ALTER TABLE finance.medios_pago ADD CONSTRAINT "CHK_72f21a496e91c76c76d5ee36c8"
        CHECK (tipo_medio IN ('transferencia_bancaria','qr','token_stellar','prueba_manual','solana_localnet'));
      INSERT INTO blockchain.redes (nombre, frase_red, url_rpc)
        VALUES ('Solana Localnet', 'solana:localnet', 'http://127.0.0.1:8899');
      INSERT INTO finance.medios_pago (codigo, tipo_medio, codigo_moneda, ambiente, nombre_proveedor_servicio)
        VALUES ('solana-localnet', 'solana_localnet', 'SOL', 'prueba', 'Solana Localnet');

      ALTER TABLE finance.reembolsos ADD COLUMN solana_localnet boolean NOT NULL DEFAULT false;
      CREATE UNIQUE INDEX reembolso_solana_por_obligacion ON finance.reembolsos (obligacion_pago_id) WHERE solana_localnet;
      CREATE TABLE blockchain.intentos_solana_local (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        obligacion_id uuid NOT NULL REFERENCES finance.obligaciones_pago(id),
        reembolso_id uuid REFERENCES finance.reembolsos(id),
        estado varchar(16) NOT NULL CHECK (estado IN ('preparado','enviado','confirmado','vencido','fallido')),
        referencia varchar(44) NOT NULL UNIQUE,
        genesis varchar(44) NOT NULL,
        identidad varchar(44) NOT NULL,
        origen varchar(44) NOT NULL,
        destino varchar(44) NOT NULL,
        lamports numeric(20,0) NOT NULL CHECK (lamports BETWEEN 1 AND 18446744073709551615),
        tasa_lamports numeric(20,0) NOT NULL CHECK (tasa_lamports BETWEEN 1 AND 18446744073709551615),
        blockhash varchar(44) NOT NULL,
        altura_limite bigint NOT NULL,
        slot_preparacion bigint NOT NULL,
        vence_en timestamptz NOT NULL,
        anticipado boolean NOT NULL,
        transaccion_sin_firma text NOT NULL,
        transaccion_firmada text,
        firma varchar(88) UNIQUE,
        fuera_de_plazo boolean NOT NULL DEFAULT false,
        motivo text,
        creado_en timestamptz NOT NULL DEFAULT now(),
        CHECK ((firma IS NULL) = (transaccion_firmada IS NULL)),
        CHECK (estado NOT IN ('enviado','confirmado') OR firma IS NOT NULL)
      );
      CREATE UNIQUE INDEX intento_cobro_solana_vigente ON blockchain.intentos_solana_local (obligacion_id)
        WHERE reembolso_id IS NULL AND estado IN ('preparado','enviado','confirmado');
      CREATE UNIQUE INDEX intento_reembolso_solana_vigente ON blockchain.intentos_solana_local (reembolso_id)
        WHERE reembolso_id IS NOT NULL AND estado IN ('enviado','confirmado');
      CREATE INDEX intentos_solana_por_obligacion ON blockchain.intentos_solana_local (obligacion_id, creado_en DESC);
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM blockchain.intentos_solana_local) THEN
          RAISE EXCEPTION 'Hay historial de Solana Localnet. Conserva estas tablas para conciliar los fondos.';
        END IF;
      END $$;
      DROP TABLE blockchain.intentos_solana_local;
      DROP INDEX finance.reembolso_solana_por_obligacion;
      ALTER TABLE finance.reembolsos DROP COLUMN solana_localnet;
      ALTER TABLE commerce.participantes_grupo DROP COLUMN billetera_id;
      ALTER TABLE commerce.grupos_compra DROP COLUMN solana_localnet;
      DELETE FROM blockchain.redes WHERE nombre = 'Solana Localnet';
      DELETE FROM finance.medios_pago WHERE codigo = 'solana-localnet';
      ALTER TABLE finance.medios_pago DROP CONSTRAINT "CHK_72f21a496e91c76c76d5ee36c8";
      ALTER TABLE finance.medios_pago ADD CONSTRAINT "CHK_72f21a496e91c76c76d5ee36c8"
        CHECK (tipo_medio IN ('transferencia_bancaria','qr','token_stellar','prueba_manual'));
    `);
  }
}
