import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBase64,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';

export class PrepareSolanaPaymentDto {
  @ApiPropertyOptional({
    description:
      'Dirección verificada para participaciones previas sin billetera fijada.',
  })
  @IsOptional()
  @IsString()
  @Matches(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/)
  direccion?: string;
}

export class SubmitSolanaPaymentDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  intentoId!: string;

  @ApiProperty({
    description:
      'Transacción serializada en base64 con la firma de la billetera compradora.',
  })
  @IsBase64()
  @MaxLength(1644)
  transaccion!: string;
}

export class PreparedSolanaPaymentDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;
  @ApiProperty({ example: 'solana:localnet' })
  red!: string;
  @ApiProperty()
  direccion!: string;
  @ApiProperty()
  tesoreria!: string;
  @ApiProperty({ example: '25.0000000' })
  monto!: string;
  @ApiProperty({ example: 'BOB' })
  moneda!: string;
  @ApiProperty({ example: '25000000' })
  lamports!: string;
  @ApiProperty({
    example: '1000000',
    description: 'Lamports por unidad de la moneda de la oferta.',
  })
  tasaLamports!: string;
  @ApiProperty({ type: String, nullable: true, example: '5000' })
  comisionLamports!: string | null;
  @ApiProperty()
  referencia!: string;
  @ApiProperty()
  blockhash!: string;
  @ApiProperty({ example: '1500' })
  ultimaAlturaValida!: string;
  @ApiProperty({ type: String, format: 'date-time' })
  venceEn!: Date;
  @ApiProperty()
  anticipado!: boolean;
  @ApiProperty({ description: 'Transacción legacy sin firmar en base64.' })
  transaccion!: string;
}

class RefundStatusDto {
  @ApiProperty({ enum: ['aprobado', 'procesando', 'completado'] })
  estado!: string;
  @ApiProperty({ type: String, nullable: true })
  firma!: string | null;
  @ApiProperty({ type: String, nullable: true })
  motivo!: string | null;
}

export class SolanaPaymentStatusDto {
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  intentoId!: string | null;
  @ApiProperty()
  habilitado!: boolean;
  @ApiProperty()
  permitePreparar!: boolean;
  @ApiProperty()
  anticipado!: boolean;
  @ApiProperty({
    enum: ['preparado', 'enviado', 'confirmado', 'vencido', 'fallido'],
    nullable: true,
  })
  estado!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  venceEn!: Date | null;
  @ApiProperty({ type: String, nullable: true })
  monto!: string | null;
  @ApiProperty()
  moneda!: string;
  @ApiProperty({ type: String, nullable: true })
  lamports!: string | null;
  @ApiProperty({ type: String, nullable: true })
  tasaLamports!: string | null;
  @ApiProperty({ type: String, nullable: true })
  direccion!: string | null;
  @ApiProperty({ type: String, nullable: true })
  firma!: string | null;
  @ApiProperty({ type: String, nullable: true })
  motivo!: string | null;
  @ApiProperty({ type: RefundStatusDto, nullable: true })
  reembolso!: RefundStatusDto | null;
}
