import { Logger } from '@nestjs/common';
import { makeStaffAuthDeps } from 'src/modules/auth/services/staff-auth.fake';
import { INVITATION_TTL_MS } from './domain/staff-member';
import {
  INVITE_ORG_HOURLY_LIMIT,
  INVITE_ORG_OPEN_LIMIT,
  StaffService,
} from './staff.service';

const CTX = { ip: '10.0.0.1', userAgent: 'jest' };
const OWNER_PHONE = '+998901234567';
const OP_PHONE = '+998907654321';
const HOUR = 3600 * 1000;

beforeAll(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});

describe('StaffService', () => {
  let deps: ReturnType<typeof makeStaffAuthDeps>;
  let sessions: { revokeAllForUser: jest.Mock };
  let push: { removeAllForUser: jest.Mock };
  let service: StaffService;
  let orgId: string;
  let ownerId: string;

  beforeEach(async () => {
    deps = makeStaffAuthDeps();
    sessions = { revokeAllForUser: jest.fn(async () => 2) };
    push = { removeAllForUser: jest.fn(async () => 1) };
    service = new StaffService(
      deps.db as any,
      deps.rateLimit,
      deps.events,
      sessions as any,
      push as any,
    );
    const owner = await deps.db.user.create({
      data: { phone: OWNER_PHONE, first_name: 'Aziz', isActive: true },
    });
    ownerId = owner.id;
    orgId = (
      await deps.organizations.create({ name: 'Mant', type: 'cafe' }, owner)
    ).id;
  });

  const invite = (phone = OP_PHONE, org = orgId) =>
    service.invite(org, ownerId, { phone, first_name: 'Dilshod' }, CTX);
  /** The invitation row of a phone in a venue (the answer itself carries nothing). */
  const memberOf = (phone = OP_PHONE, org = orgId) =>
    deps.db.members.find((m) => m.phone === phone && m.organization_id === org);

  describe('invite', () => {
    it('creates an open invitation for 24 hours and writes the audit event', async () => {
      // Frozen clock: the expiry is exactly the TTL after the invitation, however slow the machine is
      const before = Date.UTC(2026, 10, 24, 12, 0, 0);
      jest.useFakeTimers({
        now: before,
        doNotFake: [
          'nextTick',
          'setImmediate',
          'setTimeout',
          'setInterval',
          'clearTimeout',
          'clearInterval',
          'clearImmediate',
          'queueMicrotask',
          'hrtime',
          'performance',
        ],
      });
      try {
        await expect(invite()).resolves.toBeUndefined();
      } finally {
        jest.useRealTimers();
      }

      expect(INVITATION_TTL_MS).toBe(24 * HOUR);
      expect(memberOf()).toMatchObject({
        role: 'operator',
        status: 'invited',
        first_name: 'Dilshod',
        last_name: null,
        user_id: null,
      });
      expect(memberOf()!.invite_expires_at!.getTime() - before).toBe(
        INVITATION_TTL_MS,
      );
      expect(deps.db.events.map((e) => e.type)).toContain('staff_invited');
      expect(JSON.stringify(deps.db.events)).not.toContain(OP_PHONE);
    });

    it('inviting the same phone again restarts the invitation instead of adding a row', async () => {
      await invite();
      const first = memberOf()!;
      first.invite_expires_at = new Date(Date.now() - HOUR);
      expect((await service.list(orgId))[1].status).toBe('expired');

      await invite();
      expect(memberOf()).toMatchObject({ id: first.id, status: 'invited' });
      expect(deps.db.members.filter((m) => m.phone === OP_PHONE)).toHaveLength(
        1,
      );
    });

    it('reopens a cancelled invitation', async () => {
      await invite();
      const first = memberOf()!;
      await service.disable(orgId, first.id, CTX);
      await invite();
      expect(memberOf()).toMatchObject({
        id: first.id,
        status: 'invited',
        disabled_at: null,
      });
    });

    it.each([
      ['the owner of this venue', OWNER_PHONE],
      ['a user of another venue', '+998905555555'],
    ])(
      'a phone with an account answers like a free one, and nothing is created: %s',
      async (_name, phone) => {
        if (phone !== OWNER_PHONE)
          await deps.db.user.create({ data: { phone, isActive: true } });
        const members = deps.db.members.length;

        await expect(invite(phone)).resolves.toBeUndefined();

        expect(deps.db.members).toHaveLength(members);
        expect(deps.db.events.map((e) => e.type)).toEqual([
          'staff_invite_refused',
        ]);
        expect(JSON.stringify(deps.db.events)).not.toContain(phone);
      },
    );

    it('a phone with an open invitation of another venue gets none here; once that one expires, it does', async () => {
      const other = await deps.db.user.create({
        data: { phone: '+998903333333', isActive: true },
      });
      const otherOrg = (
        await deps.organizations.create({ name: 'Other', type: 'cafe' }, other)
      ).id;
      await invite(OP_PHONE, otherOrg);
      await expect(invite()).resolves.toBeUndefined();
      expect(memberOf()).toBeUndefined();

      memberOf(OP_PHONE, otherOrg)!.invite_expires_at = new Date(
        Date.now() - HOUR,
      );
      await invite();
      expect(memberOf()).toMatchObject({ status: 'invited' });
    });

    it('rejects an invalid phone', async () => {
      await expect(invite('12345')).rejects.toMatchObject({
        code: 'invalid_phone',
      });
    });

    it(`holds at most ${INVITE_ORG_OPEN_LIMIT} open invitations; inviting one of them again still works`, async () => {
      const phone = (i: number) => `+9989011100${String(i).padStart(2, '0')}`;
      for (let i = 0; i < INVITE_ORG_OPEN_LIMIT; i++) await invite(phone(i));

      await expect(invite('+998901119999')).rejects.toMatchObject({
        code: 'too_many_invitations',
      });
      // The limit answers the same for a taken phone: it says nothing about the phone
      await expect(invite(OWNER_PHONE)).rejects.toMatchObject({
        code: 'too_many_invitations',
      });
      await expect(invite(phone(3))).resolves.toBeUndefined();

      // An expired or cancelled invitation frees a place
      memberOf(phone(0))!.invite_expires_at = new Date(Date.now() - HOUR);
      await service.disable(orgId, memberOf(phone(1))!.id, CTX);
      await invite('+998901119998');
      await invite('+998901119999');
      expect(memberOf('+998901119999')).toMatchObject({ status: 'invited' });
    });

    it(`limits a venue to ${INVITE_ORG_HOURLY_LIMIT} invitations an hour`, async () => {
      for (let i = 0; i < INVITE_ORG_HOURLY_LIMIT; i++) {
        await invite(`+9989011100${String(i).padStart(2, '0')}`);
        // Keep under the open limit: this test is about the hourly one
        memberOf(`+9989011100${String(i).padStart(2, '0')}`)!.status =
          'disabled';
      }
      await expect(invite('+998901119999')).rejects.toMatchObject({
        code: 'rate_limited',
      });
    });
  });

  describe('list', () => {
    it('the owner first, then the operators in the order they were added', async () => {
      await invite('+998901000001');
      await invite('+998901000002');
      const list = await service.list(orgId);
      expect(list.map((m) => [m.role, m.phone])).toEqual([
        ['owner', OWNER_PHONE],
        ['operator', '+998901000001'],
        ['operator', '+998901000002'],
      ]);
      expect(list[0]).toMatchObject({
        status: 'active',
        inviteExpiresAt: null,
      });
    });

    it('shows only this venue', async () => {
      const other = await deps.db.user.create({
        data: { phone: '+998903333333', isActive: true },
      });
      await deps.organizations.create({ name: 'Other', type: 'cafe' }, other);
      expect(await service.list(orgId)).toHaveLength(1);
    });
  });

  describe('disable', () => {
    async function activeOperator() {
      await invite();
      const member = memberOf()!;
      const user = await deps.db.user.create({
        data: { phone: OP_PHONE, isActive: true },
      });
      Object.assign(deps.db.members.find((m) => m.id === member.id)!, {
        user_id: user.id,
        status: 'active',
      });
      return { member, user };
    }

    it('switches the account off, ends every login at once and drops its push subscriptions', async () => {
      const { member, user } = await activeOperator();
      await service.disable(orgId, member.id, CTX);

      expect(deps.db.users.find((u) => u.id === user.id)!.isActive).toBe(false);
      expect(deps.db.members.find((m) => m.id === member.id)).toMatchObject({
        status: 'disabled',
      });
      expect(sessions.revokeAllForUser).toHaveBeenCalledWith(user.id);
      expect(push.removeAllForUser).toHaveBeenCalledWith(user.id);
      expect(deps.db.events.map((e) => e.type)).toContain('staff_disabled');
    });

    it('cancels an invitation without touching sessions', async () => {
      await invite();
      const member = memberOf()!;
      await service.disable(orgId, member.id, CTX);
      expect((await service.list(orgId))[1].status).toBe('disabled');
      expect(sessions.revokeAllForUser).not.toHaveBeenCalled();
      expect(push.removeAllForUser).not.toHaveBeenCalled();
    });

    it('is idempotent', async () => {
      const { member } = await activeOperator();
      await service.disable(orgId, member.id, CTX);
      await service.disable(orgId, member.id, CTX);
      expect(sessions.revokeAllForUser).toHaveBeenCalledTimes(1);
    });

    it('the owner cannot be disabled', async () => {
      const owner = deps.db.ownerOf(orgId)!;
      await expect(service.disable(orgId, owner.id, CTX)).rejects.toMatchObject(
        {
          code: 'forbidden',
        },
      );
      expect(deps.db.users.find((u) => u.id === ownerId)!.isActive).toBe(true);
    });

    it("another venue's member looks missing", async () => {
      const { member } = await activeOperator();
      await expect(
        service.disable('org-other', member.id, CTX),
      ).rejects.toMatchObject({ code: 'not_found' });
      expect(sessions.revokeAllForUser).not.toHaveBeenCalled();
    });
  });
});
