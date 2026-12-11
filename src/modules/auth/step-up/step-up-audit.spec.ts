import { Controller, Delete, Param, Put } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppException } from 'src/infra/errors/app-exception';
import {
  createHttpApp,
  FakeOwnerSecurityNotifier,
  staffToken,
  stepUpToken,
} from 'src/infra/testing/http-app.fake';
import { StaffAccess } from '../access/staff-access.decorator';
import { makeStaffAuthDeps } from '../services/staff-auth.fake';
import { OwnerSecurityNotifier } from './owner-security-notifier.service';
import { StepUp } from './step-up.decorator';

const ORG = '11111111-1111-4111-8111-111111111111';

@Controller('critical')
class CriticalController {
  @StaffAccess('venue')
  @StepUp('payment_keys_changed')
  @Put(':provider')
  change(@Param('provider') provider: string) {
    if (provider === 'broken') throw new AppException('invalid_body');
    return { ok: true };
  }

  @StaffAccess('venue')
  @StepUp('organization_deleted')
  @Delete()
  remove() {
    return undefined;
  }
}

describe('step-up audit', () => {
  let app: INestApplication;
  const notifier = new FakeOwnerSecurityNotifier();

  beforeAll(async () => {
    app = await createHttpApp(
      {
        controllers: [CriticalController],
        providers: [{ provide: OwnerSecurityNotifier, useValue: notifier }],
      },
      [{ id: 'owner', organization: { id: ORG, slug: 'mant' } }],
    );
  });
  afterAll(() => app.close());
  beforeEach(() => {
    notifier.calls.length = 0;
  });

  const put = (provider: string, stepUp = true) => {
    const req = request(app.getHttpServer())
      .put(`/critical/${provider}`)
      .set('Authorization', `Bearer ${staffToken('owner')}`);
    if (stepUp)
      void req.set(
        'X-Step-Up-Token',
        stepUpToken('owner', 'payment_keys_changed'),
      );
    return req;
  };

  it('a successful critical action is reported once, with the provider and no values', async () => {
    const res = await put('click');
    expect(res.status).toBe(200);
    await new Promise((r) => setImmediate(r));
    expect(notifier.calls).toEqual([
      { action: 'payment_keys_changed', userId: 'owner', provider: 'click' },
    ]);
  });

  it('a route answering 204 is reported too', async () => {
    const res = await request(app.getHttpServer())
      .delete('/critical')
      .set('Authorization', `Bearer ${staffToken('owner')}`)
      .set('X-Step-Up-Token', stepUpToken('owner', 'organization_deleted'));
    expect(res.status).toBe(200);
    await new Promise((r) => setImmediate(r));
    expect(notifier.calls.map((c) => c.action)).toEqual([
      'organization_deleted',
    ]);
  });

  it('a failed action or a missing step-up is not reported', async () => {
    expect((await put('broken')).status).toBe(400);
    const refused = await put('click', false);
    expect([refused.status, refused.body.code]).toEqual([
      403,
      'step_up_required',
    ]);
    await new Promise((r) => setImmediate(r));
    expect(notifier.calls).toEqual([]);
  });
});

describe('OwnerSecurityNotifier', () => {
  const CTX = { ip: '203.0.113.5', userAgent: 'jest' };
  const actor = {
    id: 'u1',
    phone: '+998901234567',
    organization: { id: ORG, name: 'Mant' },
  };

  it('writes the action without values', async () => {
    const deps = makeStaffAuthDeps();
    const notifier = new OwnerSecurityNotifier(deps.events);

    await notifier.notify('payment_keys_changed', actor, CTX, 'payme');

    expect(deps.db.events).toEqual([
      expect.objectContaining({
        type: 'staff_payment_keys_changed',
        user_id: 'u1',
        organization_id: ORG,
        meta: { action: 'payment_keys_changed', provider: 'payme' },
      }),
    ]);
  });
});
