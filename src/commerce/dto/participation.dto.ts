import { ApiProperty } from '@nestjs/swagger';
import { IsUUID, Matches } from 'class-validator';
import { WalletAddressDto } from '../../identity/dto/wallet-proof.dto';

export class ParticipationDto extends WalletAddressDto {
  @ApiProperty({
    example: '2',
    description: 'Cantidad en la unidad de la oferta',
  })
  @Matches(/^(?!0+(?:\.0+)?$)\d{1,13}(?:\.\d{1,3})?$/)
  cantidad!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  destinoId!: string;
}
