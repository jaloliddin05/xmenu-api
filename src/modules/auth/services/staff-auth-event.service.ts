import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/modules/_prisma/prisma.service';
import { maskPhone } from 'src/infra/helper/auth/customer-validators';
import type { RequestCtx } from './customer-auth-event.service';
import type { StepUpAction } from '../step-up/step-up.decorator';

export type StaffAuthEventType =
  | 'staff_otp_requested'
  | 'staff_otp_send_failed'
  | 'staff_otp_failed'
  | 'staff_otp_locked'
  | 'staff_registered'
  | 'staff_login'
  | 'staff_login_failed'
  | 'staff_login_locked'
  | 'staff_logout'
  | 'staff_refresh_reuse_detected'
  | 'staff_password_reset_requested'
  | 'staff_password_reset'
  | 'staff_password_changed'
  | 'staff_session_revoked'
  | 'staff_sessions_revoked_all'
  | 'staff_invited'
  // Invitation of a phone that already has an account or another venue's invitation: nothing created, same answer
  | 'staff_invite_refused'
  | 'staff_invite_code_requested'
  | 'staff_invite_accepted'
  | 'staff_disabled'
  | 'staff_step_up'
  | 'staff_step_up_failed'
  // Critical owner actions (@StepUp), meta: { action, provider? }
  | `staff_${StepUpAction}`;

/** Owner auth audit: DB row + structured log. Codes, passwords, tokens and full phones are never written. */
@Injectable()
export class StaffAuthEventService {
  private readonly logger = new Logger('StaffAuthEvent');

  constructor(private readonly prisma: PrismaService) {}

  async log(
    type: StaffAuthEventType,
    ctx: RequestCtx,
    data: {
      userId?: string;
      organizationId?: string;
      phone?: string;
      meta?: Record<string, unknown>;
    } = {},
  ): Promise<void> {
    const phone_masked = maskPhone(data.phone);
    this.logger.log(
      JSON.stringify({
        type,
        user_id: data.userId,
        organization_id: data.organizationId,
        phone: phone_masked,
        ip: ctx.ip,
      }),
    );
    try {
      await this.prisma.staff_auth_event.create({
        data: {
          type,
          user_id: data.userId ?? null,
          organization_id: data.organizationId ?? null,
          phone_masked,
          ip: ctx.ip || null,
          user_agent: ctx.userAgent || null,
          meta: data.meta as Prisma.InputJsonObject | undefined,
        },
      });
    } catch (err) {
      // A failed audit write must not break authentication
      this.logger.warn(`audit not written: ${(err as Error)?.message}`);
    }
  }
}
