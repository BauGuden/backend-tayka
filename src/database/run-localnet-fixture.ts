import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { getAddressFromPublicKey } from '@solana/kit';
import { linkLocalWallet, localApi } from '../blockchain/run-localnet-payment';
import { loadLocalKeypair } from '../blockchain/services/solana-local.service';
import { env } from '../config';
import source from './data-source';
import { MarketplaceSeeder } from './seeds/marketplace.seeder';

const seededId = (value: number) =>
  `a7a0d002-0000-4000-8000-${String(value).padStart(12, '0')}`;

export function requireTestDatabase() {
  if (
    env.nodeEnv !== 'test' ||
    !env.solanaPayments.enabled ||
    !['localhost', '127.0.0.1', '::1'].includes(env.database.host)
  )
    throw new Error(
      'Usa NODE_ENV=test, SOLANA_PAYMENTS_ENABLED=true y una base PostgreSQL local de prueba.',
    );
}

export type LocalnetFixture = {
  success: string;
  refund: string;
  destination: string;
  buyerA: { token: string; direccion: string; keypairPath: string };
  buyerB: { token: string; direccion: string; keypairPath: string };
};

async function main() {
  requireTestDatabase();
  const [pathA, pathB, manifestPath] = process.argv.slice(2);
  if (!pathA || !pathB || !manifestPath)
    throw new Error(
      'Uso: pnpm seed:localnet <comprador-a.json> <comprador-b.json> <fixture.json>',
    );
  const paths = [resolve(pathA), resolve(pathB)];
  const keypairs = await Promise.all(paths.map(loadLocalKeypair));
  const addresses = await Promise.all(
    keypairs.map(({ publicKey }) => getAddressFromPublicKey(publicKey)),
  );
  if (
    addresses[0] === addresses[1] ||
    addresses.includes(
      env.solanaPayments.treasuryAddress as (typeof addresses)[number],
    )
  )
    throw new Error(
      'Usa dos compradores distintos y otra dirección para la tesorería.',
    );
  try {
    await source.initialize();
    await new MarketplaceSeeder().run(source);
    const fixture = await source.transaction(
      async (tx): Promise<LocalnetFixture> => {
        const buyers = [] as LocalnetFixture['buyerA'][];
        for (const [index, direccion] of addresses.entries()) {
          const email = `localnet-${direccion.toLowerCase()}@example.invalid`;
          const [account] = await tx.query<{ id: string }[]>(
            `
          INSERT INTO identity.usuarios (correo_electronico, nombres, apellidos, estado)
          VALUES ($1, $2, 'Localnet', 'activo')
          ON CONFLICT (lower(correo_electronico)) WHERE eliminado_en IS NULL
          DO UPDATE SET correo_electronico = EXCLUDED.correo_electronico
          RETURNING id
        `,
            [email, index === 0 ? 'Compradora A' : 'Comprador B'],
          );
          const token = randomBytes(32).toString('base64url');
          await tx.query(
            `
          INSERT INTO identity.sesiones (usuario_id, hash_token_renovacion, vence_en)
          VALUES ($1, $2, now() + interval '8 hours')
        `,
            [account.id, createHash('sha256').update(token).digest('hex')],
          );
          buyers.push({ token, direccion, keypairPath: paths[index] });
        }
        const success = randomUUID();
        const refund = randomUUID();
        for (const id of [success, refund]) {
          await tx.query(
            `
          INSERT INTO commerce.grupos_compra (id, oferta_id, version_oferta_id, abierto_por, codigo_grupo,
            cantidad_minima_fijada, minimo_compradores_fijado, precio_fijado, abierto_en, plazo_adhesion)
          SELECT $1::uuid, oferta_id, version_oferta_id, abierto_por, 'LC-TEST-' || left($1::uuid::text, 12),
            4, 2, precio_fijado, now() - interval '1 minute', now() + interval '2 hours'
          FROM commerce.grupos_compra WHERE id = $2
        `,
            [id, seededId(127)],
          );
        }
        return {
          success,
          refund,
          destination: seededId(124),
          buyerA: buyers[0],
          buyerB: buyers[1],
        };
      },
    );
    for (const [index, buyer] of [fixture.buyerA, fixture.buyerB].entries()) {
      await linkLocalWallet(localApi(buyer.token), keypairs[index]);
    }
    await writeFile(resolve(manifestPath), JSON.stringify(fixture, null, 2), {
      mode: 0o600,
      flag: 'wx',
    });
    console.log(
      `Lote para completar ${fixture.success}\nLote para vencer ${fixture.refund}\nSesiones de prueba guardadas en ${resolve(manifestPath)}`,
    );
  } finally {
    if (source.isInitialized) await source.destroy();
  }
}

if (require.main === module) {
  void main().catch((error: unknown) => {
    console.error(
      error instanceof Error
        ? error.message
        : 'No se pudo crear la prueba Localnet.',
    );
    process.exitCode = 1;
  });
}
