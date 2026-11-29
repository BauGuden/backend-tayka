import { Module } from '@nestjs/common';
import { GeographyModule } from '../geography/geography.module';
import { IdentityService } from './services/identity.service';
import { AccessService } from './services/access.service';
import { IdentityController } from './identity.controller';

@Module({
  imports: [GeographyModule],
  controllers: [IdentityController],
  providers: [IdentityService, AccessService],
  exports: [AccessService],
})
export class IdentityModule {}
