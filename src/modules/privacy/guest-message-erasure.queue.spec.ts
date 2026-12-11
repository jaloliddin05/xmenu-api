import {
  GUEST_MESSAGE_ERASURE_ATTEMPTS,
  GuestMessageErasureQueue,
} from './guest-message-erasure.queue';

function withQueues<T>(value: string | undefined, fn: () => T): T {
  const before = process.env.ORDER_QUEUES;
  if (value === undefined) delete process.env.ORDER_QUEUES;
  else process.env.ORDER_QUEUES = value;
  try {
    return fn();
  } finally {
    if (before === undefined) delete process.env.ORDER_QUEUES;
    else process.env.ORDER_QUEUES = before;
  }
}

describe('GuestMessageErasureQueue', () => {
  it('queues one job per order, keyed by the order', async () => {
    const queue = withQueues(undefined, () => new GuestMessageErasureQueue());
    const addBulk = jest.fn(async () => []);
    (queue as unknown as { queue: unknown }).queue = { addBulk };

    expect(await queue.enqueue(['o1', 'o2'])).toBe(2);
    expect(addBulk).toHaveBeenCalledWith([
      { name: 'erase', data: { orderId: 'o1' }, opts: { jobId: 'erase-o1' } },
      { name: 'erase', data: { orderId: 'o2' }, opts: { jobId: 'erase-o2' } },
    ]);
    expect(await queue.enqueue([])).toBe(0);
    expect(addBulk).toHaveBeenCalledTimes(1);
    expect(GUEST_MESSAGE_ERASURE_ATTEMPTS).toBeGreaterThan(1);
  });

  it('queues nothing with ORDER_QUEUES=off', async () => {
    const queue = withQueues('off', () => new GuestMessageErasureQueue());
    expect(queue.enabled).toBe(false);
    expect(await queue.enqueue(['o1'])).toBe(0);
    expect((queue as unknown as { queue?: unknown }).queue).toBeUndefined();
  });
});
