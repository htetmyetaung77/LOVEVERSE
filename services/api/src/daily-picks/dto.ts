import { DailyPickAction } from '@prisma/client';
import { IsEnum } from 'class-validator';

export class DailyPickActionDto {
  @IsEnum(DailyPickAction) action!: DailyPickAction;
}
