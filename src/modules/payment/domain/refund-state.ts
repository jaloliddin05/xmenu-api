import type { Prisma } from '@prisma/client';

/** Reasons a refund waits for a person (docs/PAYMENTS.md, "Статусы оплаты") */
export type RefundManualReason =
  | 'payme_cabinet'
  | 'provider_rejected'
  | 'retries_exhausted'
  | 'provider_unknown';

/** The order's money came back: through the provider, or a person marked it returned by hand */
export function refundedData(
  at: Date,
  manual?: { staffId: string; note: string | null },
): Prisma.customer_orderUpdateManyMutationInput {
  return {
    payment_status: 'refunded',
    refund_source: manual ? 'manual' : 'provider',
    refunded_at: at,
    refunded_by_staff_id: manual?.staffId ?? null,
    refund_note: manual?.note ?? null,
  };
}

/** The money did not come back by itself: a person returns it */
export const refundManualData = (
  reason: RefundManualReason,
): Prisma.customer_orderUpdateManyMutationInput => ({
  payment_status: 'refund_manual',
  refund_manual_reason: reason,
});
