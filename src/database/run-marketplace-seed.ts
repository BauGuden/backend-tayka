import { runSeeders } from 'typeorm-extension';
import { env } from '../config';
import dataSource from './data-source';
import { MarketplaceSeeder } from './seeds/marketplace.seeder';

async function run() {
  if (env.nodeEnv === 'production')
    throw new Error(
      'La semilla de TAYKA requiere una base de desarrollo o pruebas.',
    );
  await dataSource.initialize();
  try {
    await runSeeders(dataSource, {
      seeds: [MarketplaceSeeder],
      seedTracking: false,
    });
  } finally {
    await dataSource.destroy();
  }
}

void run().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
