import { ApiProperty } from '@nestjs/swagger';
import { ValidateBy } from 'class-validator';
import { isValidSlug, SLUG_RULE } from '../domain/slug';

/** PUT /organization/:id/slug: the public address of the venue. */
export class UpdateSlugDto {
  @ApiProperty({
    description: `Public slug: ${SLUG_RULE}. Taken by another venue: 409 slug_taken`,
    example: 'cafe-example',
  })
  @ValidateBy({
    name: 'isSlug',
    validator: {
      validate: isValidSlug,
      defaultMessage: () => `slug: ${SLUG_RULE}`,
    },
  })
  readonly slug: string;
}
