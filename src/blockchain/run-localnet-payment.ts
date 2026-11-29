import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import {
  getAddressFromPublicKey,
  getBase64EncodedWireTransaction,
  getTransactionDecoder,
  signBytes,
  signTransaction,
} from '@solana/kit';
import { env } from '../config';
import { sessionCookie } from '../identity/services/access.service';
import type {
  PreparedSolanaPaymentDto,
  SolanaPaymentStatusDto,
} from '../commerce/dto/solana-payment.dto';
import {
  buildTransfer,
  isLocalHttp,
  loadLocalKeypair,
} from './services/solana-local.service';

export function localApi(token: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token))
    throw new Error('El valor de la sesión de TAYKA es inválido.');
  const base = new URL(
    process.env.TAYKA_API_URL ??
      `http://localhost:${env.port}/${env.apiPrefix}/`,
  );
  if (!isLocalHttp(base))
    throw new Error('El firmador requiere una API HTTP de loopback.');
  if (!base.pathname.endsWith('/')) base.pathname += '/';
  return async <T>(path: string, body?: object): Promise<T> => {
    const response = await fetch(new URL(path, base), {
      ...(body && { method: 'POST', body: JSON.stringify(body) }),
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${sessionCookie}=${token}`,
        Origin: env.frontendOrigin,
      },
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    const data = (await response.json()) as T & { message?: string };
    if (!response.ok)
      throw new Error(
        `${response.status} · ${data.message ?? 'Error de la API'}`,
      );
    return data;
  };
}

export async function linkLocalWallet(
  api: ReturnType<typeof localApi>,
  keypair: CryptoKeyPair,
) {
  const direccion = await getAddressFromPublicKey(keypair.publicKey);
  const { mensaje } = await api<{ mensaje: string }>('auth/solana/challenge', {
    direccion,
  });
  const proof = await signBytes(
    keypair.privateKey,
    new TextEncoder().encode(mensaje),
  );
  return api<{ direccion: string }>('auth/solana/verify', {
    direccion,
    firma: Buffer.from(proof).toString('base64url'),
  });
}

export async function signPreparedPayment(
  prepared: PreparedSolanaPaymentDto,
  keypair: CryptoKeyPair,
) {
  if (
    prepared.red !== 'solana:localnet' ||
    (await getAddressFromPublicKey(keypair.publicKey)) !== prepared.direccion
  )
    throw new Error(
      'El keypair no corresponde a la billetera de la transacción Localnet.',
    );
  const transaction = getTransactionDecoder().decode(
    Buffer.from(prepared.transaccion, 'base64'),
  );
  const expected = buildTransfer({
    origen: prepared.direccion,
    destino: prepared.tesoreria,
    lamports: prepared.lamports,
    referencia: prepared.referencia,
    blockhash: prepared.blockhash,
    alturaLimite: prepared.ultimaAlturaValida,
  });
  if (
    !Buffer.from(transaction.messageBytes).equals(
      Buffer.from(expected.messageBytes),
    )
  )
    throw new Error(
      'El mensaje preparado no coincide con los datos revisados.',
    );
  return getBase64EncodedWireTransaction(
    await signTransaction([keypair], transaction),
  );
}

async function main() {
  const [group, path, flag] = process.argv.slice(2);
  if (
    !group ||
    (group !== 'vincular' && !/^[0-9a-f-]{36}$/i.test(group)) ||
    !path ||
    (flag && flag !== '--si')
  )
    throw new Error(
      'Usa pnpm pago:local <uuid-del-lote|vincular> <keypair-del-comprador.json> [--si]',
    );
  const sessionFile = process.env.TAYKA_SESSION_FILE;
  const api = localApi(
    (sessionFile
      ? await readFile(sessionFile, 'utf8')
      : (process.env.TAYKA_SESSION ?? '')
    ).trim(),
  );
  const keypair = await loadLocalKeypair(resolve(path));
  if (group === 'vincular') {
    const { direccion } = await linkLocalWallet(api, keypair);
    console.log('Billetera verificada en TAYKA', direccion);
    return;
  }
  const checkout = `commerce/grupos/${group}/mi-pago`;
  const prepared = await api<PreparedSolanaPaymentDto>(checkout + '/preparar', {
    direccion: await getAddressFromPublicKey(keypair.publicKey),
  });
  console.log(
    `${prepared.monto} ${prepared.moneda} · ${prepared.lamports} lamports de prueba`,
  );
  console.log(
    `Origen ${prepared.direccion}\nTesorería ${prepared.tesoreria}\nPlazo ${new Date(prepared.venceEn).toISOString()}`,
  );
  if (prepared.comisionLamports)
    console.log('Comisión estimada', prepared.comisionLamports, 'lamports');
  console.log(
    'Si el lote vence sin alcanzar los mínimos pagados se registrará un reembolso. La red cobra una comisión aparte.',
  );
  if (flag !== '--si') {
    const prompt = createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    const answer = await prompt.question('¿Firmar y enviar a Localnet? [s/N] ');
    prompt.close();
    if (answer.trim().toLowerCase() !== 's') return;
  }
  const wire = await signPreparedPayment(prepared, keypair);
  const submitted = await api<SolanaPaymentStatusDto>(checkout + '/enviar', {
    intentoId: prepared.id,
    transaccion: wire,
  });
  console.log(JSON.stringify(submitted, null, 2));
}

if (require.main === module) {
  void main().catch((error: unknown) => {
    console.error(
      error instanceof Error
        ? error.message
        : 'No se pudo enviar el pago local.',
    );
    process.exitCode = 1;
  });
}
