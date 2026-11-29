import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  HttpException,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { env } from '../config';
import {
  MobileChallengeDto,
  MobileProofDto,
  WalletAddressDto,
  WalletProofDto,
} from './dto/wallet-proof.dto';
import {
  AccessService,
  cookieSettings,
  googleCookie,
  googleDuration,
  readCookie,
  safeReturn,
  secret,
  sessionCookie,
  sessionDuration,
} from './services/access.service';

export function requireFrontendOrigin(origin: string | undefined) {
  if (origin !== env.frontendOrigin)
    throw new ForbiddenException('Origen de la solicitud inválido.');
}

@ApiTags('Cuenta')
@Controller('auth')
export class IdentityController {
  constructor(private readonly access: AccessService) {}

  @Get('disponibilidad')
  @ApiOperation({
    summary: 'Disponibilidad del registro y el acceso con Google',
  })
  availability() {
    return {
      google: this.access.googleAvailable,
      pago: env.solanaPayments.enabled,
    };
  }

  @Get('google')
  @ApiOperation({ summary: 'Iniciar el registro o acceso mediante Google' })
  startGoogle(
    @Query('volver') next: string | undefined,
    @Res() response: Response,
  ) {
    const state = secret();
    const verifier = secret();
    const redirect = this.access.googleRedirect(state, verifier);
    const cookie = [
      state,
      verifier,
      Buffer.from(safeReturn(next)).toString('base64url'),
    ].join('.');
    response.setHeader('Cache-Control', 'no-store');
    response
      .cookie(googleCookie, cookie, {
        ...cookieSettings,
        maxAge: googleDuration,
      })
      .redirect(redirect);
  }

  @Get('google/callback')
  @ApiOperation({ summary: 'Completar el acceso y crear una sesión de TAYKA' })
  async finishGoogle(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Headers('cookie') cookies: string | undefined,
    @Res() response: Response,
  ) {
    const [expected, verifier, encoded] =
      readCookie(cookies, googleCookie)?.split('.') ?? [];
    const returnPath = safeReturn(
      encoded ? Buffer.from(encoded, 'base64url').toString() : undefined,
    );
    const target = new URL(returnPath, env.frontendOrigin);
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.clearCookie(googleCookie, cookieSettings);
    if (
      typeof code !== 'string' ||
      !code ||
      typeof state !== 'string' ||
      !expected ||
      !verifier ||
      Buffer.byteLength(state) !== Buffer.byteLength(expected) ||
      !timingSafeEqual(Buffer.from(state), Buffer.from(expected))
    ) {
      target.searchParams.set('acceso', 'cancelado');
      return response.redirect(target.toString());
    }
    try {
      const session = await this.access.googleSession(code, verifier);
      response.cookie(sessionCookie, session, {
        ...cookieSettings,
        maxAge: sessionDuration,
      });
    } catch (error) {
      const status = error instanceof HttpException ? error.getStatus() : 500;
      target.searchParams.set(
        'acceso',
        status === 409 ? 'correo-existente' : 'error',
      );
    }
    return response.redirect(target.toString());
  }

  @Get('sesion')
  @ApiCookieAuth(sessionCookie)
  async current(
    @Headers('cookie') cookies: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    response.setHeader('Cache-Control', 'private, no-store');
    const session = await this.access.requireSession(cookies);
    return this.access.profile(session.usuarioId);
  }

  @Post('salir')
  @HttpCode(204)
  @ApiCookieAuth(sessionCookie)
  async logout(
    @Headers('origin') origin: string | undefined,
    @Headers('cookie') cookies: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    requireFrontendOrigin(origin);
    await this.access.logout(cookies);
    response.clearCookie(sessionCookie, cookieSettings);
  }

  @Post('solana/challenge')
  @ApiCookieAuth(sessionCookie)
  @ApiOperation({
    summary: 'Emitir un desafío de un solo uso para una billetera de Solana',
  })
  async challenge(
    @Headers('origin') origin: string | undefined,
    @Headers('cookie') cookies: string | undefined,
    @Body() body: WalletAddressDto,
  ) {
    requireFrontendOrigin(origin);
    return this.access.challenge(
      await this.access.requireSession(cookies),
      body.direccion,
    );
  }

  @Post('solana/verify')
  @ApiCookieAuth(sessionCookie)
  @ApiOperation({
    summary: 'Verificar la firma y vincular la dirección a la cuenta',
  })
  async verify(
    @Headers('origin') origin: string | undefined,
    @Headers('cookie') cookies: string | undefined,
    @Body() body: WalletProofDto,
  ) {
    requireFrontendOrigin(origin);
    return this.access.bindWallet(
      await this.access.requireSession(cookies),
      body.direccion,
      body.firma,
    );
  }

  @Post('solana/mobile')
  @ApiCookieAuth(sessionCookie)
  @ApiOperation({
    summary: 'Abrir una vinculación temporal en el navegador móvil de Phantom',
  })
  async startMobile(
    @Headers('origin') origin: string | undefined,
    @Headers('cookie') cookies: string | undefined,
  ) {
    requireFrontendOrigin(origin);
    return this.access.startMobile(await this.access.requireSession(cookies));
  }

  @Post('solana/mobile/challenge')
  @ApiOperation({
    summary: 'Emitir un desafío desde la sesión temporal de Phantom móvil',
  })
  async mobileChallenge(
    @Headers('origin') origin: string | undefined,
    @Body() body: MobileChallengeDto,
  ) {
    requireFrontendOrigin(origin);
    return this.access.challenge(
      await this.access.mobileSession(body.ticket),
      body.direccion,
      body.ticket,
    );
  }

  @Post('solana/mobile/verify')
  @ApiOperation({
    summary: 'Vincular la billetera móvil y consumir el enlace temporal',
  })
  async mobileVerify(
    @Headers('origin') origin: string | undefined,
    @Body() body: MobileProofDto,
  ) {
    requireFrontendOrigin(origin);
    return this.access.bindWallet(
      await this.access.mobileSession(body.ticket),
      body.direccion,
      body.firma,
      body.ticket,
    );
  }
}
