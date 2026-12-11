import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { OrderTransitionService } from 'src/modules/order/services/order-transition.service';
import {
  ClickProtocol,
  ClickRequest,
  clickSign,
} from '../domain/click-protocol';
import { PaymeProtocol } from '../domain/payme-protocol';
import { RefundProcessor } from '../services/refund.processor';
import { PrismaClickStore } from './prisma-click.store';
import { PrismaPaymeStore } from './prisma-payme.store';

/**
 * Payment webhooks that arrive twice at once, on a real PostgreSQL (audit B-02): a paid payment never turns
 * cancelled, the second answer is a success, the order moves once. And a refund with nothing paid to return goes to
 * a person. Runs where DATABASE_URL points at an xmenu_* database.
 */
const url = /\/xmenu_[^/?]*(\?.*)?$/.test(process.env.DATABASE_URL ?? '')
  ? process.env.DATABASE_URL
  : undefined;
const describeDb = url ? describe : describe.skip;

const SECRET = 'click-secret';
const SERVICE = '777';
const TOTAL = 113_000;

describeDb('payment races (PostgreSQL)', () => {
  let prisma: PrismaClient;
  let transitions: OrderTransitionService;
  let orgId: string;
  let branchId: string;
  let customerId: string;
  let number = 1;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasourceUrl: url });
    transitions = new OrderTransitionService(
      prisma as any,
      {} as any,
      { refreshMessage: jest.fn(async () => undefined) } as any,
      { notifyStatus: jest.fn(async () => undefined) } as any,
      {} as any,
      { notify: jest.fn(async () => undefined) } as any,
      { alert: jest.fn(async () => undefined) } as any,
    );
    jest
      .spyOn(transitions, 'dispatchEffects')
      .mockImplementation(() => undefined);

    const org = await prisma.organization.create({
      data: { name: `race-${randomUUID().slice(0, 8)}` },
    });
    orgId = org.id;
    branchId = (
      await prisma.branch.create({
        data: {
          organization_id: orgId,
          title: 'B',
          address: 'A',
          latitude: 41.3,
          longitude: 69.2,
        },
      })
    ).id;
    customerId = (
      await prisma.customer.create({
        data: { organization_id: orgId, phone: '+998900000004' },
      })
    ).id;
  });
  afterAll(async () => {
    await prisma.organization.delete({ where: { id: orgId } });
    await prisma.$disconnect();
  });

  function order(
    method: 'click' | 'payme',
    over: Record<string, unknown> = {},
  ) {
    return prisma.customer_order.create({
      data: {
        number: number++,
        organization_id: orgId,
        customer_id: customerId,
        branch_id: branchId,
        status: 'awaiting_payment',
        fulfillment: 'pickup',
        idempotency_key: randomUUID(),
        request_hash: 'h',
        phone: '+998900000004',
        payment_method: method,
        payment_status: 'pending',
        currency: 'UZS',
        subtotal: TOTAL,
        total: TOTAL,
        ...over,
      },
    });
  }

  const click = () =>
    new ClickProtocol(new PrismaClickStore(prisma as any, transitions, orgId), {
      serviceId: SERVICE,
      secretKey: SECRET,
    });

  /** Click's ids are unique per transaction: one per order here */
  function clickReq(
    orderId: string,
    action: '0' | '1',
    prepareId?: number,
  ): ClickRequest {
    const r: ClickRequest = {
      click_trans_id: orderId.replace(/\D/g, '').slice(0, 15),
      service_id: SERVICE,
      click_paydoc_id: orderId.replace(/\D/g, '').slice(-9),
      merchant_trans_id: orderId,
      ...(prepareId !== undefined
        ? { merchant_prepare_id: String(prepareId) }
        : {}),
      amount: String(TOTAL),
      action,
      error: '0',
      sign_time: '2026-12-11 10:00:00',
    };
    r.sign_string = clickSign(r, SECRET);
    return r;
  }

  const entriesTo = (orderId: string, status: string) =>
    prisma.order_status_event.count({
      where: { order_id: orderId, to_status: status as any },
    });

  it('Click: two Completes of one payment at once: paid once, both answers success', async () => {
    const o = await order('click');
    const prepare = await click().handle('prepare', clickReq(o.id, '0'));
    expect(prepare.error).toBe(0);
    const seq = prepare.merchant_prepare_id!;

    const answers = await Promise.all([
      click().handle('complete', clickReq(o.id, '1', seq)),
      click().handle('complete', clickReq(o.id, '1', seq)),
    ]);

    for (const a of answers)
      expect(a).toMatchObject({ error: 0, merchant_confirm_id: seq });
    const payment = await prisma.order_payment.findUniqueOrThrow({
      where: { seq },
    });
    expect(payment.status).toBe('paid');
    const after = await prisma.customer_order.findUniqueOrThrow({
      where: { id: o.id },
    });
    expect(after).toMatchObject({
      status: 'pending_acceptance',
      payment_status: 'paid',
    });
    expect(await entriesTo(o.id, 'pending_acceptance')).toBe(1);
  });

  it('Click: an order cancelled between Prepare and Complete: no money, the payment is cancelled from created', async () => {
    const o = await order('click');
    const prepare = await click().handle('prepare', clickReq(o.id, '0'));
    const seq = prepare.merchant_prepare_id!;
    await prisma.customer_order.update({
      where: { id: o.id },
      data: { status: 'cancelled', payment_status: 'cancelled' },
    });

    const done = await click().handle('complete', clickReq(o.id, '1', seq));
    expect(done.error).toBe(-9);
    expect(
      (await prisma.order_payment.findUniqueOrThrow({ where: { seq } })).status,
    ).toBe('cancelled');
  });

  it('Payme: two PerformTransactions at once: performed once, both answers the same', async () => {
    const o = await order('payme');
    const payme = () =>
      new PaymeProtocol(
        new PrismaPaymeStore(prisma as any, transitions, orgId),
      );
    const paymeId = randomUUID().replace(/-/g, '').slice(0, 24);
    const created: any = await payme().handle({
      id: 1,
      method: 'CreateTransaction',
      params: {
        id: paymeId,
        time: Date.now(),
        amount: TOTAL * 100,
        account: { order_id: o.id },
      },
    });
    expect(created.result.state).toBe(1);

    const perform = () =>
      payme().handle({
        id: 2,
        method: 'PerformTransaction',
        params: { id: paymeId },
      });
    const answers: any[] = await Promise.all([perform(), perform()]);

    for (const a of answers) expect(a.result?.state).toBe(2);
    expect(answers[1].result).toEqual(answers[0].result);
    const after = await prisma.customer_order.findUniqueOrThrow({
      where: { id: o.id },
    });
    expect(after).toMatchObject({
      status: 'pending_acceptance',
      payment_status: 'paid',
    });
    expect(await entriesTo(o.id, 'pending_acceptance')).toBe(1);
  });

  it('a refund with no paid payment is never "refunded": refund_manual / provider_unknown and the alert', async () => {
    const o = await order('click', {
      status: 'cancelled',
      payment_status: 'refund_pending',
      refund_requested_at: new Date(),
      payments: {
        create: {
          provider: 'click',
          amount: TOTAL,
          status: 'cancelled',
          provider_transaction_id: randomUUID(),
          provider_payment_id: '1001',
        },
      },
    });
    const alerts = { refundManual: jest.fn(async () => undefined) };
    const guest = { notifyRefunded: jest.fn(async () => undefined) };
    const processor = new RefundProcessor(
      prisma as any,
      {} as any,
      alerts as any,
      guest as any,
      {} as any,
    );

    await processor.process({
      name: 'refund',
      data: { orderId: o.id },
      attemptsMade: 0,
      opts: { attempts: 5 },
    } as any);

    const after = await prisma.customer_order.findUniqueOrThrow({
      where: { id: o.id },
    });
    expect(after).toMatchObject({
      payment_status: 'refund_manual',
      refund_manual_reason: 'provider_unknown',
      refunded_at: null,
    });
    expect(alerts.refundManual).toHaveBeenCalledWith(o.id);
    expect(guest.notifyRefunded).not.toHaveBeenCalled();
  });
});
