import { Injectable } from '@nestjs/common';
import type { RequestCtx } from '../services/customer-auth-event.service';
import { StaffAuthEventService } from '../services/staff-auth-event.service';
import type { StepUpAction } from './step-up.decorator';

export interface CriticalActor {
  id: string;
  phone?: string | null;
  organization?: { id: string; name?: string | null } | null;
}

/**
 * After a critical owner action: an audit row (what changed, never the values). No SMS to the owner: DevSMS sends
 * only codes (universal OTP), so the notice waits for a provider that carries free text.
 */
@Injectable()
export class OwnerSecurityNotifier {
  constructor(private readonly events: StaffAuthEventService) {}

  async notify(
    action: StepUpAction,
    actor: CriticalActor,
    ctx: RequestCtx,
    provider?: string,
  ): Promise<void> {
    await this.events.log(`staff_${action}`, ctx, {
      userId: actor.id,
      organizationId: actor.organization?.id,
      meta: provider ? { action, provider } : { action },
    });
  }
}
