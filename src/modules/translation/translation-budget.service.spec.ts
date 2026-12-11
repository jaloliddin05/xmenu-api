import type Redis from 'ioredis';
import { FakeRedis } from 'src/infra/redis/redis.fake';
import type { OpsNotifierService } from 'src/modules/order/notifications/ops-notifier.service';
import { TranslationBudgetService } from './translation-budget.service';

// 2026-11-21 12:00 in Tashkent (UTC+5)
const NOON = Date.UTC(2026, 10, 21, 7, 0, 0);

describe('TranslationBudgetService (audit B-04)', () => {
  const env = { ...process.env };
  let alerts: string[];
  let budget: TranslationBudgetService;
  let now: number;

  beforeEach(() => {
    process.env = {
      ...env,
      TRANSLATION_DAILY_LIMIT_PLATFORM: '10',
      TRANSLATION_DAILY_LIMIT_TENANT: '5',
    };
    alerts = [];
    budget = new TranslationBudgetService(
      new FakeRedis() as unknown as Redis,
      {
        alert: async (text: string) => {
          alerts.push(text);
        },
      } as unknown as OpsNotifierService,
    );
    now = NOON;
    budget.now = () => now;
  });
  afterAll(() => {
    process.env = env;
  });

  it('refuses the sixth request of a venue with translation_limit and retryAfter to midnight', async () => {
    for (let i = 0; i < 5; i++) await budget.consume('t1');
    await expect(budget.consume('t1')).rejects.toMatchObject({
      code: 'translation_limit',
      status: 429,
      retryAfter: 12 * 3600,
    });
  });

  it('another venue is not affected by it, the platform ceiling is shared', async () => {
    for (let i = 0; i < 5; i++) await budget.consume('t1');
    for (let i = 0; i < 5; i++) await budget.consume('t2');
    await expect(budget.consume('t3')).rejects.toMatchObject({
      code: 'translation_limit',
    });
  });

  it('a refused request takes nothing from either counter', async () => {
    for (let i = 0; i < 5; i++) await budget.consume('t1');
    await expect(budget.consume('t1')).rejects.toBeDefined();
    // platform used 5 (not 6): five more of another venue still fit
    for (let i = 0; i < 5; i++) await budget.consume('t2');
  });

  it('a new day of Tashkent starts at zero', async () => {
    for (let i = 0; i < 5; i++) await budget.consume('t1');
    now = Date.UTC(2026, 10, 21, 19, 0, 0);
    await expect(budget.consume('t1')).resolves.toBeUndefined();
  });

  it('one alert at 80% and one when full, each once a day', async () => {
    for (let i = 0; i < 5; i++) await budget.consume('t1');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toContain('80%');
    await expect(budget.consume('t1')).rejects.toBeDefined();
    await expect(budget.consume('t1')).rejects.toBeDefined();
    expect(alerts).toHaveLength(2);
    expect(alerts[1]).toContain('исчерпан');
  });

  it('a failing ops chat never changes the decision', async () => {
    budget = new TranslationBudgetService(
      new FakeRedis() as unknown as Redis,
      {
        alert: async () => {
          throw new Error('telegram down');
        },
      } as unknown as OpsNotifierService,
    );
    for (let i = 0; i < 5; i++) await budget.consume('t1');
    await expect(budget.consume('t1')).rejects.toMatchObject({
      code: 'translation_limit',
    });
  });
});
