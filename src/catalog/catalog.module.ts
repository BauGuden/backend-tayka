import { Module } from '@nestjs/common';
import { GeographyModule } from '../geography/geography.module';
import { CatalogService } from './services/catalog.service';
import { CatalogController } from './catalog.controller';
import { IdentityModule } from '../identity/identity.module';
import { StoreController } from './store.controller';
import { StoreService } from './services/store.service';
import { StoreSessionGuard } from './services/store-session.guard';

@Module({
  imports: [GeographyModule, IdentityModule],
  controllers: [CatalogController, StoreController],
  providers: [CatalogService, StoreService, StoreSessionGuard],
})
export class CatalogModule {}
