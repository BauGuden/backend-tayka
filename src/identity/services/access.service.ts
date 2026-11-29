import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import { IsNull, MoreThan } from 'typeorm';
import { env } from '../../config';
import { DatabaseService } from '../../geography/services/database.service';
import { Sesion, Usuario } from '../entities';

export const sessionCookie = 'tayka_sesion';
export const googleCookie = 'tayka_oauth';
export const sessionDuration = 7 * 24 * 3600_000;
export const googleDuration = 10 * 60_000;
export const cookieSettings = {
  httpOnly: true,
  sameSite: 'lax' as const,
  secure: env.frontendOrigin.startsWith('https:'),
  path: '/',
};
const digest = (value: string) => createHash('sha256').update(value).digest();
export const secret = () => randomBytes(32).toString('base64url');
const trackingPage = '/actividad';
const base58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const ed25519Prefix = Buffer.from('302a300506032b6570032100', 'hex');

export function safeReturn(value: string | undefined): string {
  return typeof value === 'string' &&
    (value === '/tienda' ||
      /^\/(compras-colectivas|salas)\/[0-9a-f-]{36}$/i.test(value))
    ? value
    : trackingPage;
}

export function readCookie(
  header: string | undefined,
  name: string,
): string | undefined {
  return header
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(name + '='))
    ?.slice(name.length + 1);
}

export function solanaPublicKey(address: string): Buffer {
  let value = 0n;
  for (const character of address) {
    const digit = base58.indexOf(character);
    if (digit < 0) throw new BadRequestException('Dirección Solana inválida.');
    value = value * 58n + BigInt(digit);
  }
  const hex = value ? value.toString(16) : '';
  const bytes = Buffer.concat([
    Buffer.alloc(address.match(/^1*/)?.[0].length ?? 0),
    Buffer.from(hex.length % 2 ? '0' + hex : hex, 'hex'),
  ]);
  if (bytes.length !== 32)
    throw new BadRequestException('Dirección Solana inválida.');
  return bytes;
}

type GoogleProfile = {
  sub: string;
  email: string;
  email_verified?: boolean;
  given_name?: string;
  family_name?: string;
  name?: string;
};
type WalletRow = { direccion: string; verificadaEn: Date };
type WalletSession = Pick<Sesion, 'id' | 'usuarioId'> & {
  vinculoVenceEn?: Date;
};

@Injectable()
export class AccessService {
  constructor(private readonly database: DatabaseService) {}

  get googleAvailable(): boolean {
    return Boolean(
      env.google.clientId && env.google.clientSecret && env.google.redirectUri,
    );
  }

  googleRedirect(state: string, verifier: string): string {
    if (!this.googleAvailable)
      throw new ServiceUnavailableException(
        'El acceso con Google está pendiente de configuración.',
      );
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({
      client_id: env.google.clientId!,
      redirect_uri: env.google.redirectUri!,
      scope: 'openid email profile',
      response_type: 'code',
      state,
      code_challenge: digest(verifier).toString('base64url'),
      code_challenge_method: 'S256',
    }).toString();
    return url.toString();
  }

  async googleSession(code: string, verifier: string): Promise<string> {
    const profile = await this.googleProfile(code, verifier);
    const email = profile.email.toLowerCase().trim();
    const token = secret();
    await this.database.read(Usuario, ({ manager }) =>
      manager.transaction(async (tx) => {
        await tx.query(
          'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
          [`google:${profile.sub}`],
        );
        const users = tx.getRepository(Usuario);
        let user = await users.findOneBy({ googleSubject: profile.sub });
        if (!user) {
          const inserted = await users
            .createQueryBuilder()
            .insert()
            .values({
              googleSubject: profile.sub,
              correoElectronico: email,
              nombres: (
                profile.given_name ||
                profile.name ||
                'Comprador'
              ).slice(0, 100),
              apellidos: (profile.family_name || '').slice(0, 140),
              estado: 'activo',
              correoVerificadoEn: new Date(),
            })
            .orIgnore()
            .returning('id')
            .execute();
          const id = inserted.identifiers[0]?.id as string | undefined;
          if (!id)
            throw new ConflictException('Ya existe una cuenta con ese correo.');
          user = await users.findOneByOrFail({ id });
        }
        if (user.estado !== 'activo' || user.eliminadoEn)
          throw new ForbiddenException('Esta cuenta no está activa.');
        await users.update(user.id, { ultimoAccesoEn: new Date() });
        await tx.insert(Sesion, {
          usuarioId: user.id,
          hashTokenRenovacion: digest(token).toString('hex'),
          venceEn: new Date(Date.now() + sessionDuration),
        });
      }),
    );
    return token;
  }

  private async googleProfile(
    code: string,
    verifier: string,
  ): Promise<GoogleProfile> {
    if (!this.googleAvailable)
      throw new ServiceUnavailableException(
        'El acceso con Google está pendiente de configuración.',
      );
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(8_000),
      body: new URLSearchParams({
        code,
        code_verifier: verifier,
        grant_type: 'authorization_code',
        client_id: env.google.clientId!,
        client_secret: env.google.clientSecret!,
        redirect_uri: env.google.redirectUri!,
      }),
    });
    if (!response.ok)
      throw new UnauthorizedException('Google no validó el acceso.');
    const { access_token } = (await response.json()) as {
      access_token?: string;
    };
    if (!access_token)
      throw new UnauthorizedException('Google no completó el acceso.');
    const information = await fetch(
      'https://openidconnect.googleapis.com/v1/userinfo',
      {
        headers: { authorization: `Bearer ${access_token}` },
        redirect: 'error',
        signal: AbortSignal.timeout(8_000),
      },
    );
    if (!information.ok)
      throw new UnauthorizedException('Google no devolvió la identidad.');
    const profile = (await information.json()) as GoogleProfile;
    if (
      !profile.sub ||
      profile.sub.length > 255 ||
      !profile.email_verified ||
      !profile.email?.trim() ||
      profile.email.length > 254
    ) {
      throw new UnauthorizedException(
        'Google debe verificar el correo de la cuenta.',
      );
    }
    return profile;
  }

  async requireSession(cookieHeader: string | undefined): Promise<Sesion> {
    const token = readCookie(cookieHeader, sessionCookie);
    if (!token || !/^[\w-]{43}$/.test(token))
      throw new UnauthorizedException('Inicia sesión con Google.');
    const session = await this.database.read(Sesion, (sessions) =>
      sessions.findOneBy({
        hashTokenRenovacion: digest(token).toString('hex'),
        revocadoEn: IsNull(),
        venceEn: MoreThan(new Date()),
        usuario: { estado: 'activo', eliminadoEn: IsNull() },
      }),
    );
    if (!session) throw new UnauthorizedException('Tu sesión ha vencido.');
    return session;
  }

  profile(userId: string) {
    return this.database.read(Usuario, async (users) => {
      const usuario = await users.findOneOrFail({
        where: { id: userId },
        select: ['nombres', 'apellidos', 'correoElectronico'],
      });
      const billeteras = await users.query<WalletRow[]>(
        `SELECT b.direccion_publica AS direccion, b.verificado_en AS "verificadaEn"
        FROM blockchain.billeteras b JOIN blockchain.redes r ON r.id = b.red_id
        WHERE b.usuario_id = $1 AND r.nombre = 'Solana Devnet' AND r.esta_habilitado AND b.verificado_en IS NOT NULL
        ORDER BY b.verificado_en DESC`,
        [userId],
      );
      return { usuario, billeteras };
    });
  }

  async logout(cookieHeader: string | undefined) {
    const session = await this.requireSession(cookieHeader).catch(
      (error: unknown) => {
        if (!(error instanceof UnauthorizedException)) throw error;
      },
    );
    if (session)
      await this.database.read(Sesion, (sessions) =>
        sessions.update(session.id, { revocadoEn: new Date() }),
      );
  }

  async startMobile(session: Sesion) {
    const ticket = secret();
    await this.database.read(Sesion, (sessions) =>
      sessions.query(
        `INSERT INTO identity.desafios_billetera
      (sesion_id, ticket_hash, vence_en) VALUES ($1, $2, now() + interval '5 minutes')
      ON CONFLICT (sesion_id) DO UPDATE SET ticket_hash = EXCLUDED.ticket_hash, vence_en = EXCLUDED.vence_en,
        direccion_publica = NULL, mensaje = NULL`,
        [session.id, digest(ticket).toString('hex')],
      ),
    );
    return { ticket };
  }

  async mobileSession(ticket: string): Promise<WalletSession> {
    const [session] = await this.database.read(Sesion, (sessions) =>
      sessions.query<WalletSession[]>(
        `SELECT s.id, s.usuario_id AS "usuarioId", d.vence_en AS "vinculoVenceEn"
        FROM identity.desafios_billetera d JOIN identity.sesiones s ON s.id = d.sesion_id
        JOIN identity.usuarios u ON u.id = s.usuario_id
        WHERE d.ticket_hash = $1 AND d.vence_en > now() AND s.revocado_en IS NULL AND s.vence_en > now()
          AND u.estado = 'activo' AND u.eliminado_en IS NULL`,
        [digest(ticket).toString('hex')],
      ),
    );
    if (!session)
      throw new UnauthorizedException(
        'El enlace de Phantom venció. Vuelve a tu navegador para abrir uno nuevo.',
      );
    return session;
  }

  async challenge(session: WalletSession, address: string, ticket?: string) {
    solanaPublicKey(address);
    const expires = session.vinculoVenceEn ?? new Date(Date.now() + 5 * 60_000);
    const mensaje = [
      'TAYKA — Vincular billetera en Solana Devnet',
      `Origen: ${env.frontendOrigin}`,
      `Billetera: ${address}`,
      `Código: ${secret()}`,
      `Vence: ${expires.toISOString()}`,
      'Esta firma verifica tu billetera y no autoriza un pago.',
    ].join('\n');
    if (ticket) {
      const rows = await this.database.read(Sesion, (sessions) =>
        sessions.query<{ sesion_id: string }[]>(
          `WITH updated AS (
        UPDATE identity.desafios_billetera SET direccion_publica = $2, mensaje = $3
        WHERE sesion_id = $1 AND ticket_hash = $4 AND vence_en > now() RETURNING sesion_id
      ) SELECT sesion_id FROM updated`,
          [session.id, address, mensaje, digest(ticket).toString('hex')],
        ),
      );
      if (!rows.length)
        throw new UnauthorizedException('El enlace de Phantom venció.');
      return { mensaje };
    }
    await this.database.read(Sesion, (sessions) =>
      sessions.query(
        `INSERT INTO identity.desafios_billetera
      (sesion_id, direccion_publica, mensaje, vence_en) VALUES ($1, $2, $3, $4)
      ON CONFLICT (sesion_id) DO UPDATE SET direccion_publica = EXCLUDED.direccion_publica,
        mensaje = EXCLUDED.mensaje, vence_en = EXCLUDED.vence_en, ticket_hash = NULL`,
        [session.id, address, mensaje, expires],
      ),
    );
    return { mensaje };
  }

  async bindWallet(
    session: WalletSession,
    address: string,
    signature: string,
    ticket?: string,
  ) {
    const key = createPublicKey({
      key: Buffer.concat([ed25519Prefix, solanaPublicKey(address)]),
      format: 'der',
      type: 'spki',
    });
    return this.database.read(Sesion, ({ manager }) =>
      manager.transaction(async (tx) => {
        const [challenge] = await tx.query<{ mensaje: string }[]>(
          `SELECT d.mensaje FROM identity.desafios_billetera d
        JOIN identity.sesiones s ON s.id = d.sesion_id JOIN identity.usuarios u ON u.id = s.usuario_id
        WHERE d.sesion_id = $1 AND d.direccion_publica = $2 AND d.vence_en > now()
          AND d.ticket_hash IS NOT DISTINCT FROM $3 AND s.revocado_en IS NULL AND s.vence_en > now()
          AND u.estado = 'activo' AND u.eliminado_en IS NULL FOR UPDATE OF d`,
          [session.id, address, ticket ? digest(ticket).toString('hex') : null],
        );
        if (
          !challenge ||
          !verify(
            null,
            Buffer.from(challenge.mensaje),
            key,
            Buffer.from(signature, 'base64url'),
          )
        ) {
          throw new UnauthorizedException(
            'La firma de la billetera no es válida o venció.',
          );
        }
        const [row] = await tx.query<WalletRow[]>(
          `INSERT INTO blockchain.billeteras (red_id, usuario_id, direccion_publica, verificado_en)
        SELECT id, $1, $2, now() FROM blockchain.redes WHERE nombre = 'Solana Devnet' AND esta_habilitado
        ON CONFLICT (red_id, direccion_publica) DO UPDATE SET verificado_en = EXCLUDED.verificado_en
        WHERE billeteras.usuario_id = EXCLUDED.usuario_id
        RETURNING direccion_publica AS direccion, verificado_en AS "verificadaEn"`,
          [session.usuarioId, address],
        );
        if (!row)
          throw new ConflictException(
            'No se pudo vincular esta billetera a tu cuenta.',
          );
        await tx.query(
          'DELETE FROM identity.desafios_billetera WHERE sesion_id = $1',
          [session.id],
        );
        return row;
      }),
    );
  }
}
