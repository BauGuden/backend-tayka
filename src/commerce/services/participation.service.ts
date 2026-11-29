import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { selectFields } from '../../geography/services/read-model.service';
import { DatabaseService } from '../../geography/services/database.service';
import type { ParticipationDto } from '../dto/participation.dto';
import {
  DestinoOferta,
  GrupoCompra,
  Oferta,
  ParticipanteGrupo,
} from '../entities';
import { ofertaPublica } from './commerce.service';
import { env } from '../../config';
import { openPaymentPhase } from './group-payment';

import { SolanaPurchaseService } from './solana-purchase.service';

const fields = [
  'id',
  'grupoId',
  'cantidad',
  'precioUnitarioFijado',
  'cargoEnvio',
  'totalAdeudado',
  'modalidadEntrega',
  'ciudadDestinoId',
  'estado',
  'adheridoEn',
] as const;

@Injectable()
export class ParticipationService {
  constructor(
    private readonly database: DatabaseService,
    private readonly payments: SolanaPurchaseService,
  ) {}

  async register(groupId: string, userId: string, input: ParticipationDto) {
    await this.database.read(GrupoCompra, ({ manager }) =>
      manager.transaction(async (tx) => {
        const group = await tx.findOne(GrupoCompra, {
          where: { id: groupId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!group)
          throw new NotFoundException(
            'La compra colectiva no está disponible.',
          );
        const [wallet] = await tx.query<{ id: string }[]>(
          `SELECT b.id FROM blockchain.billeteras b
        JOIN blockchain.redes r ON r.id = b.red_id WHERE b.usuario_id = $1 AND b.direccion_publica = $2
        AND b.verificado_en IS NOT NULL AND r.nombre = 'Solana Devnet' AND r.esta_habilitado`,
          [userId, input.direccion],
        );
        if (!wallet)
          throw new ForbiddenException(
            'Vincula una billetera Solana antes de participar.',
          );

        const existing = await tx.findOneBy(ParticipanteGrupo, {
          grupoId: groupId,
          usuarioId: userId,
        });
        if (existing) {
          const [same] = await tx.query<{ coincide: boolean }[]>(
            'SELECT $1::numeric = $2::numeric AS coincide',
            [input.cantidad, existing.cantidad],
          );
          const destination = await tx.findOneBy(DestinoOferta, {
            id: input.destinoId,
            ofertaId: group.ofertaId,
          });
          if (
            existing.estado === 'activo' &&
            same?.coincide &&
            destination &&
            destination.ciudadId === existing.ciudadDestinoId &&
            destination.modalidadEntrega === existing.modalidadEntrega
          )
            return;
          throw new ConflictException(
            'Ya tienes una participación en esta compra colectiva.',
          );
        }

        const now = new Date();
        if (group.estado !== 'abierto' || group.plazoAdhesion <= now)
          throw new ConflictException('El plazo de adhesión terminó.');
        const offer = await tx.findOne(Oferta, {
          where: { id: group.ofertaId, ...ofertaPublica(now) },
          relations: { variante: true },
        });
        if (!offer || offer.codigoMoneda !== group.codigoMoneda)
          throw new ConflictException('La oferta ya no está disponible.');
        const wholeUnits = ['pieza', 'caja', 'paquete'].includes(
          offer.variante.unidad,
        );
        if (wholeUnits && /\.[0-9]*[1-9]/.test(input.cantidad)) {
          throw new BadRequestException(
            'Esta oferta requiere una cantidad entera.',
          );
        }
        const destination = await tx.findOneBy(DestinoOferta, {
          id: input.destinoId,
          ofertaId: offer.id,
          estaHabilitado: true,
        });
        if (!destination)
          throw new BadRequestException(
            'La entrega o retiro seleccionado ya no está disponible.',
          );

        if (offer.cantidadMaxima !== null) {
          const [capacity] = await tx.query<{ cabe: boolean }[]>(
            `SELECT COALESCE(SUM(cantidad), 0) + $2::numeric
              + GREATEST($4::bigint - COUNT(*) - 1, 0) * $5::numeric <= $3::numeric AS cabe
          FROM commerce.participantes_grupo WHERE grupo_id = $1 AND estado = 'activo'`,
            [
              groupId,
              input.cantidad,
              offer.cantidadMaxima,
              group.minimoCompradoresFijado,
              wholeUnits ? '1' : '0.001',
            ],
          );
          if (!capacity?.cabe)
            throw new ConflictException(
              'La cantidad supera el cupo disponible.',
            );
        }
        await tx.insert(ParticipanteGrupo, {
          grupoId: groupId,
          usuarioId: userId,
          billeteraId: wallet.id,
          cantidad: input.cantidad,
          precioUnitarioFijado: group.precioFijado,
          cargoEnvio: destination.costoEnvioEstimado,
          modalidadEntrega: destination.modalidadEntrega,
          ciudadDestinoId: destination.ciudadId,
          versionCondicionesAceptadaId: group.versionOfertaId,
        });
        if (env.solanaPayments.enabled) await openPaymentPhase(tx, group, now);
      }),
    );
    return this.list(userId, groupId).then(([record]) => record);
  }

  list(userId: string, groupId?: string) {
    return this.database.read(ParticipanteGrupo, async (repository) => {
      const records = await repository.find({
        where: { usuarioId: userId, ...(groupId && { grupoId: groupId }) },
        select: {
          ...selectFields<ParticipanteGrupo>(fields),
          grupo: {
            codigoGrupo: true,
            codigoMoneda: true,
            estado: true,
            oferta: { titulo: true },
          },
        },
        relations: { grupo: { oferta: true } },
        order: { adheridoEn: 'DESC', id: 'DESC' },
        take: groupId ? 1 : 100,
      });
      const payments = await this.payments.views(
        repository.manager,
        records.map(({ id }) => id),
      );
      return records.map((record) => ({
        ...record,
        titulo: record.grupo.oferta.titulo,
        codigoGrupo: record.grupo.codigoGrupo,
        moneda: record.grupo.codigoMoneda,
        estadoGrupo: record.grupo.estado,
        pago: payments.get(record.id),
        grupo: undefined,
      }));
    });
  }
}
