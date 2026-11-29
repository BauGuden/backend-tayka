import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { EntityManager, IsNull } from 'typeorm';
import { IntentoSolanaLocal } from '../../blockchain/entities/intento-solana-local.entity';
import {
  decodeSignedTransfer,
  localnetUnavailable,
  SolanaLocalService,
} from '../../blockchain/services/solana-local.service';
import { ObligacionPago } from '../../finance/entities';
import { DatabaseService } from '../../geography/services/database.service';
import { GrupoCompra, ParticipanteGrupo } from '../entities';
import {
  canManagePayments,
  groupPaymentProgress,
  lamportsFor,
  payableCurrencies,
  paymentDeadline,
  solanaMethod,
} from './group-payment';
import { SolanaSettlementService } from './solana-settlement.service';

type PaymentRow = {
  participanteId: string;
  intentoId: string | null;
  estado: 'preparado' | 'enviado' | 'confirmado' | 'vencido' | 'fallido' | null;
  estadoParticipacion: string;
  moneda: string;
  monto: string | null;
  lamports: string | null;
  tasaLamports: string | null;
  direccion: string | null;
  firma: string | null;
  motivo: string | null;
  cierre: boolean;
  compatible: boolean;
  estadoGrupo: string;
  solanaLocalnet: boolean;
  plazoAdhesion: Date;
  plazoPago: Date | null;
  reembolsoEstado: 'aprobado' | 'procesando' | 'completado' | null;
  reembolsoFirma: string | null;
  reembolsoMotivo: string | null;
};

@Injectable()
export class SolanaPurchaseService {
  constructor(
    private readonly db: DatabaseService,
    private readonly solana: SolanaLocalService,
    private readonly settlement: SolanaSettlementService,
  ) {}

  async prepare(groupId: string, userId: string, requestedAddress?: string) {
    const { treasury, rate } = this.solana.configuration();
    await this.requireParticipant(groupId, userId);
    await this.settlement.reconcile(groupId);
    return this.withParticipant(
      groupId,
      userId,
      async (tx, group, participant) => {
        const deadline = await this.requirePayable(tx, group, participant);
        const method = await this.settlement.method(tx);
        const existing = await tx.findOneBy(ObligacionPago, {
          participanteGrupoId: participant.id,
        });
        if (existing && existing.medioPagoId !== method.id)
          throw new ConflictException(
            'La participación ya pertenece a otro medio de pago.',
          );
        const previous = existing && (await this.lastAttempt(tx, existing.id));
        if (previous?.estado === 'preparado') {
          await this.wallet(tx, participant, previous.origen);
          await this.solana.network(previous);
          if (previous.destino !== treasury)
            throw new ConflictException(
              'La tesorería cambió. Espera el vencimiento del intento anterior.',
            );
          return this.preparation(
            previous,
            existing!.montoAdeudado,
            group.codigoMoneda,
            deadline,
          );
        }
        if (previous && ['enviado', 'confirmado'].includes(previous.estado))
          throw new ConflictException(
            'Ya hay un pago enviado para esta participación.',
          );

        const wallet = await this.wallet(tx, participant, requestedAddress);
        if (wallet.direccion === treasury)
          throw new ConflictException(
            'La billetera compradora debe ser distinta de la tesorería.',
          );
        const total = participant.totalAdeudado;
        const conversion = group.codigoMoneda === 'SOL' ? '1000000000' : rate;
        const lamports = total && lamportsFor(total, conversion);
        if (!total || !lamports)
          throw new ConflictException(
            'El importe de la participación está fuera del rango de pagos Solana.',
          );

        const obligation =
          existing ??
          (await tx.save(
            ObligacionPago,
            tx.create(ObligacionPago, {
              participanteGrupoId: participant.id,
              medioPagoId: method.id,
              montoAdeudado: total,
              codigoMoneda: group.codigoMoneda,
              venceEn: deadline,
              estado: 'pendiente',
            }),
          ));
        const [firstAttempt] = await tx.query<
          Pick<IntentoSolanaLocal, 'genesis' | 'identidad' | 'destino'>[]
        >(
          `
        SELECT a.genesis, a.identidad, a.destino FROM blockchain.intentos_solana_local a
        JOIN finance.obligaciones_pago o ON o.id = a.obligacion_id
        JOIN commerce.participantes_grupo p ON p.id = o.participante_grupo_id
        WHERE p.grupo_id = $1 AND a.reembolso_id IS NULL ORDER BY a.creado_en, a.id LIMIT 1
      `,
          [group.id],
        );
        if (firstAttempt && firstAttempt.destino !== treasury)
          throw new ConflictException(
            'El lote ya está asociado a otra tesorería de Localnet.',
          );
        const attempt = await this.solana
          .prepare(
            {
              obligacionId: obligation.id,
              reembolsoId: null,
              origen: wallet.direccion,
              destino: treasury,
              lamports,
              tasaLamports: conversion,
              venceEn: deadline,
              anticipado: group.estado === 'abierto',
            },
            firstAttempt,
          )
          .catch((error: unknown) => {
            if (error instanceof ServiceUnavailableException) throw error;
            throw new ServiceUnavailableException(localnetUnavailable);
          });
        if (new Date() >= deadline)
          throw new ConflictException('El plazo de pago terminó.');
        await tx.update(ParticipanteGrupo, participant.id, {
          billeteraId: wallet.id,
        });
        if (!group.solanaLocalnet)
          await tx.update(GrupoCompra, group.id, { solanaLocalnet: true });
        await tx.update(ObligacionPago, obligation.id, {
          estado: 'pendiente',
          venceEn: deadline,
          actualizadoEn: new Date(),
        });
        await tx.insert(IntentoSolanaLocal, attempt);
        return this.preparation(attempt, total, group.codigoMoneda, deadline);
      },
    );
  }

  async submit(
    groupId: string,
    userId: string,
    attemptId: string,
    wire: string,
  ) {
    const { treasury } = this.solana.configuration();
    const attempt = await this.withParticipant(
      groupId,
      userId,
      async (tx, group, participant) => {
        const obligation = await tx.findOneBy(ObligacionPago, {
          participanteGrupoId: participant.id,
          medioPagoId: (await this.settlement.method(tx)).id,
        });
        const attempt =
          obligation &&
          (await tx.findOneBy(IntentoSolanaLocal, {
            id: attemptId,
            obligacionId: obligation.id,
            reembolsoId: IsNull(),
          }));
        if (!attempt)
          throw new NotFoundException('No se encontró el intento de pago.');
        if (attempt.transaccionFirmada && attempt.transaccionFirmada !== wire)
          throw new ConflictException(
            'Reenvía exactamente la transacción que ya está registrada.',
          );
        if (attempt.estado === 'enviado' || attempt.estado === 'confirmado') {
          await this.solana.network(attempt);
          return attempt;
        }
        if (attempt.estado !== 'preparado')
          throw new ConflictException(
            'El intento terminó. Consulta el pago antes de volver a prepararlo.',
          );
        const deadline = await this.requirePayable(tx, group, participant);
        if (attempt.destino !== treasury)
          throw new ConflictException(
            'La tesorería del intento ya no coincide con la configuración.',
          );
        await this.wallet(tx, participant, attempt.origen);
        attempt.firma = await decodeSignedTransfer(attempt, wire).catch(() => {
          throw new BadRequestException(
            'La firma o el mensaje no coincide con la transacción preparada.',
          );
        });
        await this.solana.network(attempt);
        if (new Date() >= deadline)
          throw new ConflictException('El plazo de pago terminó.');
        if (!(await this.solana.assertUsable(attempt)))
          throw new ConflictException(
            'El blockhash ya no es válido. Espera la conciliación antes de preparar otro pago.',
          );
        if (new Date() >= deadline)
          throw new ConflictException('El plazo de pago terminó.');
        attempt.transaccionFirmada = wire;
        attempt.estado = 'enviado';
        attempt.motivo = null;
        await tx.save(IntentoSolanaLocal, attempt);
        await this.settlement.recordSubmission(tx, attempt);
        return attempt;
      },
    );
    if (attempt.estado === 'enviado') await this.settlement.broadcast(attempt);
    return this.status(groupId, userId);
  }

  async status(groupId: string, userId: string) {
    return this.db.read(ParticipanteGrupo, async ({ manager }) => {
      const participant = await this.requireParticipant(
        groupId,
        userId,
        manager,
      );
      return (await this.views(manager, [participant.id])).get(participant.id)!;
    });
  }

  async reconcile(groupId: string, userId: string) {
    await this.requireParticipant(groupId, userId);
    await this.settlement.reconcile(groupId);
    return this.status(groupId, userId);
  }

  async views(tx: EntityManager, participantIds: string[]) {
    if (!participantIds.length)
      return new Map<string, ReturnType<typeof this.view>>();
    const rows = await tx.query<PaymentRow[]>(
      `
      SELECT p.id AS "participanteId", p.estado AS "estadoParticipacion", g.estado AS "estadoGrupo",
        g.solana_localnet AS "solanaLocalnet",
        g.plazo_adhesion AS "plazoAdhesion", g.plazo_pago AS "plazoPago", g.codigo_moneda AS moneda,
        p.total_adeudado AS monto, b.direccion_publica AS direccion,
        a.id AS "intentoId", a.estado, a.lamports, a.tasa_lamports AS "tasaLamports", a.firma, a.motivo,
        r.estado AS "reembolsoEstado", ra.firma AS "reembolsoFirma", COALESCE(r.notas, ra.motivo) AS "reembolsoMotivo",
        NOT EXISTS (
          SELECT 1 FROM commerce.participantes_grupo pp
          JOIN finance.obligaciones_pago oo ON oo.participante_grupo_id = pp.id
          LEFT JOIN finance.medios_pago mm ON mm.id = oo.medio_pago_id
          WHERE pp.grupo_id = g.id AND mm.codigo IS DISTINCT FROM $2
        ) AS compatible,
        (pagos.cantidad >= g.cantidad_minima_fijada AND pagos.compradores >= g.minimo_compradores_fijado) AS cierre
      FROM commerce.participantes_grupo p
      JOIN commerce.grupos_compra g ON g.id = p.grupo_id
      LEFT JOIN blockchain.billeteras b ON b.id = p.billetera_id
      LEFT JOIN finance.obligaciones_pago o ON o.participante_grupo_id = p.id
      LEFT JOIN LATERAL (
        SELECT * FROM blockchain.intentos_solana_local WHERE obligacion_id = o.id AND reembolso_id IS NULL
        ORDER BY creado_en DESC, id DESC LIMIT 1
      ) a ON true
      LEFT JOIN finance.reembolsos r ON r.obligacion_pago_id = o.id AND r.solana_localnet
      LEFT JOIN LATERAL (
        SELECT firma, motivo FROM blockchain.intentos_solana_local WHERE reembolso_id = r.id
        ORDER BY creado_en DESC, id DESC LIMIT 1
      ) ra ON true
      LEFT JOIN LATERAL (
        SELECT COALESCE(SUM(pp.cantidad), 0) AS cantidad, COUNT(*) AS compradores
        FROM commerce.participantes_grupo pp JOIN finance.obligaciones_pago oo ON oo.participante_grupo_id = pp.id
        JOIN blockchain.intentos_solana_local aa ON aa.obligacion_id = oo.id
        WHERE pp.grupo_id = g.id AND aa.reembolso_id IS NULL AND aa.estado = 'confirmado' AND NOT aa.fuera_de_plazo
      ) pagos ON true
      WHERE p.id = ANY($1::uuid[])
    `,
      [participantIds, solanaMethod],
    );
    return new Map(rows.map((row) => [row.participanteId, this.view(row)]));
  }

  private view(row: PaymentRow) {
    let rate: string | null = null;
    let motivo = row.motivo;
    if (
      this.solana.enabled &&
      row.compatible &&
      payableCurrencies.includes(row.moneda)
    ) {
      try {
        const settings = this.solana.configuration();
        rate = row.moneda === 'SOL' ? '1000000000' : settings.rate;
      } catch (error) {
        if (error instanceof ServiceUnavailableException)
          motivo ??= error.message;
      }
    }
    const deadline = paymentDeadline({
      estado: row.estadoGrupo,
      plazoAdhesion: row.plazoAdhesion,
      plazoPago: row.plazoPago,
    });
    const quote = row.monto && rate ? lamportsFor(row.monto, rate) : null;
    if (rate && !quote && !row.lamports)
      motivo ??=
        'El importe de la participación está fuera del rango de pagos Solana.';
    const canPrepare = Boolean(
      rate &&
      (quote || row.estado === 'preparado') &&
      row.estadoParticipacion === 'activo' &&
      deadline &&
      deadline > new Date() &&
      !row.cierre &&
      !['enviado', 'confirmado'].includes(row.estado ?? ''),
    );
    return {
      intentoId: row.intentoId,
      habilitado:
        this.solana.enabled &&
        row.compatible &&
        payableCurrencies.includes(row.moneda),
      permitePreparar: canPrepare,
      anticipado: row.estadoGrupo === 'abierto',
      estado:
        row.estado ??
        (row.solanaLocalnet && row.estadoGrupo === 'cancelado'
          ? 'vencido'
          : null),
      venceEn: deadline,
      monto: row.monto,
      moneda: row.moneda,
      lamports: row.lamports ?? quote,
      tasaLamports: row.tasaLamports ?? rate,
      direccion: row.direccion,
      firma: row.firma,
      motivo,
      reembolso: row.reembolsoEstado
        ? {
            estado: row.reembolsoEstado,
            firma: row.reembolsoFirma,
            motivo: row.reembolsoMotivo,
          }
        : null,
    };
  }

  private async preparation(
    attempt: IntentoSolanaLocal,
    monto: string,
    moneda: string,
    deadline: Date,
  ) {
    return {
      id: attempt.id,
      red: 'solana:localnet',
      direccion: attempt.origen,
      tesoreria: attempt.destino,
      monto,
      moneda,
      lamports: attempt.lamports,
      tasaLamports: attempt.tasaLamports,
      comisionLamports: await this.solana.fee(attempt),
      referencia: attempt.referencia,
      blockhash: attempt.blockhash,
      ultimaAlturaValida: attempt.alturaLimite,
      venceEn: deadline,
      anticipado: attempt.anticipado,
      transaccion: attempt.transaccionSinFirma,
    };
  }

  private lastAttempt(tx: EntityManager, obligationId: string) {
    return tx.findOne(IntentoSolanaLocal, {
      where: { obligacionId: obligationId, reembolsoId: IsNull() },
      order: { creadoEn: 'DESC', id: 'DESC' },
    });
  }

  private async requirePayable(
    tx: EntityManager,
    group: GrupoCompra,
    participant: ParticipanteGrupo,
  ) {
    const deadline = paymentDeadline(group);
    if (!deadline || deadline <= new Date() || participant.estado !== 'activo')
      throw new ConflictException('La participación ya no admite pagos.');
    if (!(await canManagePayments(tx, group)))
      throw new ConflictException(
        'La compra colectiva no admite pagos de prueba en esta moneda o medio.',
      );
    const progress = await groupPaymentProgress(tx, group);
    if (
      progress.minimosPagados ||
      (group.estado === 'pago_abierto' && !progress.minimosReservados)
    )
      throw new ConflictException(
        'La compra colectiva no está aceptando pagos en este momento.',
      );
    return deadline;
  }

  private async wallet(
    tx: EntityManager,
    participant: ParticipanteGrupo,
    requested?: string,
  ) {
    const wallets = await tx.query<{ id: string; direccion: string }[]>(
      `
      SELECT b.id, b.direccion_publica AS direccion FROM blockchain.billeteras b
      JOIN blockchain.redes r ON r.id = b.red_id
      WHERE b.usuario_id = $1 AND b.verificado_en IS NOT NULL AND r.esta_habilitado
        AND r.nombre = 'Solana Devnet'
        AND ($2::uuid IS NULL OR b.id = $2)
        AND ($3::text IS NULL OR b.direccion_publica = $3)
      ORDER BY b.verificado_en DESC, b.id LIMIT 2
    `,
      [participant.usuarioId, participant.billeteraId, requested ?? null],
    );
    if (wallets.length !== 1) {
      throw new ForbiddenException(
        wallets.length
          ? 'Selecciona una de tus billeteras verificadas.'
          : 'Usa la billetera vinculada a esta participación.',
      );
    }
    return wallets[0];
  }

  private async requireParticipant(
    groupId: string,
    userId: string,
    tx?: EntityManager,
  ): Promise<ParticipanteGrupo> {
    if (!tx)
      return this.db.read(ParticipanteGrupo, ({ manager }) =>
        this.requireParticipant(groupId, userId, manager),
      );
    const participant = await tx.findOneBy(ParticipanteGrupo, {
      grupoId: groupId,
      usuarioId: userId,
    });
    if (!participant)
      throw new NotFoundException('No tienes una participación en este lote.');
    return participant;
  }

  private withParticipant<T>(
    groupId: string,
    userId: string,
    operation: (
      tx: EntityManager,
      group: GrupoCompra,
      participant: ParticipanteGrupo,
    ) => Promise<T>,
  ) {
    return this.db.read(GrupoCompra, ({ manager }) =>
      manager.transaction(async (tx) => {
        const group = await tx.findOne(GrupoCompra, {
          where: { id: groupId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!group)
          throw new NotFoundException('No se encontró la compra colectiva.');
        return operation(
          tx,
          group,
          await this.requireParticipant(groupId, userId, tx),
        );
      }),
    );
  }
}
