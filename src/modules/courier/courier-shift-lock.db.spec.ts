import { randomUUID } from 'crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import {
  CourierShiftService,
  lockOpenShift,
} from './services/courier-shift.service';

/**
 * Row locks and partial unique indexes of the couriers on a real PostgreSQL (what the in-memory fake cannot
 * show). These tests write rows, so they run only on a throwaway database named xmenu_* (CI: xmenu_ci).
 */
const url = /\/xmenu_[^/?]*(\?.*)?$/.test(process.env.DATABASE_URL ?? '')
  ? process.env.DATABASE_URL
  : undefined;
const describeDb = url ? describe : describe.skip;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describeDb('courier shift lock and active-only uniqueness (PostgreSQL)', () => {
  let a: PrismaClient;
  let b: PrismaClient;
  let shifts: CourierShiftService;
  const orgs: string[] = [];

  beforeAll(() => {
    a = new PrismaClient({ datasourceUrl: url });
    b = new PrismaClient({ datasourceUrl: url });
    shifts = new CourierShiftService(b as never, {} as never, {} as never);
  });
  afterAll(async () => {
    await a.organization.deleteMany({ where: { id: { in: orgs } } });
    await a.$disconnect();
    await b.$disconnect();
  });

  async function venue() {
    const org = await a.organization.create({
      data: { name: `courier-${randomUUID().slice(0, 8)}` },
    });
    orgs.push(org.id);
    const branch = await a.branch.create({
      data: {
        organization_id: org.id,
        title: 'B',
        address: 'A',
        latitude: 41.3,
        longitude: 69.2,
      },
    });
    const customer = await a.customer.create({
      data: {
        organization_id: org.id,
        phone: `+99890${Math.floor(1000000 + Math.random() * 8999999)}`,
      },
    });
    return { orgId: org.id, branchId: branch.id, customerId: customer.id };
  }

  const phone = () => `+99891${Math.floor(1000000 + Math.random() * 8999999)}`;

  let seq = 0;
  const readyOrder = (v: Awaited<ReturnType<typeof venue>>) =>
    a.customer_order.create({
      data: {
        number: ++seq,
        organization_id: v.orgId,
        customer_id: v.customerId,
        branch_id: v.branchId,
        status: 'ready',
        fulfillment: 'delivery',
        idempotency_key: randomUUID(),
        request_hash: 'h',
        payment_method: 'cash',
        payment_status: 'not_required',
        currency: 'UZS',
        subtotal: 5000,
        total: 5000,
      },
    });

  async function onShift() {
    const v = await venue();
    const courier = await a.courier.create({
      data: { organization_id: v.orgId, name: 'C', phone: phone() },
    });
    const shift = await a.courier_shift.create({
      data: { organization_id: v.orgId, courier_id: courier.id },
    });
    return { v, courier, shift };
  }

  it('an assignment in progress (it holds the shift row) is counted by "end shift": the shift stays open', async () => {
    const { v, courier, shift } = await onShift();
    const order = await readyOrder(v);

    let release!: () => void;
    const released = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    // what CourierAssignmentService.assign does: the shift lock first, then the courier goes on the order
    const assigning = a.$transaction(
      async (tx) => {
        expect(await lockOpenShift(tx, courier.id)).toEqual({ id: shift.id });
        locked();
        await released;
        await tx.customer_order.update({
          where: { id: order.id },
          data: { courier_id: courier.id, courier_shift_id: shift.id },
        });
      },
      { timeout: 20_000 },
    );
    await isLocked;

    let finished = false;
    const ending = shifts
      .end(courier.id, { by: 'courier' })
      .finally(() => (finished = true));
    await sleep(300);
    expect(finished).toBe(false); // waits for the assignment

    release();
    await assigning;
    expect(await ending).toEqual({ kind: 'has_orders', activeOrders: 1 });
    expect(
      (await a.courier_shift.findUniqueOrThrow({ where: { id: shift.id } }))
        .status,
    ).toBe('open');
  });

  it('a shift that ends first leaves the assignment without an open shift (courier_not_on_shift)', async () => {
    const { courier, shift } = await onShift();

    let release!: () => void;
    const released = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    const ending = a.$transaction(
      async (tx) => {
        await lockOpenShift(tx, courier.id);
        locked();
        await released;
        await tx.courier_shift.update({
          where: { id: shift.id },
          data: { status: 'awaiting_reconciliation', ended_at: new Date() },
        });
      },
      { timeout: 20_000 },
    );
    await isLocked;

    const assigning = b.$transaction((tx) => lockOpenShift(tx, courier.id), {
      timeout: 20_000,
    });
    await sleep(300);
    release();
    await ending;
    expect(await assigning).toBeNull();
  });

  it('end shift on a courier with no orders closes it', async () => {
    const { courier, shift } = await onShift();
    expect(await shifts.end(courier.id, { by: 'courier' })).toEqual({
      kind: 'ended',
    });
    expect(
      (await a.courier_shift.findUniqueOrThrow({ where: { id: shift.id } }))
        .status,
    ).toBe('awaiting_reconciliation');
    expect(await shifts.end(courier.id, { by: 'courier' })).toEqual({
      kind: 'not_open',
    });
  });

  it('phone and Telegram account are unique among the active couriers only', async () => {
    const v = await venue();
    const p = phone();
    const first = await a.courier.create({
      data: {
        organization_id: v.orgId,
        name: 'One',
        phone: p,
        telegram_user_id: '4242',
      },
    });
    const duplicate = (data: Partial<Prisma.courierUncheckedCreateInput>) =>
      a.courier.create({
        data: {
          organization_id: v.orgId,
          name: 'Two',
          phone: phone(),
          ...data,
        },
      });
    await expect(duplicate({ phone: p })).rejects.toMatchObject({
      code: 'P2002',
    });
    await expect(duplicate({ telegram_user_id: '4242' })).rejects.toMatchObject(
      { code: 'P2002' },
    );

    await a.courier.update({
      where: { id: first.id },
      data: { is_active: false, disabled_at: new Date() },
    });
    // added again: the same phone and Telegram account
    const again = await duplicate({ phone: p, telegram_user_id: '4242' });
    expect(again.is_active).toBe(true);
    // the disabled one cannot come back while the new one is active
    await expect(
      a.courier.update({ where: { id: first.id }, data: { is_active: true } }),
    ).rejects.toMatchObject({ code: 'P2002' });
    // a courier without Telegram does not collide with another one without it
    await duplicate({});
    await duplicate({});
  });
});
