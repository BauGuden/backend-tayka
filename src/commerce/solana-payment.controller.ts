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
import {
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiCookieAuth,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import { requireFrontendOrigin } from '../identity/identity.controller';
import {
  AccessService,
  sessionCookie,
} from '../identity/services/access.service';
import {
  PreparedSolanaPaymentDto,
  PrepareSolanaPaymentDto,
  SolanaPaymentStatusDto,
  SubmitSolanaPaymentDto,
} from './dto/solana-payment.dto';
import { SolanaPurchaseService } from './services/solana-purchase.service';

@ApiTags('Pagos Solana Localnet')
@ApiCookieAuth(sessionCookie)
@Controller('commerce/grupos/:id/mi-pago')
export class SolanaPaymentController {
  constructor(
    private readonly access: AccessService,
    private readonly payments: SolanaPurchaseService,
  ) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Consultar el pago y reembolso de mi participación',
  })
  @ApiOkResponse({ type: SolanaPaymentStatusDto })
  async status(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('cookie') cookie: string | undefined,
  ) {
    const session = await this.access.requireSession(cookie);
    return this.payments.status(id, session.usuarioId);
  }

  @Post('preparar')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Preparar o recuperar el cobro de prueba pendiente de firma',
    description:
      'Autoriza el mensaje de una transferencia Localnet con emisor, destinatario, importe, referencia y vigencia fijados por TAYKA.',
  })
  @ApiCreatedResponse({ type: PreparedSolanaPaymentDto })
  @ApiConflictResponse({
    description:
      'El lote, la billetera o el estado del pago impiden preparar el cobro.',
  })
  @ApiServiceUnavailableResponse({
    description:
      'Localnet está deshabilitado, mal configurado, inaccesible o el ledger cambió.',
  })
  async prepare(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('cookie') cookie: string | undefined,
    @Headers('origin') origin: string | undefined,
    @Body() body: PrepareSolanaPaymentDto,
  ) {
    requireFrontendOrigin(origin);
    const session = await this.access.requireSession(cookie);
    return this.payments.prepare(id, session.usuarioId, body.direccion);
  }

  @Post('enviar')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Registrar la firma y enviar la transacción a Localnet',
    description:
      'Los reintentos del mismo intento deben usar exactamente los mismos bytes. La respuesta Enviado indica que la firma quedó registrada y se conciliará de forma asíncrona.',
  })
  @ApiCreatedResponse({ type: SolanaPaymentStatusDto })
  @ApiServiceUnavailableResponse({
    description: 'El ledger original ya no está disponible.',
  })
  async submit(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('cookie') cookie: string | undefined,
    @Headers('origin') origin: string | undefined,
    @Body() body: SubmitSolanaPaymentDto,
  ) {
    requireFrontendOrigin(origin);
    const session = await this.access.requireSession(cookie);
    return this.payments.submit(
      id,
      session.usuarioId,
      body.intentoId,
      body.transaccion,
    );
  }

  @Post('conciliar')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Conciliar pagos, cierre y reembolsos del lote',
    description:
      'Aplica las mismas reglas que la tarea automática. Acredita transacciones finalized, resuelve envíos en tránsito y solo cierra el lote al cumplir los mínimos pagados o vencer el plazo.',
  })
  @ApiCreatedResponse({ type: SolanaPaymentStatusDto })
  async reconcile(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('cookie') cookie: string | undefined,
    @Headers('origin') origin: string | undefined,
  ) {
    requireFrontendOrigin(origin);
    const session = await this.access.requireSession(cookie);
    return this.payments.reconcile(id, session.usuarioId);
  }
}
