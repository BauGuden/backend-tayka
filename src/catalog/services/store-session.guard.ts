import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
} from '@nestjs/common';
import type { Request } from 'express';
import { requireFrontendOrigin } from '../../identity/identity.controller';
import { AccessService } from '../../identity/services/access.service';

export type StoreRequest = Request & { taykaUserId: string };

@Injectable()
export class StoreSessionGuard implements CanActivate {
  constructor(private readonly access: AccessService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<StoreRequest>();
    if (request.method === 'POST')
      requireFrontendOrigin(request.headers.origin);
    request.taykaUserId = (
      await this.access.requireSession(request.headers.cookie)
    ).usuarioId;
    return true;
  }
}
