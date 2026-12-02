import { ApiProperty } from '@nestjs/swagger';

/** POST /auth/customer/otp/request */
export class CustomerOtpRequestResponseDto {
  @ApiProperty({
    example: 60,
    description: 'Seconds until a new code may be requested',
  })
  resendAfter: number;

  @ApiProperty({ example: 6, description: 'Digits in the code (OTP_LENGTH)' })
  codeLength: number;

  @ApiProperty({
    example: false,
    description:
      'The SMS provider holds the message for moderation: the code may arrive late (the client offers Telegram at once, if the venue has it)',
  })
  deliveryDelayed: boolean;
}
