import { Logger } from '@nestjs/common';
import type Redis from 'ioredis';
import { FakeRedis } from 'src/infra/redis/redis.fake';
import type { OpsNotifierService } from 'src/modules/order/notifications/ops-notifier.service';
import type {
  SmsTransportMeta,
  SmsTransportResult,
} from './providers/sms-provider.interface';
import type { SmsAlertService } from './sms-alert.service';
import { BudgetedSmsProvider, SmsBudgetService } from './sms-budget.service';
import type {
  SmsMessageLog,
  SmsMessageRef,
  SmsMessageStart,
} from './sms-message.store';
import { SmsProviderError } from './sms-provider-error';

interface Row {
  id: string;
  key: string;
  status: string;
  purpose: string;
  organizationId?: string;
  providerId?: string;
  error?: string;
}

/** sms_message in memory: upsert by idempotency key, like SmsMessageStore. */
class FakeSmsLog implements SmsMessageLog {
  readonly rows = new Map<string, Row>();
  failStart = false;

  async start(input: SmsMessageStart): Promise<SmsMessageRef> {
    if (this.failStart) throw new Error('db down');
    const id = `msg-${this.rows.size + 1}`;
    const key = input.idempotencyKey ?? id;
    const existing = [...this.rows.values()].find((r) => r.key === key);
    if (existing) return { id: existing.id, idempotencyKey: key };
    this.rows.set(id, {
      id,
      key,
      status: 'SENDING',
      purpose: input.purpose,
      organizationId: input.organizationId,
    });
    return { id, idempotencyKey: key };
  }

  async accepted(id: string, r: SmsTransportResult) {
    const row = this.rows.get(id)!;
    row.status = r.status ?? 'SENT';
    row.providerId = r.providerId;
  }

  async failed(id: string, code: string) {
    const row = this.rows.get(id)!;
    row.status = 'FAILED';
    row.error = code;
  }

  async report() {
    return false;
  }
}

describe('BudgetedSmsProvider: delivery record and alerts', () => {
  const env = { ...process.env };
  let log: FakeSmsLog;
  let alerts: { providerFailed: jest.Mock };
  let metas: SmsTransportMeta[];
  let texts: string[];
  let reply: () => Promise<SmsTransportResult | void>;
  let warn: jest.SpyInstance;

  function wrapper() {
    const budget = new SmsBudgetService(
      new FakeRedis() as unknown as Redis,
      { alert: async () => undefined } as unknown as OpsNotifierService,
    );
    return new BudgetedSmsProvider(
      {
        name: 'smsxabarnoma',
        send: async (_phone: string, text: string, meta: SmsTransportMeta) => {
          metas.push(meta);
          texts.push(text);
          return reply();
        },
      },
      budget,
      log,
      alerts as unknown as SmsAlertService,
    );
  }

  const logged = () => warn.mock.calls.map((c) => String(c[0])).join('\n');

  beforeEach(() => {
    process.env = { ...env };
    delete process.env.SMS_DAILY_LIMIT_PLATFORM;
    delete process.env.SMS_DAILY_LIMIT_TENANT;
    log = new FakeSmsLog();
    alerts = { providerFailed: jest.fn(async () => true) };
    metas = [];
    texts = [];
    reply = async () => ({
      providerId: 'p-1',
      status: 'QUEUED',
      parts: 1,
      cost: 150,
    });
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });
  afterEach(() => warn.mockRestore());
  afterAll(() => {
    process.env = env;
  });

  it('records the message before sending: our id goes to the provider, its answer to the row', async () => {
    await expect(
      wrapper().send('+998901234567', 'Код 123456', {
        tenantId: 'venue-a',
        purpose: 'guest_otp',
      }),
    ).resolves.toEqual({ delayed: false });
    expect(metas).toEqual([{ messageId: 'msg-1', idempotencyKey: 'msg-1' }]);
    expect(log.rows.get('msg-1')).toMatchObject({
      status: 'QUEUED',
      providerId: 'p-1',
      organizationId: 'venue-a',
      purpose: 'guest_otp',
    });
  });

  it('two codes are two messages with their own keys', async () => {
    const w = wrapper();
    await w.send('+998901234567', 'a', { purpose: 'guest_otp' });
    await w.send('+998901234567', 'b', { purpose: 'guest_otp' });
    expect(new Set(metas.map((m) => m.idempotencyKey)).size).toBe(2);
  });

  it('a retried job sends with the same idempotency key and keeps one row', async () => {
    reply = async () => {
      throw new SmsProviderError('unavailable', null, null);
    };
    const opts = {
      purpose: 'branch_escalation' as const,
      idempotencyKey: 'esc-sms:o-1',
    };
    await expect(
      wrapper().send('+998901234567', 't', opts),
    ).rejects.toBeInstanceOf(SmsProviderError);
    reply = async () => ({ providerId: 'p-9', status: 'QUEUED' });
    await wrapper().send('+998901234567', 't', opts);
    expect(metas).toEqual([
      { messageId: 'msg-1', idempotencyKey: 'esc-sms:o-1' },
      { messageId: 'msg-1', idempotencyKey: 'esc-sms:o-1' },
    ]);
    expect(log.rows.size).toBe(1);
    expect(log.rows.get('msg-1')).toMatchObject({
      status: 'QUEUED',
      providerId: 'p-9',
    });
  });

  it('PENDING_REVIEW comes back as delayed', async () => {
    reply = async () => ({
      providerId: 'p-2',
      status: 'PENDING_REVIEW',
      delayed: true,
    });
    await expect(
      wrapper().send('+998901234567', 't', { purpose: 'guest_otp' }),
    ).resolves.toEqual({ delayed: true });
    expect(log.rows.get('msg-1')?.status).toBe('PENDING_REVIEW');
  });

  it('a provider refusal marks the row, alerts with the template and is rethrown; the log has no phone or code', async () => {
    reply = async () => {
      throw new SmsProviderError('content_blocked', 400, 'CONTENT_BLOCKED');
    };
    await expect(
      wrapper().send('+998901234567', 'Код входа Mant: 123456', {
        purpose: 'guest_otp',
        template: 'Код входа {brand}: {code}',
      }),
    ).rejects.toBeInstanceOf(SmsProviderError);
    expect(log.rows.get('msg-1')).toMatchObject({
      status: 'FAILED',
      error: 'CONTENT_BLOCKED',
    });
    expect(alerts.providerFailed).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'content_blocked' }),
      {
        provider: 'smsxabarnoma',
        purpose: 'guest_otp',
        template: 'Код входа {brand}: {code}',
      },
    );
    expect(logged()).toContain('content_blocked');
    expect(logged()).not.toMatch(/998901234567|123456/);
  });

  it('any other failure is logged with phones masked and alerts nobody', async () => {
    reply = async () => {
      throw new Error('chat said no to +998901234567');
    };
    await expect(
      wrapper().send('+998901234567', 't', { purpose: 'staff_otp' }),
    ).rejects.toThrow();
    expect(logged()).not.toContain('998901234567');
    expect(alerts.providerFailed).not.toHaveBeenCalled();
    expect(log.rows.get('msg-1')?.status).toBe('FAILED');
  });

  it('a database hiccup never stops the SMS', async () => {
    log.failStart = true;
    await expect(
      wrapper().send('+998901234567', 't', {
        purpose: 'staff_notice',
        idempotencyKey: 'owner-notice:7',
      }),
    ).resolves.toEqual({ delayed: false });
    expect(metas[0].idempotencyKey).toBe('owner-notice:7');
    expect(texts).toEqual(['t']);
  });
});
