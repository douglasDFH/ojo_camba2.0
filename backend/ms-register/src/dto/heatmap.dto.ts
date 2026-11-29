import { IsBoolean, IsIn, IsInt, IsOptional } from 'class-validator';
import { Type } from 'class-transformer';

/**
 * Resoluciones H3 que tienen columna en la tabla reportes (h3_res_8, _11, _13).
 * La resolución se interpola en el nombre de la columna del SQL, así que
 * cualquier otro valor debe rechazarse aquí y no llegar a la consulta.
 */
export const RESOLUCIONES_H3 = [8, 11, 13] as const;

export class HeatmapDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsIn(RESOLUCIONES_H3)
  resolution?: number;
}

export class HeatmapDetalladoDto extends HeatmapDto {
  @IsOptional()
  @IsBoolean()
  solo_activos?: boolean;
}
