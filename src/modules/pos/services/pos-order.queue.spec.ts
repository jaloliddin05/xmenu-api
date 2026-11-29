import {
  POS_COMMAND_CHECK_AFTER_MS,
  POS_EVENT_ATTEMPTS,
  POS_SILENCE_LAST_MS,
  POS_SILENCE_MS,
  PosOrderQueue,
} from './pos-order.queue';

describe('PosOrderQueue.event', () => {
  const info = {
    id: 'order-1',
    creation: 'success' as const,
    errorCode: null,
    status: 'Unconfirmed' as const,
    number: '7',
    courierName: null,
  };

  it('queues the webhook order event with retries, one job per event', async () => {
    const add = jest.fn(async () => undefined);
    const queue = new PosOrderQueue({
      enabled: true,
      posOrderQueue: { add },
    } as any);
    await expect(queue.event('int-1', info, 'abc')).resolves.toBe(true);
    expect(add).toHaveBeenCalledWith(
      'event',
      { integrationId: 'int-1', event: info },
      expect.objectContaining({
        jobId: 'pos-event-int-1-abc',
        attempts: POS_EVENT_ATTEMPTS,
        backoff: { type: 'exponential', delay: 5_000 },
      }),
    );
  });

  it('without queues: false, the caller handles it in the request', async () => {
    const queue = new PosOrderQueue({ enabled: false } as any);
    await expect(queue.event('int-1', info, 'abc')).resolves.toBe(false);
  });
});

describe('PosOrderQueue one-shot checks', () => {
  const setup = () => {
    const add = jest.fn(async () => undefined);
    const getJobSchedulers = jest.fn(async () => [
      { key: 'pos-poll-int-1' },
      { key: 'pos-poll-int-2' },
      { key: 'something-else' },
    ]);
    const removeJobScheduler = jest.fn(async () => true);
    const queue = new PosOrderQueue({
      enabled: true,
      posOrderQueue: { add, getJobSchedulers, removeJobScheduler },
    } as any);
    return { queue, add, removeJobScheduler };
  };

  it('the create command is asked once, a minute later', async () => {
    const { queue, add } = setup();
    await queue.check('o-1', 'cid');
    expect(add).toHaveBeenCalledWith(
      'check',
      { orderId: 'o-1', correlationId: 'cid' },
      { jobId: 'pos-check-o-1-cid', delay: POS_COMMAND_CHECK_AFTER_MS },
    );
    expect(POS_COMMAND_CHECK_AFTER_MS).toBe(60_000);
  });

  it('a delivery status command is asked once, a minute later; the next step is its own job', async () => {
    const { queue, add } = setup();
    await queue.deliveredCheck('o-1', 'c-onway');
    await queue.delivered('o-1', 'on_way');
    expect(add.mock.calls).toEqual([
      [
        'delivered-check',
        { orderId: 'o-1', correlationId: 'c-onway' },
        {
          jobId: 'pos-delivered-check-o-1-c-onway',
          delay: POS_COMMAND_CHECK_AFTER_MS,
        },
      ],
      [
        'delivered',
        { orderId: 'o-1' },
        { jobId: 'pos-delivered-o-1-on_way', delay: 0 },
      ],
    ]);
  });

  it('the silence check: the same wait queued twice is one job, an overdue one goes at once', async () => {
    const { queue, add } = setup();
    await queue.silence('o-1', 1, POS_SILENCE_MS, 1000);
    await queue.silence('o-1', 2, -5, 2000);
    expect(add.mock.calls).toEqual([
      [
        'silence',
        { orderId: 'o-1', stage: 1 },
        { jobId: 'pos-silence-o-1-1-1000', delay: POS_SILENCE_MS },
      ],
      [
        'silence',
        { orderId: 'o-1', stage: 2 },
        { jobId: 'pos-silence-o-1-2-2000', delay: 0 },
      ],
    ]);
    expect([POS_SILENCE_MS, POS_SILENCE_LAST_MS]).toEqual([
      15 * 60_000,
      60 * 60_000,
    ]);
  });

  it('the 5-minute status poll schedulers of an older version are removed, nothing else', async () => {
    const { queue, removeJobScheduler } = setup();
    await expect(queue.removeLegacyPollSchedulers()).resolves.toBe(2);
    expect(removeJobScheduler.mock.calls).toEqual([
      ['pos-poll-int-1'],
      ['pos-poll-int-2'],
    ]);
  });
});
