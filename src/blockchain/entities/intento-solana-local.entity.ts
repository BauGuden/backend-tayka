import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity({
  schema: 'blockchain',
  name: 'intentos_solana_local',
  synchronize: false,
})
export class IntentoSolanaLocal {
  @PrimaryColumn('uuid')
  id!: string;

  @Column('uuid')
  obligacionId!: string;

  @Column('uuid', { nullable: true })
  reembolsoId!: string | null;

  @Column('varchar')
  estado!: 'preparado' | 'enviado' | 'confirmado' | 'vencido' | 'fallido';

  @Column('varchar')
  referencia!: string;

  @Column('varchar')
  genesis!: string;

  @Column('varchar')
  identidad!: string;

  @Column('varchar')
  origen!: string;

  @Column('varchar')
  destino!: string;

  @Column('numeric')
  lamports!: string;

  @Column('numeric')
  tasaLamports!: string;

  @Column('varchar')
  blockhash!: string;

  @Column('bigint')
  alturaLimite!: string;

  @Column('bigint')
  slotPreparacion!: string;

  @Column('timestamptz')
  venceEn!: Date;

  @Column('boolean')
  anticipado!: boolean;

  @Column('text')
  transaccionSinFirma!: string;

  @Column('text', { nullable: true })
  transaccionFirmada!: string | null;

  @Column('varchar', { nullable: true })
  firma!: string | null;

  @Column('boolean')
  fueraDePlazo!: boolean;

  @Column('text', { nullable: true })
  motivo!: string | null;

  @Column('timestamptz')
  creadoEn!: Date;
}
