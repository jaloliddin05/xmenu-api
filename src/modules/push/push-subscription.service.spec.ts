import { PushSubscriptionService } from './push-subscription.service';
import { fakePushSubscriptionTable } from './push-subscription.fake';

const KEYS = { p256dh: 'p', auth: 'a' };
const endpoint = (n: number | string) =>
  `https://fcm.googleapis.com/fcm/send/${n}`;

describe('PushSubscriptionService.subscribe limits (audit B-03)', () => {
  let rows: Record<string, any>[];
  let service: PushSubscriptionService;
  const subscribe = (user: string, org: string, ep: string) =>
    service.subscribe(user, org, { endpoint: ep, ...KEYS });

  beforeEach(() => {
    rows = [];
    const prisma = {
      branch: { count: jest.fn() },
      staff_push_subscription: fakePushSubscriptionTable(
        () => rows,
        (r) => (rows = r),
      ),
    };
    service = new PushSubscriptionService(prisma as never);
  });

  it('keeps 10 per user: the oldest of theirs goes, the new one stays', async () => {
    for (let i = 0; i < 11; i++) await subscribe('u1', 'o1', endpoint(i));
    const kept = rows.map((r) => r.endpoint);
    expect(kept).toHaveLength(10);
    expect(kept).not.toContain(endpoint(0));
    expect(kept).toContain(endpoint(10));
  });

  it('a repeat of an old endpoint is never evicted by its own request', async () => {
    for (let i = 0; i < 10; i++) await subscribe('u1', 'o1', endpoint(i));
    await subscribe('u1', 'o1', endpoint(0));
    expect(rows).toHaveLength(10);
    expect(rows.map((r) => r.endpoint)).toContain(endpoint(0));
  });

  it("another user's or venue's endpoint is refused and left untouched", async () => {
    await subscribe('u1', 'o1', endpoint('x'));
    await expect(subscribe('u2', 'o1', endpoint('x'))).rejects.toMatchObject({
      code: 'forbidden',
    });
    await expect(subscribe('u1', 'o2', endpoint('x'))).rejects.toMatchObject({
      code: 'forbidden',
    });
    expect(rows).toEqual([
      expect.objectContaining({ user_id: 'u1', organization_id: 'o1' }),
    ]);
  });

  it("over 50 in the venue: drops the same user's older ones, else refuses the new one", async () => {
    // five users with 10 each fill the venue
    for (let u = 0; u < 5; u++)
      for (let i = 0; i < 10; i++)
        await subscribe(`u${u}`, 'o1', endpoint(`${u}-${i}`));
    expect(rows).toHaveLength(50);
    // a sixth user has nothing older to drop
    await expect(subscribe('u9', 'o1', endpoint('new'))).rejects.toMatchObject({
      code: 'rate_limited',
    });
    expect(rows).toHaveLength(50);
    expect(rows.map((r) => r.endpoint)).not.toContain(endpoint('new'));
    // a user with older rows replaces their oldest instead (still 10 each)
    await subscribe('u0', 'o1', endpoint('fresh'));
    expect(rows).toHaveLength(50);
    expect(rows.map((r) => r.endpoint)).toContain(endpoint('fresh'));
    expect(rows.map((r) => r.endpoint)).not.toContain(endpoint('0-0'));
  });

  it('venues count apart', async () => {
    for (let i = 0; i < 10; i++) await subscribe('u1', 'o1', endpoint(i));
    await subscribe('u2', 'o2', endpoint('other'));
    expect(rows).toHaveLength(11);
  });
});
