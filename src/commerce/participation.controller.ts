import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { requireFrontendOrigin } from '../identity/identity.controller';
import {
  AccessService,
  sessionCookie,
} from '../identity/services/access.service';
import { ParticipationDto } from './dto/participation.dto';
import { ParticipationService } from './services/participation.service';

@ApiTags('Participaciones')
@ApiCookieAuth(sessionCookie)
@Controller('commerce')
export class ParticipationController {
  constructor(
    private readonly access: AccessService,
    private readonly participation: ParticipationService,
  ) {}

  @Post('grupos/:id/participaciones')
  @ApiOperation({
    summary:
      'Registrar el compromiso en el lote con una billetera verificada, sin cobro',
  })
  async register(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('origin') origin: string | undefined,
    @Headers('cookie') cookies: string | undefined,
    @Body() body: ParticipationDto,
  ) {
    requireFrontendOrigin(origin);
    const session = await this.access.requireSession(cookies);
    return this.participation.register(id, session.usuarioId, body);
  }

  @Get('mi-actividad')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Listar las participaciones de la cuenta autenticada',
  })
  async activity(@Headers('cookie') cookies: string | undefined) {
    const session = await this.access.requireSession(cookies);
    return this.participation.list(session.usuarioId);
  }

  @Get('grupos/:id/mi-participacion')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Consultar la participación privada de la cuenta en un grupo',
  })
  async current(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('cookie') cookies: string | undefined,
  ) {
    const session = await this.access.requireSession(cookies);
    const [participation] = await this.participation.list(
      session.usuarioId,
      id,
    );
    return { participacion: participation ?? null };
  }
}
