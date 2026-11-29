import { Module } from '@nestjs/common';
import { GeographyModule } from '../geography/geography.module';
import { CommerceService } from './services/commerce.service';
import { CommerceController } from './commerce.controller';
import { IdentityModule } from '../identity/identity.module';
import { ParticipationController } from './participation.controller';
import { ParticipationService } from './services/participation.service';

import { BlockchainModule } from '../blockchain/blockchain.module';
import { SolanaPaymentController } from './solana-payment.controller';
import { SolanaPurchaseService } from './services/solana-purchase.service';
import { SolanaSettlementService } from './services/solana-settlement.service';

@Module({
  imports: [GeographyModule, IdentityModule, BlockchainModule],
  controllers: [
    CommerceController,
    ParticipationController,
    SolanaPaymentController,
  ],
  providers: [
    CommerceService,
    ParticipationService,
    SolanaPurchaseService,
    SolanaSettlementService,
  ],
})
export class CommerceModule {}
