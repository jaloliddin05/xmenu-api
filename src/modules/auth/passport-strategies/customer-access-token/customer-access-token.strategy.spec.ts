import { AppException } from 'src/infra/errors/app-exception';
import { ERROR_CODES } from 'src/infra/errors/error-codes';
import { CustomerSessionService } from '../../services/customer-session.service';
import { CustomerAccessTokenStrategy } from './customer-access-token.strategy';

/** A deleted guest (or a logged-out login): its sid is on the denylist, the still valid JWT is refused at once. */
describe('CustomerAccessTokenStrategy.validate', () => {
  const keys = new Set<string>();
  const redis = {
    set: jest.fn(async (key: string) => {
      keys.add(key);
      return 'OK';
    }),
    exists: jest.fn(async (key: string) => (keys.has(key) ? 1 : 0)),
  };
  const cfg = { accessSecret: 's'.repeat(32), accessTtlSeconds: 900 };
  const sessions = new CustomerSessionService(
    {} as never,
    {} as never,
    {} as never,
    redis as never,
    cfg as never,
  );
  const strategy = new CustomerAccessTokenStrategy(cfg as never, sessions);
  const req = { tenant: { id: 't1' } } as never;
  const payload = { sub: 'c1', tid: 't1', sid: 'fam-1' };

  it('accepts a token of a live login and refuses it with 401 invalid_token once the sid is denied', async () => {
    await expect(strategy.validate(req, payload)).resolves.toEqual({
      customerId: 'c1',
      tenantId: 't1',
      sid: 'fam-1',
    });

    await sessions.denySid('fam-1');
    const err = await strategy.validate(req, payload).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppException);
    expect((err as AppException).code).toBe('invalid_token');
    expect(ERROR_CODES.invalid_token.status).toBe(401);
  });
});
