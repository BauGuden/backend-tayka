import {
  HttpException,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { EntityManager, In, IsNull, Not } from 'typeorm';
import { IntentoSolanaLocal } from '../../blockchain/entities/intento-solana-local.entity';
import { Red, Transaccion } from '../../blockchain/entities';
import {
  localnetUnavailable,
  SolanaLocalService,
} from '../../blockchain/services/solana-local.service';
import {
  MedioPago,
  ObligacionPago,
  Reembolso,
  Transferencia,
} from '../../finance/entities';
import { DatabaseService } from '../../geography/services/database.service';
import {
  AsignacionOrden,
  DetalleOrdenCompra,
  EventoGrupo,
  GrupoCompra,
  Oferta,
  OrdenCompra,
  ParticipanteGrupo,
} from '../entities';
import {
  canManagePayments,
  groupPaymentProgress,
  openPaymentPhase,
  paymentDeadline,
  solanaMethod,
} from './group-payment';

type Observation = Awaited<ReturnType<SolanaLocalService['observe']>>;
const unresolved = In(['preparado', 'enviado']);
const refundReason = 'El lote venció sin alcanzar los mínimos pagados.';

@Injectable()
export class SolanaSettlementService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(SolanaSettlementService.name);
  private timer?: NodeJS.Timeout;
  private task?: Promise<void>;
  private cursor: string | null = null;

  constructor(
    private readonly db: DatabaseService,
    private readonly solana: SolanaLocalService,
  ) {}

  onApplicationBootstrap() {
    if (!this.solana.enabled) return;
    this.timer = setInterval(() => {
      this.task ??= this.sweep()
        .catch(() => {
          this.logger.warn('No se pudo revisar la cola de pagos Localnet.');
        })
        .finally(() => {
          this.task = undefined;
        });
    }, 3000);
    this.timer.unref();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.task;
  }

  private async sweep() {
    const groups = await this.db.read(GrupoCompra, ({ manager }) =>
      manager.query<{ id: string }[]>(
        `
        SELECT g.id FROM commerce.grupos_compra g
        WHERE ($1::uuid IS NULL OR g.id > $1) AND (
          (g.codigo_moneda IN ('BOB','SOL') AND (
            g.estado = 'pago_abierto' OR
            (g.estado = 'abierto' AND (g.plazo_adhesion <= now() OR EXISTS (
              SELECT 1 FROM commerce.participantes_grupo p WHERE p.grupo_id = g.id AND p.estado = 'activo'
            )))
          )) OR EXISTS (
            SELECT 1 FROM finance.reembolsos r
            JOIN finance.obligaciones_pago o ON o.id = r.obligacion_pago_id
            JOIN commerce.participantes_grupo p ON p.id = o.participante_grupo_id
            WHERE p.grupo_id = g.id AND r.solana_localnet AND r.estado IN ('aprobado','procesando')
          )
        )
        ORDER BY g.id LIMIT 32
      `,
        [this.cursor],
      ),
    );
    this.cursor = groups.length === 32 ? groups[31].id : null;
    for (let offset = 0; offset < groups.length; offset += 4) {
      const settled = await Promise.allSettled(
        groups.slice(offset, offset + 4).map(({ id }) => this.reconcile(id)),
      );
      if (settled.some(({ status }) => status === 'rejected'))
        this.logger.warn('Un lote Localnet quedó pendiente de conciliación.');
    }
  }

  async reconcile(groupId: string) {
    if (!this.solana.enabled) return;
    const toSend = await this.db.read(GrupoCompra, ({ manager }) =>
      manager.transaction(async (tx) => {
        const group = await tx.findOne(GrupoCompra, {
          where: { id: groupId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!group || !(await canManagePayments(tx, group))) return [];
        const deadline = paymentDeadline(group);
        const outgoing: IntentoSolanaLocal[] = [];
        if (deadline) {
          await openPaymentPhase(tx, group, new Date());
          for (const attempt of await this.attempts(tx, group.id, false)) {
            if (
              (await this.reconcileAttempt(tx, attempt, group)) &&
              attempt.firma
            )
              outgoing.push(attempt);
          }
          await this.closeIfReady(tx, group);
        }
        if (group.solanaLocalnet) {
          const reconciled = new Set<string>();
          for (const attempt of await this.attempts(tx, group.id, true)) {
            if (attempt.reembolsoId) reconciled.add(attempt.reembolsoId);
            if (await this.reconcileAttempt(tx, attempt, group))
              outgoing.push(attempt);
          }
          for (const refund of await this.pendingRefunds(tx, group.id)) {
            if (reconciled.has(refund.id)) continue;
            const attempt = await this.prepareRefund(tx, refund);
            if (attempt) outgoing.push(attempt);
          }
        }
        return outgoing;
      }),
    );
    // La firma y sus bytes ya están guardados al salir de la transacción SQL.
    await Promise.all(toSend.map((attempt) => this.broadcast(attempt)));
  }

  private attempts(tx: EntityManager, groupId: string, refunds: boolean) {
    return tx
      .createQueryBuilder(IntentoSolanaLocal, 'a')
      .innerJoin(ObligacionPago, 'o', 'o.id = a.obligacion_id')
      .innerJoin(ParticipanteGrupo, 'p', 'p.id = o.participante_grupo_id')
      .where('p.grupo_id = :groupId', { groupId })
      .andWhere({
        estado: unresolved,
        reembolsoId: refunds ? Not(IsNull()) : IsNull(),
      })
      .orderBy('a.creado_en', 'ASC')
      .getMany();
  }

  private async reconcileAttempt(
    tx: EntityManager,
    attempt: IntentoSolanaLocal,
    group: GrupoCompra,
  ) {
    let observed: Observation;
    try {
      observed = await this.solana.observe(attempt);
    } catch (error) {
      await tx.update(IntentoSolanaLocal, attempt.id, {
        motivo: this.rpcMessage(error),
      });
      return false;
    }
    if (observed.state === 'pendiente') {
      if (!observed.rebroadcast && attempt.motivo)
        await tx.update(IntentoSolanaLocal, attempt.id, { motivo: null });
      return observed.rebroadcast;
    }
    const wasSubmitted = Boolean(attempt.firma);
    if ('signature' in observed) {
      attempt.firma = observed.signature;
      attempt.transaccionFirmada = observed.wire;
      if (!wasSubmitted) {
        const deadline = paymentDeadline(group) ?? attempt.venceEn;
        // Se conoce el instante de admisión de un envío por la API. Para
        // un cobro descubierto por referencia se usa el tiempo del bloque.
        const end = Math.max(deadline.getTime(), attempt.venceEn.getTime());
        attempt.fueraDePlazo =
          observed.blockTime == null ||
          BigInt(observed.blockTime) * 1000n >= BigInt(end);
        await this.recordSubmission(tx, attempt);
      }
      await this.updateChainRecord(tx, attempt, observed);
    } else if (wasSubmitted) {
      await this.updateChainRecord(tx, attempt, observed);
    }
    attempt.estado = observed.state;
    attempt.motivo =
      observed.state === 'fallido'
        ? 'La transacción falló en Solana Localnet.'
        : null;
    await tx.save(IntentoSolanaLocal, attempt);
    if (observed.state === 'confirmado') {
      await this.credit(tx, attempt);
    } else if (attempt.reembolsoId) {
      await tx.update(Reembolso, attempt.reembolsoId, {
        estado: 'aprobado',
        notas:
          attempt.motivo ?? 'El blockhash venció. Se preparará otro envío.',
      });
    } else {
      await tx.update(ObligacionPago, attempt.obligacionId, {
        estado: observed.state,
        actualizadoEn: new Date(),
      });
    }
    return false;
  }

  async recordSubmission(tx: EntityManager, attempt: IntentoSolanaLocal) {
    if (!attempt.firma) throw new Error('Falta la firma del intento.');
    const red = await tx.findOneByOrFail(Red, { nombre: 'Solana Localnet' });
    const [wallet] = await tx.query<{ billetera_id: string | null }[]>(
      `
      SELECT p.billetera_id FROM commerce.participantes_grupo p
      JOIN finance.obligaciones_pago o ON o.participante_grupo_id = p.id WHERE o.id = $1
    `,
      [attempt.obligacionId],
    );
    await tx.save(
      Transaccion,
      tx.create(Transaccion, {
        redId: red.id,
        hashTransaccion: attempt.firma,
        billeteraOrigenId: attempt.reembolsoId ? null : wallet.billetera_id,
        estado: 'enviado',
      }),
    );
  }

  private async updateChainRecord(
    tx: EntityManager,
    attempt: IntentoSolanaLocal,
    observed: Observation,
  ) {
    const red = await tx.findOneByOrFail(Red, { nombre: 'Solana Localnet' });
    const record = await tx
      .createQueryBuilder(Transaccion, 't')
      .where('t.red_id = :red AND t.hash_transaccion = :firma', {
        red: red.id,
        firma: attempt.firma,
      })
      .getOneOrFail();
    await tx.save(
      Transaccion,
      Object.assign(record, {
        estado: observed.state === 'confirmado' ? 'exitoso' : 'fallido',
        secuenciaLibroMayor: 'slot' in observed ? observed.slot : null,
        confirmadoEn: 'slot' in observed ? new Date() : null,
        resultadoBruto: {
          referencia: attempt.referencia,
          genesis: attempt.genesis,
          lamports: attempt.lamports,
          estado: observed.state,
        },
      }),
    );
  }

  private async credit(tx: EntityManager, attempt: IntentoSolanaLocal) {
    const obligation = await tx.findOneByOrFail(ObligacionPago, {
      id: attempt.obligacionId,
    });
    const now = new Date();
    const isRefund = Boolean(attempt.reembolsoId);
    await tx.save(
      Transferencia,
      tx.create(Transferencia, {
        medioPagoId: obligation.medioPagoId!,
        clase: isRefund ? 'reembolso' : 'cobro',
        obligacionPagoId: isRefund ? null : obligation.id,
        reembolsoId: attempt.reembolsoId,
        monto: obligation.montoAdeudado,
        codigoMoneda: obligation.codigoMoneda,
        estado: 'verificado',
        referenciaOrigen: attempt.origen,
        referenciaDestinatario: attempt.destino,
        referenciaExterna: attempt.firma,
        claveIdempotencia: attempt.id,
        verificadoEn: now,
        datosTransferencia: {
          lamports: attempt.lamports,
          tasaLamports: attempt.tasaLamports,
          referencia: attempt.referencia,
        },
      }),
    );
    await tx.update(ObligacionPago, obligation.id, {
      estado: isRefund ? 'reembolsado' : 'pagado',
      montoVerificado: obligation.montoAdeudado,
      ...(isRefund ? {} : { pagadoEn: now }),
      actualizadoEn: now,
    });
    if (attempt.reembolsoId) {
      await tx.update(Reembolso, attempt.reembolsoId, {
        estado: 'completado',
        completadoEn: now,
        notas: null,
      });
    } else if (attempt.fueraDePlazo) {
      await this.createRefund(
        tx,
        obligation,
        'El pago llegó fuera del plazo del lote.',
      );
    }
  }

  private async closeIfReady(tx: EntityManager, group: GrupoCompra) {
    const deadline = paymentDeadline(group);
    if (!deadline) return;
    const progress = await groupPaymentProgress(tx, group);
    const now = new Date();
    if (!progress.minimosPagados && now < deadline) return;
    if ((await this.attempts(tx, group.id, false)).length) return;
    const paid = await tx.query<
      {
        participante: string;
        obligacion: string;
        cantidad: string;
        costo: string;
      }[]
    >(
      `
      SELECT p.id AS participante, o.id AS obligacion, p.cantidad, o.monto_adeudado AS costo
      FROM commerce.participantes_grupo p
      JOIN finance.obligaciones_pago o ON o.participante_grupo_id = p.id
      JOIN blockchain.intentos_solana_local a ON a.obligacion_id = o.id
      WHERE p.grupo_id = $1 AND a.reembolso_id IS NULL AND a.estado = 'confirmado' AND NOT a.fuera_de_plazo
    `,
      [group.id],
    );

    let orderId: string | null = null;
    if (progress.minimosPagados) {
      orderId = randomUUID();
      const offer = await tx.findOneByOrFail(Oferta, { id: group.ofertaId });
      const [totals] = await tx.query<{ subtotal: string }[]>(
        `
        SELECT SUM(p.cantidad * p.precio_unitario_fijado)::numeric(24,7) AS subtotal
        FROM commerce.participantes_grupo p WHERE p.id = ANY($1::uuid[])
      `,
        [paid.map(({ participante }) => participante)],
      );
      await tx.insert(OrdenCompra, {
        id: orderId,
        grupoId: group.id,
        proveedorId: offer.proveedorId,
        numeroOrden: `LC-${group.id}`,
        cantidadTotal: progress.cantidadPagada,
        subtotal: totals.subtotal,
        codigoMoneda: group.codigoMoneda,
        emitidoPor: group.abiertoPor,
      });
      await tx.insert(DetalleOrdenCompra, {
        ordenCompraId: orderId,
        varianteId: offer.varianteId,
        cantidad: progress.cantidadPagada,
        precioUnitario: group.precioFijado,
      });
      await tx.insert(
        AsignacionOrden,
        paid.map((row) => ({
          ordenCompraId: orderId!,
          participanteId: row.participante,
          cantidadAsignada: row.cantidad,
          costoAsignado: row.costo,
        })),
      );
      await tx.update(
        ParticipanteGrupo,
        { id: In(paid.map(({ participante }) => participante)) },
        { estado: 'completado', actualizadoEn: now },
      );
    } else {
      for (const row of paid) {
        const obligation = await tx.findOneByOrFail(ObligacionPago, {
          id: row.obligacion,
        });
        await this.createRefund(tx, obligation, refundReason);
      }
    }
    await tx.update(
      ParticipanteGrupo,
      { grupoId: group.id, estado: 'activo' },
      { estado: 'cancelado', actualizadoEn: now },
    );
    const estado = orderId ? 'listo_para_compra' : 'cancelado';
    const changes = {
      estado,
      cerradoEn: now,
      solanaLocalnet: true,
      motivoCancelacion: orderId ? null : refundReason,
      actualizadoEn: now,
    };
    await tx.update(GrupoCompra, group.id, changes);
    await tx.save(
      EventoGrupo,
      tx.create(EventoGrupo, {
        grupoId: group.id,
        tipoEvento: orderId ? 'solana_lote_pagado' : 'solana_lote_cancelado',
        estadoAnterior: group.estado,
        estadoNuevo: estado,
        datosEvento: {
          ordenId: orderId,
          cantidadPagada: progress.cantidadPagada,
          compradoresPagados: progress.compradoresPagados,
        },
      }),
    );
    Object.assign(group, changes);
  }

  private async createRefund(
    tx: EntityManager,
    obligation: ObligacionPago,
    motivo: string,
  ) {
    await tx.insert(Reembolso, {
      obligacionPagoId: obligation.id,
      estado: 'aprobado',
      solanaLocalnet: true,
      monto: obligation.montoAdeudado,
      codigoMoneda: obligation.codigoMoneda,
      motivo,
    });
  }

  private pendingRefunds(tx: EntityManager, groupId: string) {
    return tx
      .createQueryBuilder(Reembolso, 'r')
      .innerJoin(ObligacionPago, 'o', 'o.id = r.obligacion_pago_id')
      .innerJoin(ParticipanteGrupo, 'p', 'p.id = o.participante_grupo_id')
      .where('p.grupo_id = :groupId', { groupId })
      .andWhere({ solanaLocalnet: true, estado: 'aprobado' })
      .orderBy('r.creado_en', 'ASC')
      .getMany();
  }

  private async prepareRefund(tx: EntityManager, refund: Reembolso) {
    const charge = await tx.findOneByOrFail(IntentoSolanaLocal, {
      obligacionId: refund.obligacionPagoId,
      reembolsoId: IsNull(),
      estado: 'confirmado',
    });
    let attempt: IntentoSolanaLocal;
    let reason: string | null;
    try {
      attempt = await this.solana.prepare(
        {
          obligacionId: charge.obligacionId,
          reembolsoId: refund.id,
          origen: charge.destino,
          destino: charge.origen,
          lamports: charge.lamports,
          tasaLamports: charge.tasaLamports,
          venceEn: new Date(),
          anticipado: false,
        },
        charge,
      );
      reason = await this.solana.signRefund(attempt);
    } catch (error) {
      await tx.update(Reembolso, refund.id, { notas: this.rpcMessage(error) });
      return null;
    }
    if (reason) {
      await tx.update(Reembolso, refund.id, { notas: reason });
      return null;
    }
    await tx.insert(IntentoSolanaLocal, attempt);
    await this.recordSubmission(tx, attempt);
    await tx.update(Reembolso, refund.id, {
      estado: 'procesando',
      notas: null,
    });
    return attempt;
  }

  async broadcast(attempt: IntentoSolanaLocal) {
    try {
      await this.solana.broadcast(attempt);
      if (attempt.motivo)
        await this.db.read(IntentoSolanaLocal, async (repo) => {
          await repo.update(
            { id: attempt.id, estado: 'enviado' },
            { motivo: null },
          );
        });
    } catch (error) {
      await this.db.read(IntentoSolanaLocal, async (repo) => {
        await repo.update(
          { id: attempt.id, estado: 'enviado' },
          {
            motivo: this.rpcMessage(
              error,
              'El RPC no aceptó el envío. Se conciliará la firma antes de reintentar.',
            ),
          },
        );
      });
    }
  }

  async method(tx: EntityManager) {
    return tx.findOneByOrFail(MedioPago, { codigo: solanaMethod });
  }

  private rpcMessage(error: unknown, fallback = localnetUnavailable) {
    return error instanceof HttpException ? error.message : fallback;
  }
}
