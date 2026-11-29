import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { address, createSolanaRpc, signature } from '@solana/kit';
import {
  localApi,
  signPreparedPayment,
} from '../blockchain/run-localnet-payment';
import {
  isLocalHttp,
  loadLocalKeypair,
} from '../blockchain/services/solana-local.service';
import type {
  PreparedSolanaPaymentDto,
  SolanaPaymentStatusDto,
} from '../commerce/dto/solana-payment.dto';
import { env } from '../config';
import source from './data-source';
import {
  requireTestDatabase,
  type LocalnetFixture,
} from './run-localnet-fixture';

const groupPath = (id: string) => `commerce/grupos/${id}`;
const paymentPath = (id: string) => `${groupPath(id)}/mi-pago`;

type Progress = {
  estado: string;
  cantidad: string;
  cantidadPagada: string;
  compradoresPagados: string;
  minimosReservados: boolean;
};

async function eventually<T>(
  read: () => Promise<T>,
  predicate: (value: T) => boolean,
) {
  for (let attempt = 0; attempt < 150; attempt++) {
    const value = await read();
    if (predicate(value)) return value;
    await delay(1000);
  }
  throw new Error('La operación no alcanzó su estado esperado.');
}

async function main() {
  requireTestDatabase();
  const manifest = process.argv[2];
  if (!manifest) throw new Error('Uso: pnpm test:localnet <fixture.json>');
  const fixture = JSON.parse(
    await readFile(manifest, 'utf8'),
  ) as LocalnetFixture;
  const { success, refund, destination, buyerA, buyerB } = fixture;
  const apiA = localApi(buyerA.token);
  const apiB = localApi(buyerB.token);
  const [keyA, keyB] = await Promise.all(
    [buyerA.keypairPath, buyerB.keypairPath].map(loadLocalKeypair),
  );
  const url = new URL(env.solanaPayments.rpcUrl);
  if (!isLocalHttp(url)) throw new Error('Se requiere el validador local.');
  const rpc = createSolanaRpc(url.href);
  const treasury = address(env.solanaPayments.treasuryAddress ?? '');
  const balance = async () =>
    (await rpc.getBalance(treasury, { commitment: 'finalized' }).send()).value;
  const checkFinalized = async (value: string) => {
    const tx = await rpc
      .getTransaction(signature(value), {
        commitment: 'finalized',
        encoding: 'base64',
        maxSupportedTransactionVersion: 0,
      })
      .send();
    assert(tx?.meta);
    assert.equal(tx.meta.err, null);
    return tx.meta.fee;
  };
  const reserve = (
    group: string,
    buyer: LocalnetFixture['buyerA'],
    api: ReturnType<typeof localApi>,
  ) =>
    api(`${groupPath(group)}/participaciones`, {
      cantidad: '2',
      destinoId: destination,
      direccion: buyer.direccion,
    });

  try {
    await source.initialize();
    const starting = await balance();
    // El segundo comprador no puede preparar un cobro de una participación ajena.
    await reserve(success, buyerA, apiA);
    await assert.rejects(
      apiB(paymentPath(success) + '/preparar', {}),
      /^Error: 404/,
    );
    const first = await apiA<PreparedSolanaPaymentDto>(
      paymentPath(success) + '/preparar',
      {},
    );
    assert(first.anticipado);
    assert.equal(first.monto, '19.8000000');
    assert.deepEqual(await apiA(paymentPath(success) + '/preparar', {}), first);
    const signedA = await signPreparedPayment(first, keyA);
    const tampered = Buffer.from(signedA, 'base64');
    tampered[tampered.length - 1] ^= 1;
    await assert.rejects(
      apiA(paymentPath(success) + '/enviar', {
        intentoId: first.id,
        transaccion: tampered.toString('base64'),
      }),
      /^Error: 400/,
    );
    const repeats = await Promise.all(
      [1, 2, 3].map(() =>
        apiA<SolanaPaymentStatusDto>(paymentPath(success) + '/enviar', {
          intentoId: first.id,
          transaccion: signedA,
        }),
      ),
    );
    const initialSignatures = new Set(repeats.map(({ firma }) => firma));
    assert.equal(initialSignatures.size, 1);
    const paidA = await eventually(
      () => apiA<SolanaPaymentStatusDto>(paymentPath(success)),
      ({ estado }) => estado === 'confirmado',
    );
    assert(paidA.firma);
    await checkFinalized(paidA.firma);
    assert.equal(await balance(), starting + BigInt(first.lamports));
    const partial = await apiA<Progress>(groupPath(success) + '/progreso');
    assert.equal(partial.cantidad, '2.000');
    assert.equal(partial.cantidadPagada, '2.000');
    assert.equal(partial.compradoresPagados, '1');
    assert.equal(partial.minimosReservados, false);
    console.log(
      `Anticipo finalized: ${paidA.firma} · +${first.lamports} lamports · 2.000 unidades / 1 comprador`,
    );

    await reserve(success, buyerB, apiB);
    const stage = await apiB<Progress>(groupPath(success) + '/progreso');
    assert.equal(stage.estado, 'pago_abierto');
    assert(stage.minimosReservados);
    const second = await apiB<PreparedSolanaPaymentDto>(
      paymentPath(success) + '/preparar',
      {},
    );
    assert(!second.anticipado);
    await apiB<SolanaPaymentStatusDto>(paymentPath(success) + '/enviar', {
      intentoId: second.id,
      transaccion: await signPreparedPayment(second, keyB),
    });
    const paidB = await eventually(
      () => apiB<SolanaPaymentStatusDto>(paymentPath(success)),
      ({ estado }) => estado === 'confirmado',
    );
    assert(paidB.firma);
    await checkFinalized(paidB.firma);
    const closed = await apiA<Progress>(groupPath(success) + '/progreso');
    assert.equal(closed.estado, 'listo_para_compra');
    assert.equal(closed.cantidadPagada, '4.000');
    assert.equal(closed.compradoresPagados, '2');
    await apiA(paymentPath(success) + '/conciliar', {});
    await apiA(paymentPath(success) + '/enviar', {
      intentoId: first.id,
      transaccion: signedA,
    });
    const [settled] = await source.query<
      { orders: number; assignments: number; transfers: number }[]
    >(
      `
      SELECT COUNT(DISTINCT oc.id)::int AS orders, COUNT(DISTINCT ao.id)::int AS assignments,
        COUNT(DISTINCT t.id)::int AS transfers
      FROM commerce.grupos_compra g
      JOIN commerce.ordenes_compra oc ON oc.grupo_id = g.id
      JOIN commerce.asignaciones_orden ao ON ao.orden_compra_id = oc.id
      JOIN finance.obligaciones_pago o ON o.participante_grupo_id = ao.participante_id AND o.estado = 'pagado'
      JOIN finance.transferencias t ON t.obligacion_pago_id = o.id AND t.estado = 'verificado'
      WHERE g.id = $1
    `,
      [success],
    );
    assert.deepEqual(settled, { orders: 1, assignments: 2, transfers: 2 });
    const afterSuccess = await balance();
    assert.equal(
      afterSuccess,
      starting + BigInt(first.lamports) + BigInt(second.lamports),
    );
    console.log(
      `Segundo pago finalized: ${paidB.firma} · 1 orden, 2 asignaciones, 2 cobros`,
    );

    await reserve(refund, buyerA, apiA);
    // Una participación de la versión anterior puede vincular el origen al preparar.
    await source.query(
      'UPDATE commerce.participantes_grupo SET billetera_id = NULL WHERE grupo_id = $1',
      [refund],
    );
    const expired = await apiA<PreparedSolanaPaymentDto>(
      paymentPath(refund) + '/preparar',
      { direccion: buyerA.direccion },
    );
    const transfer = await apiA<SolanaPaymentStatusDto>(
      paymentPath(refund) + '/enviar',
      {
        intentoId: expired.id,
        transaccion: await signPreparedPayment(expired, keyA),
      },
    );
    assert(transfer.firma);
    // Vencimiento desechable de prueba mientras el cobro aún puede estar en tránsito.
    await source.query(
      "UPDATE commerce.grupos_compra SET plazo_adhesion = now() - interval '1 second' WHERE id = $1",
      [refund],
    );
    const refunded = await eventually(
      () => apiA<SolanaPaymentStatusDto>(paymentPath(refund)),
      ({ reembolso }) => reembolso?.estado === 'completado',
    );
    assert(refunded.reembolso?.firma);
    await checkFinalized(transfer.firma);
    const refundFee = await checkFinalized(refunded.reembolso.firma);
    const expiredGroup = await apiA<Progress>(groupPath(refund) + '/progreso');
    assert.equal(expiredGroup.estado, 'cancelado');
    await Promise.all(
      [1, 2].map(() => apiA(paymentPath(refund) + '/conciliar', {})),
    );
    const [ledger] = await source.query<
      { refunds: number; withdrawals: number; returned: number }[]
    >(
      `
      SELECT COUNT(DISTINCT r.id)::int AS refunds, COUNT(DISTINCT t.id)::int AS withdrawals,
        COUNT(DISTINCT o.id) FILTER (WHERE o.estado = 'reembolsado')::int AS returned
      FROM finance.reembolsos r
      JOIN finance.obligaciones_pago o ON o.id = r.obligacion_pago_id
      JOIN commerce.participantes_grupo p ON p.id = o.participante_grupo_id
      JOIN finance.transferencias t ON t.reembolso_id = r.id AND t.estado = 'verificado'
      WHERE r.estado = 'completado' AND p.grupo_id = $1
    `,
      [refund],
    );
    assert.deepEqual(ledger, { refunds: 1, withdrawals: 1, returned: 1 });
    const final = await balance();
    assert.equal(final, afterSuccess - refundFee);
    console.log(`Anticipo del lote vencido finalized: ${transfer.firma}`);
    console.log(
      `Reembolso finalized: ${refunded.reembolso.firma} · 1 devolución, 1 salida`,
    );
    console.log(
      `Tesorería (lamports) inicial ${starting} · lote completo ${afterSuccess} · final ${final} · comisión de reembolso ${refundFee}`,
    );
  } finally {
    if (source.isInitialized) await source.destroy();
  }
}

void main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : 'La prueba Localnet falló.',
  );
  process.exitCode = 1;
});
