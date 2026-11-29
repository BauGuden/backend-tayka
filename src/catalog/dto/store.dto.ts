import { Transform } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const integer = ({ value }: { value: unknown }) =>
  typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;

export class CreateStoreDto {
  @Transform(trim)
  @IsString()
  @Length(2, 220)
  nombreComercial!: string;

  @IsUUID()
  ciudadId!: string;
}

export class PublishProductDto {
  @IsUUID('4')
  operacionId!: string;

  @IsUUID()
  categoriaId!: string;

  @Transform(trim)
  @IsString()
  @Length(2, 220)
  nombre!: string;

  @Transform(trim)
  @IsString()
  @Length(3, 3000)
  descripcion!: string;

  @IsIn(['pieza', 'caja', 'paquete'])
  unidad!: 'pieza' | 'caja' | 'paquete';

  @Matches(/^(?!0+(?:\.0+)?$)\d{1,10}(?:\.\d{1,2})?$/)
  precio!: string;

  @Transform(integer)
  @IsInt()
  @Min(2)
  @Max(100000)
  unidades!: number;

  @Transform(integer)
  @IsInt()
  @Min(2)
  @Max(100000)
  compradores!: number;

  @Transform(integer)
  @IsInt()
  @Min(1)
  @Max(7)
  dias!: number;
}
