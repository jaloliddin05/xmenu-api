import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';

/** PATCH /category/:id/activate and /product/:id/activate: a string or object here is 400, never a write (N-01). */
export class SetActiveDto {
  @ApiProperty({
    example: true,
    description: 'true shows the item in the menu, false hides it',
  })
  @IsBoolean()
  readonly is_active: boolean;
}
