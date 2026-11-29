import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import {
  AccountRole,
  address,
  appendTransactionMessageInstruction,
  blockhash,
  compileTransaction,
  createKeyPairFromBytes,
  createNoopSigner,
  createSolanaRpcFromTransport,
  createTransactionMessage,
  getAddressFromPublicKey,
  getBase58Decoder,
  getBase64EncodedWireTransaction,
  getPublicKeyFromAddress,
  getTransactionDecoder,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransaction,
  signature,
  verifySignature,
  type TransactionMessageBytesBase64,
  type Base64EncodedWireTransaction,
  type RpcTransport,
} from '@solana/kit';
import {
  parseJsonWithBigInts,
  stringifyJsonWithBigInts,
} from '@solana/rpc-spec-types';
import { getTransferSolInstruction } from '@solana-program/system';
import { env } from '../../config';
import { IntentoSolanaLocal } from '../entities/intento-solana-local.entity';

export const localnetUnavailable =
  'El RPC de Solana Localnet no está disponible.';
export const changedValidator =
  'El validador Localnet cambió de identidad o de ledger. Restaura el ledger original para conciliar la transacción.';
const maxLamports = (1n << 64n) - 1n;
const finalized = { commitment: 'finalized' } as const;
const transactionDecoder = getTransactionDecoder();

type Network = { genesis: string; identidad: string };
type Transfer = Pick<
  IntentoSolanaLocal,
  | 'origen'
  | 'destino'
  | 'lamports'
  | 'referencia'
  | 'blockhash'
  | 'alturaLimite'
>;

export function buildTransfer(transfer: Transfer) {
  const source = address(transfer.origen);
  const instruction = getTransferSolInstruction({
    source: createNoopSigner(source),
    destination: address(transfer.destino),
    amount: BigInt(transfer.lamports),
  });
  return compileTransaction(
    appendTransactionMessageInstruction(
      {
        ...instruction,
        accounts: [
          ...instruction.accounts,
          { address: address(transfer.referencia), role: AccountRole.READONLY },
        ],
      },
      setTransactionMessageLifetimeUsingBlockhash(
        {
          blockhash: blockhash(transfer.blockhash),
          lastValidBlockHeight: BigInt(transfer.alturaLimite),
        },
        setTransactionMessageFeePayer(
          source,
          createTransactionMessage({ version: 'legacy' }),
        ),
      ),
    ),
  );
}

export async function decodeSignedTransfer(
  transfer: Transfer,
  encoded: string,
) {
  const transaction = transactionDecoder.decode(Buffer.from(encoded, 'base64'));
  const source = address(transfer.origen);
  const bytes = transaction.signatures[source];
  if (
    getBase64EncodedWireTransaction(transaction) !== encoded ||
    !Buffer.from(transaction.messageBytes).equals(
      Buffer.from(buildTransfer(transfer).messageBytes),
    ) ||
    !bytes ||
    Object.keys(transaction.signatures).length !== 1 ||
    !(await verifySignature(
      await getPublicKeyFromAddress(source),
      bytes,
      transaction.messageBytes,
    ))
  ) {
    throw new Error(
      'La transacción firmada no coincide con el mensaje autorizado.',
    );
  }
  return getBase58Decoder().decode(bytes);
}

export async function loadLocalKeypair(path: string) {
  if (!isAbsolute(path)) throw new Error('Se requiere una ruta absoluta.');
  const bytes: unknown = JSON.parse(await readFile(path, 'utf8'));
  if (
    !Array.isArray(bytes) ||
    bytes.length !== 64 ||
    !bytes.every(
      (byte: unknown) =>
        Number.isInteger(byte) && Number(byte) >= 0 && Number(byte) <= 255,
    )
  ) {
    throw new Error('Keypair Solana inválido.');
  }
  return createKeyPairFromBytes(Uint8Array.from(bytes as number[]));
}

export function isLocalHttp(url: URL) {
  return (
    url.protocol === 'http:' &&
    ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) &&
    !url.username &&
    !url.password &&
    !url.hash &&
    !url.search
  );
}

@Injectable()
export class SolanaLocalService {
  private readonly settings = env.solanaPayments;
  private readonly rpc = createSolanaRpcFromTransport((async <TResponse>({
    payload,
    signal,
  }: Parameters<RpcTransport>[0]) => {
    const response = await fetch(this.rpcUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: stringifyJsonWithBigInts(payload),
      redirect: 'error',
      signal: AbortSignal.any([
        AbortSignal.timeout(2500),
        ...(signal ? [signal] : []),
      ]),
    });
    if (!response.ok) throw new Error(localnetUnavailable);
    return parseJsonWithBigInts(await response.text()) as TResponse;
  }) satisfies RpcTransport);

  get enabled() {
    return this.settings.enabled;
  }

  private rpcUrl() {
    const url = new URL(this.settings.rpcUrl);
    if (!isLocalHttp(url))
      throw new Error('Se requiere un RPC HTTP de loopback.');
    return url;
  }

  configuration() {
    if (!this.enabled)
      throw new ServiceUnavailableException(
        'Los pagos de prueba están deshabilitados.',
      );
    try {
      this.rpcUrl();
      const treasury = address(this.settings.treasuryAddress ?? '');
      const rate = this.settings.lamportsPerBob;
      if (!/^[1-9][0-9]{0,19}$/.test(rate) || BigInt(rate) > maxLamports)
        throw new Error();
      return { treasury, rate };
    } catch {
      throw new ServiceUnavailableException(
        'Configura el RPC local, la dirección de tesorería y la tasa de prueba.',
      );
    }
  }

  async network(expected?: Network): Promise<Network> {
    this.configuration();
    let current: Network;
    try {
      const [health, genesis, { identity }, nodes] = await Promise.all([
        this.rpc.getHealth().send(),
        this.rpc.getGenesisHash().send(),
        this.rpc.getIdentity().send(),
        this.rpc.getClusterNodes().send(),
      ]);
      if (health !== 'ok' || nodes.length !== 1 || nodes[0].pubkey !== identity)
        throw new Error(localnetUnavailable);
      current = { genesis, identidad: identity };
    } catch {
      throw new ServiceUnavailableException(localnetUnavailable);
    }
    if (
      expected &&
      (expected.genesis !== current.genesis ||
        expected.identidad !== current.identidad)
    )
      throw new ServiceUnavailableException(changedValidator);
    return current;
  }

  async prepare(
    fields: Pick<
      IntentoSolanaLocal,
      | 'obligacionId'
      | 'reembolsoId'
      | 'origen'
      | 'destino'
      | 'lamports'
      | 'tasaLamports'
      | 'venceEn'
      | 'anticipado'
    >,
    expected?: Network,
  ) {
    const network = await this.network(expected);
    const { value, context } = await this.rpc
      .getLatestBlockhash(finalized)
      .send();
    const attempt: IntentoSolanaLocal = {
      ...fields,
      ...network,
      id: randomUUID(),
      estado: 'preparado',
      referencia: getBase58Decoder().decode(randomBytes(32)),
      blockhash: value.blockhash,
      alturaLimite: String(value.lastValidBlockHeight),
      slotPreparacion: String(context.slot),
      transaccionSinFirma: '',
      transaccionFirmada: null,
      firma: null,
      motivo: null,
      fueraDePlazo: false,
      creadoEn: new Date(),
    };
    attempt.transaccionSinFirma = getBase64EncodedWireTransaction(
      buildTransfer(attempt),
    );
    await this.network(network);
    return attempt;
  }

  async fee(attempt: IntentoSolanaLocal) {
    await this.network(attempt);
    try {
      const message = Buffer.from(buildTransfer(attempt).messageBytes).toString(
        'base64',
      ) as TransactionMessageBytesBase64;
      const { value } = await this.rpc
        .getFeeForMessage(message, finalized)
        .send();
      return value?.toString() ?? null;
    } catch {
      throw new ServiceUnavailableException(localnetUnavailable);
    }
  }

  async signRefund(attempt: IntentoSolanaLocal) {
    const { treasury } = this.configuration();
    if (!this.settings.treasuryKeypairPath)
      return 'Falta el keypair local de la tesorería.';
    let keypair: CryptoKeyPair;
    try {
      keypair = await loadLocalKeypair(this.settings.treasuryKeypairPath);
      if (
        (await getAddressFromPublicKey(keypair.publicKey)) !== treasury ||
        treasury !== attempt.origen
      )
        return 'El keypair no corresponde a la tesorería del cobro.';
    } catch {
      return 'No se pudo cargar el keypair local de la tesorería.';
    }
    const transaction = buildTransfer(attempt);
    const [balance, fee] = await Promise.all([
      this.rpc.getBalance(treasury, finalized).send(),
      this.fee(attempt),
    ]);
    if (fee === null)
      throw new ServiceUnavailableException(localnetUnavailable);
    if (balance.value < BigInt(attempt.lamports) + BigInt(fee))
      return 'Saldo insuficiente en la tesorería para el importe y la comisión.';
    await this.network(attempt);
    const signed = getBase64EncodedWireTransaction(
      await signTransaction([keypair], transaction),
    );
    attempt.firma = await decodeSignedTransfer(attempt, signed);
    attempt.transaccionFirmada = signed;
    attempt.estado = 'enviado';
    return null;
  }

  async assertUsable(attempt: IntentoSolanaLocal) {
    try {
      return (
        await this.rpc
          .isBlockhashValid(blockhash(attempt.blockhash), {
            commitment: 'confirmed',
          })
          .send()
      ).value;
    } catch {
      throw new ServiceUnavailableException(localnetUnavailable);
    }
  }

  async broadcast(attempt: IntentoSolanaLocal) {
    await this.network(attempt);
    const returned = await this.rpc
      .sendTransaction(
        attempt.transaccionFirmada as Base64EncodedWireTransaction,
        {
          encoding: 'base64',
          maxRetries: 0n,
          preflightCommitment: 'confirmed',
        },
      )
      .send();
    if (returned !== attempt.firma)
      throw new Error('El RPC devolvió otra firma.');
  }

  async observe(attempt: IntentoSolanaLocal) {
    await this.network(attempt);
    // Consultar la altura antes del historial evita declarar vencido un pago
    // que se hizo definitivo entre dos llamadas al RPC.
    const height = await this.rpc.getBlockHeight(finalized).send();
    const expired = height > BigInt(attempt.alturaLimite);
    const observed = attempt.firma
      ? await this.observeSignature(attempt, attempt.firma)
      : await this.observeReference(attempt);
    if (observed) {
      await this.network(attempt);
      return observed;
    }
    const status = attempt.firma
      ? (
          await this.rpc
            .getSignatureStatuses([signature(attempt.firma)], {
              searchTransactionHistory: true,
            })
            .send()
        ).value[0]
      : null;
    if (!expired || status)
      return { state: 'pendiente' as const, rebroadcast: !status };
    if (
      (await this.rpc.getFirstAvailableBlock().send()) >
      BigInt(attempt.slotPreparacion)
    )
      throw new Error(
        'El historial de Localnet aún no permite resolver la transacción.',
      );
    await this.network(attempt);
    return { state: 'vencido' as const };
  }

  private async observeReference(attempt: IntentoSolanaLocal) {
    const rows = await this.rpc
      .getSignaturesForAddress(address(attempt.referencia), finalized)
      .send();
    for (const row of rows) {
      if (row.err) continue;
      const result = await this.observeSignature(attempt, row.signature);
      if (result) return result;
    }
    if (rows.length >= 1000)
      throw new Error('El historial por referencia requiere revisión.');
    return null;
  }

  private async observeSignature(
    attempt: IntentoSolanaLocal,
    expected: string,
  ) {
    const row = await this.rpc
      .getTransaction(signature(expected), {
        ...finalized,
        encoding: 'base64',
        maxSupportedTransactionVersion: 0,
      })
      .send();
    if (!row?.meta) {
      if (row || !attempt.firma)
        throw new Error('Faltan datos de la transacción finalizada.');
      return null;
    }
    const [wire] = row.transaction;
    let valid = false;
    try {
      valid = (await decodeSignedTransfer(attempt, wire)) === expected;
    } catch {
      // Pueden existir transacciones ajenas con la misma cuenta de referencia.
    }
    if (!valid) {
      if (attempt.firma)
        throw new Error('El mensaje finalizado difiere del autorizado.');
      return null;
    }
    return {
      state: row.meta.err ? ('fallido' as const) : ('confirmado' as const),
      signature: expected,
      wire,
      slot: String(row.slot),
      blockTime: row.blockTime,
    };
  }
}
