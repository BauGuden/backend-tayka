import { Module } from '@nestjs/common';
import { GeographyModule } from '../geography/geography.module';
import { BlockchainService } from './services/blockchain.service';
import { BlockchainController } from './blockchain.controller';

import { SolanaLocalService } from './services/solana-local.service';

@Module({
  imports: [GeographyModule],
  controllers: [BlockchainController],
  providers: [BlockchainService, SolanaLocalService],
  exports: [SolanaLocalService],
})
export class BlockchainModule {}
