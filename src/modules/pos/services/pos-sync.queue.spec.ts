import { PosSyncQueue } from './pos-sync.queue';

describe('PosSyncQueue schedulers', () => {
  const NIGHTLY = { pattern: '0 4 * * *', tz: 'Asia/Tashkent' };

  const setup = (sent: unknown[] = []) => {
    const upsertJobScheduler = jest.fn(async () => undefined);
    const removeJobScheduler = jest.fn(async () => undefined);
    const prisma = {
      pos_integration: {
        findMany: jest.fn(async () => [{ id: 'int-1' }, { id: 'int-2' }]),
      },
      pos_order: { findMany: jest.fn(async () => sent) },
    };
    const orders = {
      removeLegacyPollSchedulers: jest.fn(async () => 2),
      silence: jest.fn(async () => undefined),
    };
    const sync = new PosSyncQueue(
      prisma as any,
      {} as any,
      {} as any,
      orders as any,
    );
    (sync as any).queue = { upsertJobScheduler, removeJobScheduler };
    return { sync, prisma, orders, upsertJobScheduler, removeJobScheduler };
  };

  it('enabling schedules the nightly import, nothing on a timer for the orders', async () => {
    const { sync, orders, upsertJobScheduler } = setup();
    await sync.schedule('int-1');
    expect(upsertJobScheduler).toHaveBeenCalledWith('pos-menu-int-1', NIGHTLY, {
      name: 'menu',
      data: { integrationId: 'int-1', nightly: true },
    });
    expect(upsertJobScheduler).toHaveBeenCalledTimes(1);
    expect(orders.silence).not.toHaveBeenCalled();
  });

  it('disabling removes the nightly import', async () => {
    const { sync, removeJobScheduler } = setup();
    await sync.unschedule('int-1');
    expect(removeJobScheduler).toHaveBeenCalledWith('pos-menu-int-1');
  });

  it('on start: the nightly import replaces the old interval under the same id, the old status polls go', async () => {
    const { sync, prisma, orders, upsertJobScheduler } = setup();
    await sync.rescheduleAll();
    expect(prisma.pos_integration.findMany).toHaveBeenCalledWith({
      where: { status: { in: ['active', 'needs_reconnect'] } },
      select: { id: true },
    });
    expect(
      upsertJobScheduler.mock.calls.map((c: any[]) => [c[0], c[1]]),
    ).toEqual([
      ['pos-menu-int-1', NIGHTLY],
      ['pos-menu-int-2', NIGHTLY],
    ]);
    expect(orders.removeLegacyPollSchedulers).toHaveBeenCalledTimes(1);
  });

  it('on start every sent unfinished order gets its silence check back, counted from the last event', async () => {
    const now = Date.now();
    const heard = new Date(now - 5 * 60_000);
    const sentAt = new Date(now - 40 * 60_000);
    const { sync, prisma, orders } = setup([
      { order_id: 'o-1', pos_event_at: heard, sent_at: sentAt },
      { order_id: 'o-2', pos_event_at: null, sent_at: sentAt },
    ]);
    await sync.rescheduleAll();
    expect(prisma.pos_order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          state: 'sent',
          integration_id: { in: ['int-1', 'int-2'] },
        }),
      }),
    );
    const calls = orders.silence.mock.calls as unknown as [
      string,
      number,
      number,
      number,
    ][];
    expect(calls.map((c) => [c[0], c[1], c[3]])).toEqual([
      ['o-1', 1, heard.getTime()],
      ['o-2', 1, sentAt.getTime()],
    ]);
    // ten minutes left for the first; the second is overdue and goes at once
    expect(calls[0][2]).toBeGreaterThan(9 * 60_000);
    expect(calls[1][2]).toBeLessThan(0);
  });

  it('a requested menu import has one id and does not keep it after it failed', async () => {
    const { sync } = setup();
    const add = jest.fn(async () => undefined);
    (sync as any).queue = { add };
    await sync.enqueue('menu', 'int-1');
    await sync.enqueue('stop-list', 'int-1');
    expect(add).toHaveBeenNthCalledWith(
      1,
      'menu',
      { integrationId: 'int-1' },
      { jobId: 'pos-menu-now-int-1', removeOnFail: true },
    );
    // a stop list job is never collapsed
    expect(add).toHaveBeenNthCalledWith(
      2,
      'stop-list',
      { integrationId: 'int-1' },
      {},
    );
  });

  it('a stop list job tells the iiko screen when it is done, also when it failed', async () => {
    const { sync } = setup();
    const live = { orgChanged: jest.fn(async () => undefined) };
    const refresh = jest.fn(async () => undefined);
    (sync as any).live = live;
    (sync as any).stopList = { refresh };
    (sync as any).prisma = {
      pos_integration: {
        findUnique: jest.fn(async () => ({ organization_id: 'org' })),
      },
    };
    await sync.run('stop-list', 'int-1');
    expect(live.orgChanged).toHaveBeenCalledWith('org', ['pos']);

    live.orgChanged.mockClear();
    refresh.mockRejectedValueOnce(new Error('iiko down'));
    await expect(sync.run('stop-list', 'int-1')).rejects.toThrow('iiko down');
    expect(live.orgChanged).toHaveBeenCalledWith('org', ['pos']);
  });

  it('only the nightly import may skip an unchanged menu; the button and a price refusal import in full', async () => {
    const { sync } = setup();
    const row = { id: 'int-1', organization_id: 'org', status: 'active' };
    const menu = { import: jest.fn(async () => undefined) };
    (sync as any).menu = menu;
    (sync as any).stopList = { refresh: jest.fn(async () => undefined) };
    (sync as any).prisma = {
      pos_integration: { findUnique: jest.fn(async () => row) },
    };
    await sync.run('menu', 'int-1', { nightly: true });
    await sync.run('menu', 'int-1');
    expect(menu.import.mock.calls).toEqual([
      [row, { skipUnchanged: true }],
      [row, { skipUnchanged: false }],
    ]);
  });
});
