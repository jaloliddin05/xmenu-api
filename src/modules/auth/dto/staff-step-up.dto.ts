import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { STEP_UP_ACTIONS } from '../step-up/step-up.decorator';
import type { StepUpAction } from '../step-up/step-up.decorator';

export class StaffStepUpDto {
  @ApiProperty({ description: 'Current password of the owner' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(72)
  readonly password: string;

  @ApiProperty({
    enum: STEP_UP_ACTIONS,
    description:
      'The critical action to confirm (details.action of 403 step_up_required); the token opens only this action',
  })
  @IsIn(STEP_UP_ACTIONS)
  readonly action: StepUpAction;
}

export class StaffStepUpTokenDto {
  @ApiProperty({
    description:
      'Send as X-Step-Up-Token on the confirmed action; valid for this login and this action only, any number of times until it expires',
  })
  stepUpToken: string;

  @ApiProperty({ example: 300, description: 'Seconds until it expires' })
  expiresIn: number;
}
