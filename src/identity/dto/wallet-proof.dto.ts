import { ApiProperty } from '@nestjs/swagger';
import { Matches } from 'class-validator';

export class WalletAddressDto {
  @ApiProperty({
    description: 'Dirección pública de Solana codificada en base58',
  })
  @Matches(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/)
  direccion!: string;
}

export class WalletProofDto extends WalletAddressDto {
  @ApiProperty({
    description: 'Firma Ed25519 del mensaje original, en base64url',
  })
  @Matches(/^[\w-]{86}$/)
  firma!: string;
}

export class MobileChallengeDto extends WalletAddressDto {
  @ApiProperty({
    description: 'Vínculo temporal creado por la cuenta autenticada',
  })
  @Matches(/^[\w-]{43}$/)
  ticket!: string;
}

export class MobileProofDto extends WalletProofDto {
  @ApiProperty({
    description: 'Vínculo temporal creado por la cuenta autenticada',
  })
  @Matches(/^[\w-]{43}$/)
  ticket!: string;
}
