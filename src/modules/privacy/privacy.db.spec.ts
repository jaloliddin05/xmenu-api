import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { CustomerAnonymizerService } from 'src/modules/customer/services/customer-anonymizer.service';
import { PrivacyRetentionService } from './privacy-retention.service';

/**
 * Anonymization and retention on a real PostgreSQL (the Prisma filters on the JSON column and the
 * partial unique index are what mocks cannot show). Runs where DATABASE_URL points at an xmenu_* database.
 */
// These tests write rows, so they run only on a throwaway database named xmenu_* (CI: xmenu_ci), never on a dev
// database that happens to be in .env
const url = /\/xmenu_[^/?]*(\?.*)?$/.test(process.env.DATABASE_URL ?? '')
  ? process.env.DATABASE_URL
  : undefined;
const describeDb = url ? describe : describe.skip;

describeDb('guest anonymization and retention (PostgreSQL)', () => {
  let prisma: PrismaClient;
  let anonymizer: CustomerAnonymizerService;
  let retention: PrivacyRetentionService;
  const orgs: string[] = [];

  beforeAll(() => {
    prisma = new PrismaClient({ datasourceUrl: url });
    anonymizer = new CustomerAnonymizerService(prisma as never);
    retention = new PrivacyRetentionService(prisma as never);
  });
  afterAll(async () => {
    await prisma.organization.deleteMany({ where: { id: { in: orgs } } });
    await prisma.$disconnect();
  });

  async function venue() {
    const org = await prisma.organization.create({
      data: { name: `priv-${randomUUID().slice(0, 8)}` },
    });
    orgs.push(org.id);
    const branch = await prisma.branch.create({
      data: {
        organization_id: org.id,
        title: 'B',
        address: 'A',
        latitude: 41.3,
        longitude: 69.2,
      },
    });
    return { orgId: org.id, branchId: branch.id };
  }

  let seq = 0;
  async function order(
    v: { orgId: string; branchId: string },
    customerId: string,
    over: {
      status?: 'completed' | 'pending_acceptance' | 'cancelled';
      createdAt?: Date;
    } = {},
  ) {
    return prisma.customer_order.create({
      data: {
        number: ++seq,
        organization_id: v.orgId,
        customer_id: customerId,
        branch_id: v.branchId,
        status: over.status ?? 'completed',
        fulfillment: 'delivery',
        idempotency_key: randomUUID(),
        request_hash: 'h',
        phone: '+998900000001',
        comment: 'ring twice',
        address_snapshot: { address: 'Street 1', latitude: 41.3 },
        guest_telegram_id: '777',
        guest_telegram_bot_id: '888',
        payment_method: 'cash',
        payment_status: 'not_required',
        currency: 'UZS',
        subtotal: 5000,
        total: 5000,
        created_at: over.createdAt,
      },
    });
  }

  it('deletes the guest: personal data gone, sums and dates stay, the same phone can sign up again', async () => {
    const v = await venue();
    const phone = `+99890${Math.floor(1000000 + Math.random() * 8999999)}`;
    const guest = await prisma.customer.create({
      data: {
        organization_id: v.orgId,
        phone,
        name: 'Ali',
        telegram_id: '777',
      },
    });
    await prisma.customer_address.create({
      data: { customer_id: guest.id, address: 'Street 1' },
    });
    const done = await order(v, guest.id);

    const dry = await anonymizer.deleteGuest(v.orgId, guest.id, {
      dryRun: true,
    });
    expect(dry).toMatchObject({ addresses: 1, orders: 1 });
    expect(
      (await prisma.customer.findUniqueOrThrow({ where: { id: guest.id } }))
        .phone,
    ).toBe(phone);

    const r = await anonymizer.deleteGuest(v.orgId, guest.id);
    expect(r).toMatchObject({ dryRun: false, addresses: 1, orders: 1 });

    const row = await prisma.customer.findUniqueOrThrow({
      where: { id: guest.id },
    });
    expect(row).toMatchObject({ phone: null, name: null, telegram_id: null });
    expect(row.deleted_at).toBeInstanceOf(Date);
    expect(
      await prisma.customer_address.count({ where: { customer_id: guest.id } }),
    ).toBe(0);

    const o = await prisma.customer_order.findUniqueOrThrow({
      where: { id: done.id },
    });
    expect(o).toMatchObject({
      phone: null,
      comment: null,
      address_snapshot: null,
      guest_telegram_id: null,
      guest_telegram_bot_id: null,
      total: 5000,
      status: 'completed',
    });

    // Idempotent: nothing left to change
    expect(
      await anonymizer.deleteGuest(v.orgId, guest.id).catch(() => 'gone'),
    ).toBe('gone');
    expect(await anonymizer.findGuestId(v.orgId, phone)).toBeNull();

    // The same phone signs up as a new guest (partial unique index ignores the deleted row)
    const again = await prisma.customer.create({
      data: { organization_id: v.orgId, phone, name: 'Ali' },
    });
    expect(again.id).not.toBe(guest.id);
  });

  it('refuses while an order is unfinished and changes nothing', async () => {
    const v = await venue();
    const guest = await prisma.customer.create({
      data: { organization_id: v.orgId, phone: '+998901111111', name: 'Bek' },
    });
    await order(v, guest.id, { status: 'pending_acceptance' });
    await expect(
      anonymizer.deleteGuest(v.orgId, guest.id),
    ).rejects.toMatchObject({ code: 'has_active_orders' });
    expect(
      (await prisma.customer.findUniqueOrThrow({ where: { id: guest.id } }))
        .phone,
    ).toBe('+998901111111');
  });

  it('deletion clears the free text of the order, its journal and the iiko address, and keeps the codes', async () => {
    const v = await venue();
    const guest = await prisma.customer.create({
      data: { organization_id: v.orgId, phone: '+998904444444', name: 'Gul' },
    });
    const integration = await prisma.pos_integration.create({
      data: { organization_id: v.orgId },
    });
    // Cancelled by the operator with a free-text reason that names the guest, after a door problem
    const typed = await order(v, guest.id, { status: 'cancelled' });
    await prisma.customer_order.update({
      where: { id: typed.id },
      data: {
        cancel_reason: 'Gul +998904444444 asked to cancel',
        door_problem: 'refused',
        door_problem_reason: 'changed_mind',
        refund_note: 'card of Gul, +998904444444',
      },
    });
    const event = (
      toStatus: 'cancelled' | 'returned_to_restaurant' | 'ready',
      actor: 'restaurant' | 'courier',
      note: string,
    ) => ({ order_id: typed.id, to_status: toStatus, actor, note });
    await prisma.order_status_event.createMany({
      data: [
        event('returned_to_restaurant', 'restaurant', 'guest Gul was not home'),
        event('cancelled', 'restaurant', 'Gul +998904444444 asked to cancel'),
        event(
          'cancelled',
          'restaurant',
          'refund_manual_done: returned to the card of Gul',
        ),
        event('cancelled', 'restaurant', 'declined'),
        event('cancelled', 'restaurant', 'pos_override'),
        event('ready', 'courier', 'cannot_deliver'),
      ],
    });
    await prisma.pos_order.create({
      data: {
        order_id: typed.id,
        integration_id: integration.id,
        street_id: 'street-uuid',
        house: '12A',
        courier_name: 'Iiko courier',
      },
    });
    // Cancelled by the platform: its reason is a code and stays
    const coded = await order(v, guest.id, { status: 'cancelled' });
    await prisma.customer_order.update({
      where: { id: coded.id },
      data: { cancel_reason: 'payment_expired' },
    });

    const r = await anonymizer.deleteGuest(v.orgId, guest.id);
    expect(r.orderIds.sort()).toEqual([typed.id, coded.id].sort());

    expect(
      await prisma.customer_order.findUniqueOrThrow({
        where: { id: typed.id },
      }),
    ).toMatchObject({
      cancel_reason: null,
      door_problem: 'refused',
      door_problem_reason: null,
      refund_note: null,
      status: 'cancelled',
    });
    expect(
      (
        await prisma.customer_order.findUniqueOrThrow({
          where: { id: coded.id },
        })
      ).cancel_reason,
    ).toBe('payment_expired');
    const notes = await prisma.order_status_event.findMany({
      where: { order_id: typed.id },
      orderBy: { id: 'asc' },
      select: { note: true },
    });
    expect(notes.map((n) => n.note)).toEqual([
      null,
      null,
      'refund_manual_done',
      'declined',
      'pos_override',
      'cannot_deliver',
    ]);
    expect(
      await prisma.pos_order.findUniqueOrThrow({
        where: { order_id: typed.id },
      }),
    ).toMatchObject({
      street_id: null,
      house: null,
      courier_name: 'Iiko courier',
    });
  });

  it('deletion returns the live logins for the denylist, not the expired ones', async () => {
    const v = await venue();
    const guest = await prisma.customer.create({
      data: { organization_id: v.orgId, phone: '+998905555555' },
    });
    const day = 24 * 60 * 60 * 1000;
    const session = (family: string, expiresAt: Date) =>
      prisma.customer_session.create({
        data: {
          family_id: family,
          family_started_at: new Date(),
          customer_id: guest.id,
          organization_id: v.orgId,
          token_hash: Buffer.from(randomUUID()),
          expires_at: expiresAt,
        },
      });
    const live = randomUUID();
    const expired = randomUUID();
    // A rotated login has several rows: its sid comes back once
    await session(live, new Date(Date.now() + day));
    await session(live, new Date(Date.now() + day));
    await session(expired, new Date(Date.now() - day));

    const r = await anonymizer.deleteGuest(v.orgId, guest.id);
    expect(r.sids).toEqual([live]);
    expect(
      await prisma.customer_session.count({ where: { customer_id: guest.id } }),
    ).toBe(0);
  });

  it('retention anonymizes guests with no sign-in and no order within the period, with their addresses', async () => {
    const v = await venue();
    const now = new Date();
    const day = 24 * 60 * 60 * 1000;
    const ago = (d: number) => new Date(now.getTime() - d * day);
    const guest = (
      name: string,
      data: { last_login_at?: Date; created_at: Date },
    ) =>
      prisma.customer.create({
        data: {
          organization_id: v.orgId,
          phone: `+99890${Math.floor(1000000 + Math.random() * 8999999)}`,
          name,
          telegram_id: randomUUID(),
          ...data,
        },
      });
    const idle = await guest('idle', {
      last_login_at: ago(40),
      created_at: ago(100),
    });
    const neverIn = await guest('never', { created_at: ago(40) });
    const recentLogin = await guest('login', {
      last_login_at: ago(5),
      created_at: ago(100),
    });
    const recentOrder = await guest('order', {
      last_login_at: ago(40),
      created_at: ago(100),
    });
    const fresh = await guest('fresh', { created_at: ago(5) });
    await prisma.customer_address.create({
      data: { customer_id: idle.id, address: 'Street 9' },
    });
    await order(v, recentOrder.id, { createdAt: ago(3) });
    const idleOrder = await order(v, idle.id, { createdAt: ago(45) });

    const env = { ORDER_PII_RETENTION_DAYS: '30' };
    const first = await retention.run(now, env);
    expect(first.guests).toBeGreaterThanOrEqual(2);

    const row = (id: string) =>
      prisma.customer.findUniqueOrThrow({ where: { id } });
    for (const g of [idle, neverIn]) {
      const after = await row(g.id);
      expect(after).toMatchObject({
        phone: null,
        name: null,
        telegram_id: null,
      });
      expect(after.deleted_at).toBeInstanceOf(Date);
    }
    for (const g of [recentLogin, recentOrder, fresh])
      expect((await row(g.id)).phone).toBe(g.phone);
    expect(
      await prisma.customer_address.count({ where: { customer_id: idle.id } }),
    ).toBe(0);
    expect(
      (
        await prisma.customer_order.findUniqueOrThrow({
          where: { id: idleOrder.id },
        })
      ).phone,
    ).toBeNull();

    // Idempotent: the anonymized guests are not picked again
    const second = await retention.run(now, env);
    expect(second.guests).toBe(0);
  });

  it('retention anonymizes orders older than the period in any status, and a second run finds nothing', async () => {
    const v = await venue();
    const guest = await prisma.customer.create({
      data: { organization_id: v.orgId, phone: '+998902222222', name: 'Dil' },
    });
    const now = new Date();
    const day = 24 * 60 * 60 * 1000;
    const old = await order(v, guest.id, {
      createdAt: new Date(now.getTime() - 40 * day),
    });
    const fresh = await order(v, guest.id, {
      createdAt: new Date(now.getTime() - 5 * day),
    });
    const oldOpen = await order(v, guest.id, {
      status: 'pending_acceptance',
      createdAt: new Date(now.getTime() - 40 * day),
    });

    const env = { ORDER_PII_RETENTION_DAYS: '30' };
    const first = await retention.run(now, env);
    expect(first.orders).toBeGreaterThanOrEqual(1);
    const phoneOf = async (id: string) =>
      (await prisma.customer_order.findUniqueOrThrow({ where: { id } })).phone;
    expect(await phoneOf(old.id)).toBeNull();
    expect(await phoneOf(fresh.id)).not.toBeNull();
    // An order stuck before a final status does not keep the data forever
    expect(await phoneOf(oldOpen.id)).toBeNull();

    const second = await retention.run(now, env);
    expect(second.orders).toBe(0);
    // The guest has an order within the period: the row itself stays
    expect(
      (await prisma.customer.findUniqueOrThrow({ where: { id: guest.id } }))
        .phone,
    ).toBe('+998902222222');
  });

  it('retention deletes old audit rows, expired sessions and old applications', async () => {
    const now = new Date();
    const day = 24 * 60 * 60 * 1000;
    const marker = randomUUID();
    const ev = await prisma.staff_auth_event.createMany({
      data: [
        { type: marker, created_at: new Date(now.getTime() - 91 * day) },
        { type: marker, created_at: new Date(now.getTime() - 89 * day) },
      ],
    });
    expect(ev.count).toBe(2);
    await prisma.application.createMany({
      data: [
        {
          from: 'web',
          description: marker,
          created_at: new Date(now.getTime() - 366 * day),
        },
        {
          from: 'web',
          description: marker,
          created_at: new Date(now.getTime() - 10 * day),
        },
      ],
    });

    await retention.run(now, {});

    expect(
      await prisma.staff_auth_event.count({ where: { type: marker } }),
    ).toBe(1);
    expect(
      await prisma.application.count({ where: { description: marker } }),
    ).toBe(1);
    await prisma.staff_auth_event.deleteMany({ where: { type: marker } });
    await prisma.application.deleteMany({ where: { description: marker } });
  });

  it('retention deletes the guest sign-in log after 90 days and guest sessions 7 days after expiry', async () => {
    const now = new Date();
    const day = 24 * 60 * 60 * 1000;
    const ago = (d: number) => new Date(now.getTime() - d * day);
    const v = await venue();
    const guest = await prisma.customer.create({
      data: { organization_id: v.orgId, phone: '+998903333333' },
    });
    const marker = randomUUID();
    await prisma.customer_auth_event.createMany({
      data: [
        { type: marker, customer_id: guest.id, created_at: ago(91) },
        { type: marker, customer_id: guest.id, created_at: ago(89) },
      ],
    });
    const session = (name: string, expiresAt: Date) =>
      prisma.customer_session.create({
        data: {
          family_id: `${marker}-${name}`,
          family_started_at: ago(60),
          customer_id: guest.id,
          organization_id: v.orgId,
          token_hash: Buffer.from(`${marker}-${name}`),
          expires_at: expiresAt,
          ip: '203.0.113.5',
        },
      });
    const expiredLongAgo = await session('old', ago(8));
    const expiredRecently = await session('recent', ago(6));
    const live = await session('live', new Date(now.getTime() + day));

    await retention.run(now, {});

    expect(
      await prisma.customer_auth_event.count({ where: { type: marker } }),
    ).toBe(1);
    const left = await prisma.customer_session.findMany({
      where: { customer_id: guest.id },
      select: { id: true },
    });
    expect(left.map((s) => s.id).sort()).toEqual(
      [expiredRecently.id, live.id].sort(),
    );
    expect(left.map((s) => s.id)).not.toContain(expiredLongAgo.id);
    await prisma.customer_auth_event.deleteMany({ where: { type: marker } });
  });

  it('retention deletes SMS delivery records older than 90 days', async () => {
    const now = new Date();
    const ago = (d: number) =>
      new Date(now.getTime() - d * 24 * 60 * 60 * 1000);
    const marker = randomUUID();
    await prisma.sms_message.createMany({
      data: [91, 89].map((d) => ({
        provider: 'console',
        idempotency_key: `${marker}-${d}`,
        purpose: 'guest_otp' as const,
        status: 'DELIVERED',
        created_at: ago(d),
      })),
    });

    await retention.run(now, {});

    const left = await prisma.sms_message.findMany({
      where: { idempotency_key: { startsWith: marker } },
      select: { idempotency_key: true },
    });
    expect(left.map((m) => m.idempotency_key)).toEqual([`${marker}-89`]);
    await prisma.sms_message.deleteMany({
      where: { idempotency_key: { startsWith: marker } },
    });
  });

  it('retention deletes dead push subscriptions only: 10 failures, or failing 30+ days without a success', async () => {
    const now = new Date();
    const day = 24 * 60 * 60 * 1000;
    const ago = (d: number, extraMs = 0) =>
      new Date(now.getTime() - d * day - extraMs);
    const v = await venue();
    const user = await prisma.user.create({
      data: {
        phone: `+99894${String(Date.now()).slice(-7)}`,
        isActive: true,
      },
    });
    const marker = randomUUID();
    const make = (
      name: string,
      failures: number,
      lastSuccess: Date | null,
      created: Date,
    ) =>
      prisma.staff_push_subscription.create({
        data: {
          user_id: user.id,
          organization_id: v.orgId,
          endpoint: `https://fcm.googleapis.com/fcm/send/${marker}-${name}`,
          p256dh: 'p',
          auth: 'a',
          failure_count: failures,
          last_success_at: lastSuccess,
          created_at: created,
        },
      });
    await make('f10', 10, ago(1), ago(90));
    await make('f9', 9, ago(1), ago(90));
    await make('stale', 1, ago(30, 1), ago(90));
    await make('edge', 1, ago(30), ago(90));
    await make('never-old', 2, null, ago(30, 1));
    await make('never-new', 2, null, ago(29));
    await make('healthy-old', 0, ago(200), ago(300));
    await make('healthy-never', 0, null, ago(300));

    const result = await retention.run(now, {});

    expect(result.pushSubscriptions).toBeGreaterThanOrEqual(3);
    const left = await prisma.staff_push_subscription.findMany({
      where: { endpoint: { contains: marker } },
      select: { endpoint: true },
    });
    expect(left.map((r) => r.endpoint.split(`${marker}-`)[1]).sort()).toEqual([
      'edge',
      'f9',
      'healthy-never',
      'healthy-old',
      'never-new',
    ]);
    await prisma.user.delete({ where: { id: user.id } });
  });
});
