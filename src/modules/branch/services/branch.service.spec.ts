import { BranchService, toBranchView } from './branch.service';

describe('BranchService: delivery site revalidation', () => {
  const ORG = 'org-1';
  const make = (owned = true, activeZones = 0, deliveryOn = false) => {
    const prisma: any = {
      branch: {
        create: jest.fn(async ({ data }) => ({ id: 'b-1', ...data })),
        update: jest.fn(async ({ where, data }) => ({ id: where.id, ...data })),
        delete: jest.fn(async () => ({})),
        findFirst: jest.fn(async () =>
          owned ? { id: 'b-1', delivery_enabled: deliveryOn } : null,
        ),
      },
      customer_order: { count: jest.fn(async () => 0) },
      delivery_zone: { count: jest.fn(async () => activeZones) },
      $queryRaw: jest.fn(async () => [{ id: 'b-1' }]),
      $transaction: jest.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
    };
    const revalidate = { addRevalidationJob: jest.fn() };
    const deliveryChanges = { changed: jest.fn() };
    return {
      service: new BranchService(
        prisma,
        revalidate as any,
        deliveryChanges as any,
      ),
      revalidate,
      deliveryChanges,
    };
  };

  it('schedules the branches route after create, update and remove', async () => {
    const { service, revalidate } = make();
    await service.create(ORG, { title: 'A' } as any);
    await service.update(ORG, 'b-1', { title: 'B' } as any);
    await expect(service.remove(ORG, 'b-1')).resolves.toEqual({
      deleted: true,
    });
    expect(revalidate.addRevalidationJob).toHaveBeenCalledTimes(3);
    expect(revalidate.addRevalidationJob).toHaveBeenCalledWith({
      tenantId: ORG,
      route: 'branches',
    });
  });

  it('update passes phone null through to clear it and leaves undefined alone', async () => {
    const { service } = make();
    const prisma = (service as any).prisma;
    await service.update(ORG, 'b-1', { phone: null } as any);
    expect(prisma.branch.update.mock.calls[0][0].data.phone).toBeNull();
    await service.update(ORG, 'b-1', { title: 'B' } as any);
    expect(prisma.branch.update.mock.calls[1][0].data.phone).toBeUndefined();
  });

  it('the delivery change is announced only when the branch switch really flips', async () => {
    const off = make(true, 1, false);
    await off.service.update(ORG, 'b-1', { title: 'B' } as any);
    await off.service.update(ORG, 'b-1', { deliveryEnabled: false } as any);
    expect(off.deliveryChanges.changed).not.toHaveBeenCalled();
    await off.service.update(ORG, 'b-1', { deliveryEnabled: true } as any);
    expect(off.deliveryChanges.changed).toHaveBeenCalledWith(ORG);

    const on = make(true, 1, true);
    await on.service.update(ORG, 'b-1', { deliveryEnabled: false } as any);
    expect(on.deliveryChanges.changed).toHaveBeenCalledTimes(1);
  });

  it('delivery is switched on only with an active zone (delivery_enabled_without_zone)', async () => {
    const none = make(true, 0);
    await expect(
      none.service.create(ORG, { title: 'A', deliveryEnabled: true } as any),
    ).rejects.toMatchObject({ code: 'delivery_enabled_without_zone' });
    await expect(
      none.service.update(ORG, 'b-1', { deliveryEnabled: true } as any),
    ).rejects.toMatchObject({ code: 'delivery_enabled_without_zone' });
    // Switching it off, or any other change, needs no zone
    await none.service.update(ORG, 'b-1', { deliveryEnabled: false } as any);

    const zoned = make(true, 1);
    const prisma = (zoned.service as any).prisma;
    await zoned.service.update(ORG, 'b-1', { deliveryEnabled: true } as any);
    // Read under the branch row lock the zone writes take
    expect(prisma.$queryRaw).toHaveBeenCalled();
    expect(prisma.branch.update.mock.calls[0][0].data.delivery_enabled).toBe(
      true,
    );
  });

  it('schedules nothing for a branch of another venue', async () => {
    const { service, revalidate } = make(false);
    await expect(service.update(ORG, 'b-2', {} as any)).rejects.toMatchObject({
      code: 'not_found',
    });
    expect(revalidate.addRevalidationJob).not.toHaveBeenCalled();
  });
});

describe('toBranchView: status', () => {
  const row = (days: object[]) =>
    ({
      id: 'b-1',
      title: 'A',
      address: 'Street 1',
      latitude: 41.3,
      longitude: 69.2,
      phone: null,
      timezone: 'Asia/Tashkent',
      working_hours: days,
      hours_exceptions: [],
    }) as any;
  const now = new Date('2026-10-12T07:00:00Z'); // Monday 12:00 in Tashkent
  const open = {
    weekday: 1,
    opens_at: '09:00',
    closes_at: '23:00',
    is_24h: false,
    is_closed: false,
  };

  it('closed now: opensAt is an ISO time with the branch offset and the day of the opening', () => {
    const before = new Date('2026-10-12T02:00:00Z'); // Monday 07:00 in Tashkent
    expect(toBranchView(row([open]), 'ru', before)).toMatchObject({
      status: 'closed_now',
      opensAt: '2026-10-12T09:00:00+05:00',
    });
    const evening = new Date('2026-10-12T19:00:00Z'); // Tuesday 00:00 in Tashkent: Monday-only schedule
    expect(toBranchView(row([open]), 'ru', evening).opensAt).toBe(
      '2026-10-19T09:00:00+05:00',
    );
  });

  it('no hours: no_schedule with an empty hours string', () => {
    expect(toBranchView(row([]), 'ru', now)).toMatchObject({
      status: 'no_schedule',
      hours: '',
      isOpen: false,
      opensAt: null,
    });
  });

  it('every day off: closed_all_days, hours is empty too', () => {
    const off = [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
      ...open,
      weekday,
      is_closed: true,
    }));
    expect(toBranchView(row(off), 'ru', now)).toMatchObject({
      status: 'closed_all_days',
      hours: '',
      isOpen: false,
      opensAt: null,
    });
  });

  it('open today: open', () => {
    const days = [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ ...open, weekday }));
    expect(toBranchView(row(days), 'ru', now)).toMatchObject({
      status: 'open',
      isOpen: true,
    });
  });
});
