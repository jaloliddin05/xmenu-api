import { applyDecorators, SetMetadata } from '@nestjs/common';
import { ApiForbiddenResponse, ApiHeader } from '@nestjs/swagger';

export const STEP_UP_KEY = 'STEP_UP';

/**
 * Critical owner actions: each needs a fresh password (step-up) for this very action and is written to
 * staff_auth_event. No SMS to the owner: DevSMS sends only codes (OwnerSecurityNotifier).
 */
export const STEP_UP_ACTIONS = [
  'payment_keys_changed',
  'telegram_bot_changed',
  'telegram_bot_removed',
  'iiko_key_changed',
  'iiko_disconnected',
  'organization_deleted',
  'account_deleted',
  'refund_marked_manual',
  'operator_invited',
  'operator_revoked',
  'domain_added',
  'domain_verified',
  'slug_changed',
] as const;
export type StepUpAction = (typeof STEP_UP_ACTIONS)[number];

/**
 * The route needs `X-Step-Up-Token` from `POST /auth/step-up` (StepUpGuard, global, after StaffAccessGuard); after a
 * successful answer StepUpAuditInterceptor logs the action and queues the SMS to the owner.
 */
export const StepUp = (action: StepUpAction) =>
  applyDecorators(
    SetMetadata(STEP_UP_KEY, action),
    ApiHeader({
      name: 'X-Step-Up-Token',
      required: true,
      description:
        'Token from POST /auth/step-up for this action (5 minutes, this login only); missing, invalid, expired or issued for another action: 403 step_up_required with details.action',
    }),
    ApiForbiddenResponse({
      description:
        'step_up_required: confirm the action with the password (POST /auth/step-up with details.action)',
    }),
  );
