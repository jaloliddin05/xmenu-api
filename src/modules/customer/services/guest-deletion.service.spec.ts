import { GuestDeletionService } from './guest-deletion.service';
import { customerAccessTtlSeconds } from 'src/modules/auth/customer-auth.config';
import { customerSidKey } from './customer-sid-denylist';

function setup(opts: { enqueueFails?: boolean } = {}) {
  const result = {
    customerId: 'c1',
    dryRun: false,
    addresses: 0,
    sessions: 2,
    authEvents: 0,
    orders: 1,
    sids: ['fam-1', 'fam-2'],
    orderIds: ['o1'],
  };
  const anonymizer = { deleteGuest: jest.fn(async () => result) };
  const keys = new Map<string, number>();
  const redis = {
    set: jest.fn(async (key: string, _v: string, _ex: string, ttl: number) => {
      keys.set(key, ttl);
      return 'OK';
    }),
  };
  const erasure = {
    enqueue: jest.fn(async () => {
      if (opts.enqueueFails) throw new Error('redis down');
      return 1;
    }),
  };
  const live = { revoke: jest.fn(async () => undefined) };
  const service = new GuestDeletionService(
    anonymizer as never,
    redis as never,
    erasure as never,
    live as never,
  );
  return { service, anonymizer, keys, erasure, live };
}

describe('GuestDeletionService.deleteGuest', () => {
  it('puts every live login of the guest on the denylist for the access token lifetime', async () => {
    const s = setup();
    await s.service.deleteGuest('t1', 'c1');
    expect(s.anonymizer.deleteGuest).toHaveBeenCalledWith('t1', 'c1');
    expect(s.keys.get(customerSidKey('fam-1'))).toBe(
      customerAccessTtlSeconds(),
    );
    expect(s.keys.get(customerSidKey('fam-2'))).toBe(
      customerAccessTtlSeconds(),
    );
    // The guest's open event streams are closed
    expect(s.live.revoke).toHaveBeenCalledWith('guest', 'fam-1');
    expect(s.live.revoke).toHaveBeenCalledWith('guest', 'fam-2');
  });

  it('queues the bot messages of the anonymized orders for editing', async () => {
    const s = setup();
    await s.service.deleteGuest('t1', 'c1');
    expect(s.erasure.enqueue).toHaveBeenCalledWith(['o1']);
  });

  it('a queue that is down does not fail the deletion (the data is gone already)', async () => {
    const s = setup({ enqueueFails: true });
    await expect(s.service.deleteGuest('t1', 'c1')).resolves.toMatchObject({
      customerId: 'c1',
    });
    expect(s.keys.size).toBe(2);
  });

  it('a refused deletion revokes nothing', async () => {
    const s = setup();
    s.anonymizer.deleteGuest.mockRejectedValueOnce(
      new Error('has_active_orders'),
    );
    await expect(s.service.deleteGuest('t1', 'c1')).rejects.toThrow();
    expect(s.keys.size).toBe(0);
    expect(s.erasure.enqueue).not.toHaveBeenCalled();
  });
});
