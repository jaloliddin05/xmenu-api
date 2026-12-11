import { PaymentTransactionStatus, Prisma } from '@prisma/client';

/**
 * Buyurtma qatorini tranzaksiya oxirigacha bloklaydi (SELECT ... FOR UPDATE).
 * To'lov webhook'i, mijoz bekor qilishi va avto-muddat bir vaqtda kelganda
 * ular navbat bilan ishlaydi — "pul olindi, lekin buyurtma bekor" holati
 * bo'lmaydi.
 */
export async function lockOrder(
  tx: Prisma.TransactionClient,
  orderId: string,
): Promise<void> {
  await tx.$queryRaw`SELECT id FROM customer_order WHERE id = ${orderId} FOR UPDATE`;
}

/**
 * Locks a payment row until the end of the transaction and returns its status as it is now. Taken after lockOrder:
 * two Click Completes of one payment then see each other's result (audit B-02).
 */
export async function lockPayment(
  tx: Prisma.TransactionClient,
  seq: number,
): Promise<PaymentTransactionStatus | null> {
  const rows = await tx.$queryRaw<{ status: PaymentTransactionStatus }[]>`
    SELECT status::text AS status FROM order_payment WHERE seq = ${seq} FOR UPDATE`;
  return rows[0]?.status ?? null;
}
