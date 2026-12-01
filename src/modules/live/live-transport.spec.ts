import { EventEmitter } from 'events';
import type { Redis } from 'ioredis';
import { RedisLiveTransport } from './live-transport';

/** The subscriber connection: ioredis emits these events itself; the test plays a Redis restart. */
function fakeRedis() {
  const sub = Object.assign(new EventEmitter(), {
    psubscribe: jest.fn(async () => 2),
    quit: jest.fn(async () => 'OK'),
  });
  const redis = { duplicate: jest.fn(() => sub) };
  return { redis: redis as unknown as Redis, sub };
}

describe('RedisLiveTransport subscriber', () => {
  const handlers = () => ({
    event: jest.fn(),
    control: jest.fn(),
    reconnected: jest.fn(),
  });

  it('the first `ready` is the initial connect, not a gap', async () => {
    const { redis, sub } = fakeRedis();
    const h = handlers();
    await new RedisLiveTransport(redis).listen(h);
    sub.emit('ready');
    expect(h.reconnected).not.toHaveBeenCalled();
    expect(sub.psubscribe).toHaveBeenCalledWith('live:org:*', 'live:ctl:*');
  });

  it('`ready` after `reconnecting` (or a closed connection) reports the gap once', async () => {
    const { redis, sub } = fakeRedis();
    const h = handlers();
    await new RedisLiveTransport(redis).listen(h);
    sub.emit('close');
    sub.emit('reconnecting', 100);
    sub.emit('ready');
    expect(h.reconnected).toHaveBeenCalledTimes(1);
    sub.emit('ready');
    expect(h.reconnected).toHaveBeenCalledTimes(1);
    sub.emit('reconnecting', 200);
    sub.emit('ready');
    expect(h.reconnected).toHaveBeenCalledTimes(2);
  });

  it('routes venue events and control messages', async () => {
    const { redis, sub } = fakeRedis();
    const h = handlers();
    await new RedisLiveTransport(redis).listen(h);
    sub.emit('pmessage', 'live:org:*', 'live:org:o-1', '1-0 {"a":1}');
    sub.emit('pmessage', 'live:ctl:*', 'live:ctl:close', 'org:o-1');
    expect(h.event).toHaveBeenCalledWith('o-1', '1-0', '{"a":1}');
    expect(h.control).toHaveBeenCalledWith('close', 'org:o-1');
  });
});
