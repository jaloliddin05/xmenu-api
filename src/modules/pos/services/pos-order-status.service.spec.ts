import { InvalidTransitionError } from 'src/modules/order/services/order-transition.service';
import type { PosDeliveryStatus, PosOrderInfo } from '../provider/pos-provider';
import { fakePosOrderWorld, INTEGRATION, ORDER } from './pos-order.fake';
import { PosOrderStatusService } from './pos-order-status.service';
import { PosOrderService } from './pos-order.service';

const info = (
  status: PosDeliveryStatus | null,
  over: Partial<PosOrderInfo> = {},
): PosOrderInfo => ({
  id: ORDER,
  creation: 'success',
  errorCode: null,
  status,
  number: '1042',
  courierName: null,
  ...over,
});

describe('PosOrderStatusService', () => {
  let t: ReturnType<typeof fakePosOrderWorld>;
  let orders: PosOrderService;
  let service: PosOrderStatusService;
  let env: NodeJS.ProcessEnv;
  let live: { order: jest.Mock };

  beforeEach(() => {
    live = { order: jest.fn(async () => undefined) };
    env = { ...process.env };
    t = fakePosOrderWorld();
    Object.assign(t.world.pos, { state: 'sent', attempts: 1 });
    orders = new PosOrderService(
      t.prisma as any,
      t.provider as any,
      t.keyring,
      t.transitions as any,
      t.restaurant as any,
      t.queue as any,
      t.alerts as any,
      t.streets as any,
    );
    service = new PosOrderStatusService(
      t.prisma as any,
      t.provider as any,
      t.keyring,
      orders,
      t.transitions as any,
      t.restaurant as any,
      t.queue as any,
      live as any,
    );
  });

  afterEach(() => {
    process.env = env;
  });

  const alerts = () => t.restaurant.alertPos.mock.calls.map((c: any[]) => c[1]);

  it('CookingStarted: "preparing", CookingCompleted: "ready" by actor pos; the same event again changes nothing', async () => {
    await service.apply(INTEGRATION, info('CookingStarted'));
    await service.apply(INTEGRATION, info('CookingCompleted'));
    await service.apply(INTEGRATION, info('CookingCompleted'));
    expect(t.transitions.transition).toHaveBeenCalledTimes(2);
    expect(t.transitions.transition).toHaveBeenNthCalledWith(1, {
      orderId: ORDER,
      to: 'preparing',
      actor: 'pos',
      note: 'iiko:CookingStarted',
    });
    expect(t.transitions.transition).toHaveBeenNthCalledWith(2, {
      orderId: ORDER,
      to: 'ready',
      actor: 'pos',
      note: 'iiko:CookingCompleted',
    });
    expect(t.journal).toEqual([
      'preparing:iiko:CookingStarted',
      'ready:iiko:CookingCompleted',
    ]);
    expect(t.world.pos.pos_status).toBe('CookingCompleted');
  });

  it('Unconfirmed: confirmed in iiko', async () => {
    await service.apply(INTEGRATION, info('Unconfirmed'));
    expect(t.provider.confirmOrder).toHaveBeenCalledWith(
      expect.anything(),
      'iiko-org',
      ORDER,
    );
    expect(t.transitions.transition).not.toHaveBeenCalled();
  });

  it('Unconfirmed again: asks again only when the first confirmation failed', async () => {
    t.provider.confirmOrder.mockRejectedValueOnce(new Error('503'));
    await service.apply(INTEGRATION, info('Unconfirmed'));
    await service.apply(INTEGRATION, info('Unconfirmed'));
    expect(t.provider.confirmOrder).toHaveBeenCalledTimes(2);
    // confirmed now: a third report changes nothing
    await service.apply(INTEGRATION, info('Unconfirmed'));
    expect(t.provider.confirmOrder).toHaveBeenCalledTimes(2);
  });

  it('iiko couriers: on the way with the courier name, then delivered', async () => {
    t.world.integration.courier_mode = 'iiko';
    t.world.order.status = 'ready';
    await service.apply(INTEGRATION, info('OnWay', { courierName: 'Bekzod' }));
    expect(t.world.order.status).toBe('on_the_way');
    expect(t.world.pos.courier_name).toBe('Bekzod');
    await service.apply(INTEGRATION, info('Delivered'));
    expect(t.world.order.status).toBe('completed');
    // Closed afterwards: already there
    await service.apply(INTEGRATION, info('Closed'));
    expect(t.transitions.transition).toHaveBeenCalledTimes(2);
    expect(t.restaurant.alertPos).not.toHaveBeenCalled();
  });

  it('Xmenu couriers: OnWay and Closed of iiko change nothing', async () => {
    t.world.order.status = 'ready';
    await service.apply(INTEGRATION, info('OnWay'));
    t.world.order.status = 'completed';
    await service.apply(INTEGRATION, info('Closed'));
    expect(t.transitions.transition).not.toHaveBeenCalled();
    expect(t.journal).toEqual(['iiko:OnWay', 'iiko:Closed']);
  });

  it('Cancelled in iiko: cancelled with the reason pos_cancelled and the operator alerted', async () => {
    await service.apply(INTEGRATION, info('Cancelled'));
    expect(t.transitions.transition).toHaveBeenCalledWith({
      orderId: ORDER,
      to: 'cancelled',
      actor: 'pos',
      note: 'iiko:Cancelled',
      reason: 'pos_cancelled',
    });
    expect(alerts()).toEqual([{ kind: 'cancelled' }]);
  });

  it('a status going back: journal and alert, the status and the last iiko status stay', async () => {
    t.world.pos.pos_status = 'CookingCompleted';
    t.world.order.status = 'ready';
    await service.apply(INTEGRATION, info('CookingStarted'));
    expect(t.transitions.transition).not.toHaveBeenCalled();
    expect(t.journal).toEqual(['iiko:CookingStarted:conflict']);
    expect(alerts()).toEqual([
      { kind: 'conflict', posStatus: 'CookingStarted' },
    ]);
    expect(t.world.pos.pos_status).toBe('CookingCompleted');
  });

  it('the transition is refused (the order moved meanwhile): journal and alert', async () => {
    t.transitions.transition.mockRejectedValueOnce(
      new InvalidTransitionError('cancelled', 'ready', 'final'),
    );
    await service.apply(INTEGRATION, info('CookingCompleted'));
    expect(t.journal).toEqual(['iiko:CookingCompleted:conflict']);
    expect(alerts()).toEqual([
      { kind: 'conflict', posStatus: 'CookingCompleted' },
    ]);
  });

  it('another integration, an unknown order, an order entered by hand: ignored', async () => {
    await service.apply('int-2', info('CookingCompleted'));
    await service.apply(INTEGRATION, info('CookingCompleted', { id: 'x' }));
    t.world.pos.state = 'manual';
    await service.apply(INTEGRATION, info('CookingCompleted'));
    expect(t.transitions.transition).not.toHaveBeenCalled();
  });

  it('an order still being sent: the creation result settles it first, then the status counts', async () => {
    Object.assign(t.world.pos, { state: 'sending', correlation_id: 'cid' });
    await service.apply(INTEGRATION, info('CookingCompleted'));
    expect(t.world.pos).toMatchObject({ state: 'sent', pos_number: '1042' });
    expect(t.world.order.status).toBe('ready');
  });

  it('DeliveryOrderError of an order being sent: the failure path (no status)', async () => {
    Object.assign(t.world.pos, { state: 'sending', correlation_id: 'cid' });
    await service.apply(
      INTEGRATION,
      info(null, { creation: 'error', errorCode: 'StopListedProduct' }),
    );
    expect(t.world.pos).toMatchObject({
      state: 'failed',
      error: 'pos_rejected_stop_list',
    });
  });

  it('a webhook event marks when iiko last spoke about the order; a check does not', async () => {
    await service.apply(INTEGRATION, info('WaitCooking'));
    const heard = t.world.pos.pos_event_at as Date;
    expect(heard).toBeInstanceOf(Date);
    t.world.pos.pos_event_at = null;
    await service.apply(INTEGRATION, info('CookingStarted'), 'check');
    expect(t.world.pos.pos_event_at).toBeNull();
  });

  it('the webhook of the status an own courier step asked for ends the step', async () => {
    Object.assign(t.world.pos, {
      delivered_push: 'on_way_sent',
      pos_status: 'Waiting',
    });
    t.world.order.status = 'completed';
    await service.apply(INTEGRATION, info('OnWay'));
    expect(t.world.pos.delivered_push).toBe('on_way');
    expect(t.queue.delivered).toHaveBeenCalledWith(ORDER, 'on_way');
  });

  describe('silence', () => {
    const MIN = 60_000;
    beforeEach(() => {
      Object.assign(t.world.pos, {
        pos_status: 'WaitCooking',
        sent_at: new Date(Date.now() - 20 * MIN),
      });
    });

    it('a webhook within the last 15 minutes puts the question off to 15 minutes after it, without asking iiko', async () => {
      const heard = Date.now() - 5 * MIN;
      t.world.pos.pos_event_at = new Date(heard);
      await service.silence(ORDER, 1);
      expect(t.provider.orders).not.toHaveBeenCalled();
      const [id, stage, delay, base] = t.queue.silence.mock.calls[0] as any[];
      expect([id, stage, base]).toEqual([ORDER, 1, heard]);
      expect(delay).toBeGreaterThan(9 * MIN);
      expect(delay).toBeLessThanOrEqual(10 * MIN);
    });

    it('quiet and nothing new in iiko: one more question an hour later, after it nothing', async () => {
      t.provider.orders.mockResolvedValue([info('WaitCooking')] as never);
      await service.silence(ORDER, 1);
      expect(t.provider.orders).toHaveBeenCalledWith(
        expect.anything(),
        'iiko-org',
        [ORDER],
      );
      expect(t.queue.silence).toHaveBeenCalledWith(
        ORDER,
        2,
        60 * MIN,
        expect.any(Number),
      );

      expect(live.order).not.toHaveBeenCalled();

      t.queue.silence.mockClear();
      await service.silence(ORDER, 2);
      expect(t.provider.orders).toHaveBeenCalledTimes(2);
      expect(t.queue.silence).not.toHaveBeenCalled();
      expect(t.restaurant.alertPos).not.toHaveBeenCalled();
      // quiet through both questions: the board shows it to the operator
      expect(live.order).toHaveBeenCalledTimes(1);
      expect(live.order).toHaveBeenCalledWith(
        expect.objectContaining({ id: ORDER, organization_id: 'org-1' }),
        'order.attention',
        { code: 'pos_silent' },
      );
    });

    it('the second question finding a change iiko did not send raises no pos_silent', async () => {
      t.provider.orders.mockResolvedValue([info('CookingStarted')] as never);
      await service.silence(ORDER, 2);
      expect(alerts()).toEqual([{ kind: 'statuses_late' }]);
      expect(live.order).not.toHaveBeenCalled();
    });

    it('a change iiko did not send: applied, the branch chat is told once, the order is followed further', async () => {
      t.provider.orders.mockResolvedValue([info('CookingCompleted')] as never);
      await service.silence(ORDER, 1);
      expect(t.world.order.status).toBe('ready');
      expect(alerts()).toEqual([{ kind: 'statuses_late' }]);
      expect(t.queue.silence).toHaveBeenCalledWith(
        ORDER,
        1,
        15 * MIN,
        expect.any(Number),
      );
      // the check is no webhook: the quiet time still counts from the last event
      expect(t.world.pos.pos_event_at ?? null).toBeNull();

      t.world.pos.pos_status = 'CookingCompleted';
      t.provider.orders.mockResolvedValue([info('Waiting')] as never);
      await service.silence(ORDER, 1);
      expect(t.world.pos.pos_status).toBe('Waiting');
      expect(alerts()).toHaveLength(1);
    });

    it('a finished order, an order not sent, a draft integration: nothing is asked', async () => {
      t.world.order.status = 'completed';
      await service.silence(ORDER, 1);
      t.world.order.status = 'accepted';
      t.world.pos.state = 'failed';
      await service.silence(ORDER, 1);
      t.world.pos.state = 'sent';
      t.world.integration.status = 'draft';
      await service.silence(ORDER, 1);
      expect(t.provider.orders).not.toHaveBeenCalled();
      expect(t.queue.silence).not.toHaveBeenCalled();
    });

    it('iiko does not answer: counted as nothing new', async () => {
      t.provider.orders.mockRejectedValue(new Error('down'));
      await expect(service.silence(ORDER, 1)).resolves.toBeUndefined();
      expect(t.queue.silence).toHaveBeenCalledWith(
        ORDER,
        2,
        60 * MIN,
        expect.any(Number),
      );
    });
  });
});
