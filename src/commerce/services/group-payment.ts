import { EntityManager } from 'typeorm';
import { GrupoCompra } from '../entities';

export const solanaMethod = 'solana-localnet';
export const paymentWindowMs = 24 * 60 * 60 * 1000;
export const payableCurrencies = ['BOB', 'SOL'];

export async function groupPaymentProgress(
  tx: EntityManager,
  group: GrupoCompra,
) {
  const [progress] = await tx.query<
    {
      cantidad: string;
      compradores: string;
      cantidadPagada: string;
      compradoresPagados: string;
      minimosReservados: boolean;
      minimosPagados: boolean;
    }[]
  >(
    `
    WITH cantidades AS (
      SELECT p.cantidad, p.estado, a.id IS NOT NULL AS pagado
      FROM commerce.participantes_grupo p
      LEFT JOIN finance.obligaciones_pago o ON o.participante_grupo_id = p.id
      LEFT JOIN blockchain.intentos_solana_local a ON a.obligacion_id = o.id
        AND a.reembolso_id IS NULL AND a.estado = 'confirmado' AND NOT a.fuera_de_plazo
      WHERE p.grupo_id = $1
    ), progreso AS (
      SELECT COALESCE(SUM(cantidad) FILTER (WHERE estado IN ('activo','completado') OR ($4::boolean AND estado = 'cancelado')), 0)::numeric(20,3) AS reservadas,
        COUNT(*) FILTER (WHERE estado IN ('activo','completado') OR ($4::boolean AND estado = 'cancelado')) AS compradores,
        COALESCE(SUM(cantidad) FILTER (WHERE pagado), 0)::numeric(20,3) AS pagadas,
        COUNT(*) FILTER (WHERE pagado) AS pagados
      FROM cantidades
    )
    SELECT reservadas AS cantidad, compradores::text, pagadas AS "cantidadPagada",
      pagados::text AS "compradoresPagados", reservadas >= $2 AND compradores >= $3 AS "minimosReservados",
      pagadas >= $2 AND pagados >= $3 AS "minimosPagados" FROM progreso
  `,
    [
      group.id,
      group.cantidadMinimaFijada,
      group.minimoCompradoresFijado,
      group.solanaLocalnet &&
        ['cancelado', 'listo_para_compra'].includes(group.estado),
    ],
  );
  return progress;
}

export async function canManagePayments(tx: EntityManager, group: GrupoCompra) {
  if (group.solanaLocalnet) return true;
  if (!payableCurrencies.includes(group.codigoMoneda)) return false;
  const [row] = await tx.query<{ compatible: boolean }[]>(
    `
    SELECT NOT EXISTS (
      SELECT 1 FROM finance.obligaciones_pago o
      JOIN commerce.participantes_grupo p ON p.id = o.participante_grupo_id
      LEFT JOIN finance.medios_pago m ON m.id = o.medio_pago_id
      WHERE p.grupo_id = $1 AND m.codigo IS DISTINCT FROM $2
    ) AS compatible
  `,
    [group.id, solanaMethod],
  );
  return row.compatible;
}

export async function openPaymentPhase(
  tx: EntityManager,
  group: GrupoCompra,
  now: Date,
) {
  if (group.estado !== 'abierto' || now >= group.plazoAdhesion) return;
  if (!(await canManagePayments(tx, group))) return;
  if (!(await groupPaymentProgress(tx, group)).minimosReservados) return;
  const changes = {
    solanaLocalnet: true,
    estado: 'pago_abierto',
    pagoAbiertoEn: now,
    plazoPago:
      group.plazoPago && group.plazoPago > now
        ? group.plazoPago
        : new Date(now.getTime() + paymentWindowMs),
    actualizadoEn: now,
  };
  await tx.update(GrupoCompra, group.id, changes);
  Object.assign(group, changes);
}

export function paymentDeadline(
  group: Pick<GrupoCompra, 'estado' | 'plazoAdhesion' | 'plazoPago'>,
) {
  if (group.estado === 'abierto') return group.plazoAdhesion;
  if (group.estado === 'pago_abierto') return group.plazoPago;
  return null;
}

export function lamportsFor(total: string, rate: string) {
  if (!/^\d+(\.\d{1,7})?$/.test(total) || !/^[1-9]\d{0,19}$/.test(rate))
    return null;
  const [whole, fraction = ''] = total.split('.');
  const scale = 10_000_000n;
  const amount =
    (BigInt(whole) * scale + BigInt(fraction.padEnd(7, '0'))) * BigInt(rate);
  // Redondeo al lamport superior cuando la tasa de prueba produce una fracción.
  const lamports = (amount + scale - 1n) / scale;
  return lamports > 0n && lamports < 1n << 64n ? lamports.toString() : null;
}
