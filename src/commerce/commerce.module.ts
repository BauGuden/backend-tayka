import { Module } from '@nestjs/common';
import { GeographyModule } from '../geography/geography.module';
import { CommerceService } from './services/commerce.service';
import { CommerceController } from './commerce.controller';
import { IdentityModule } from '../identity/identity.module';
import { ParticipationController } from './participation.controller';
import { ParticipationService } from './services/participation.service';

@Module({
  imports: [GeographyModule, IdentityModule],
  controllers: [CommerceController, ParticipationController],
  providers: [CommerceService, ParticipationService],
})
export class CommerceModule {}
