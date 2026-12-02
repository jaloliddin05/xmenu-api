import { INestApplication, Logger } from '@nestjs/common';
import request from 'supertest';
import { createHttpApp } from 'src/infra/testing/http-app.fake';
import { FakeDevsmsServer } from './providers/devsms-server.fake';
import { DevsmsSmsProvider } from './providers/devsms-sms.provider';
import { SmsDeliveryReportService } from './sms-delivery-report.service';
import { SMS_MESSAGE_LOG } from './sms-tokens';
import { SmsWebhookController } from './sms-webhook.controller';

const SECRET = 's'.repeat(40);

describe('POST /sms/devsms/:secret (delivery reports)', () => {
  const env = { ...process.env };
  let app: INestApplication;
  let fake: FakeDevsmsServer;
  let report: jest.Mock;
  let logs: string[];

  beforeEach(async () => {
    fake = await new FakeDevsmsServer().start();
    process.env = {
      ...env,
      DEVSMS_API_KEY: 'tok_test',
      DEVSMS_BASE_URL: fake.url,
      DEVSMS_WEBHOOK_SECRET: SECRET,
    };
    report = jest.fn(async () => true);
    logs = [];
    for (const level of ['log', 'warn'] as const)
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((m: unknown) => void logs.push(String(m)));
    app = await createHttpApp({
      controllers: [SmsWebhookController],
      providers: [
        SmsDeliveryReportService,
        DevsmsSmsProvider,
        { provide: SMS_MESSAGE_LOG, useValue: { report } },
      ],
    });
  });
  afterEach(async () => {
    await app.close();
    await fake.stop();
    jest.restoreAllMocks();
  });
  afterAll(() => {
    process.env = env;
  });

  const post = (secret: string, body: object) =>
    request(app.getHttpServer()).post(`/sms/devsms/${secret}`).send(body);

  const BODY = {
    sms_id: 126,
    request_id: 'r-1',
    phone: '998901234567',
    status: 'delivered',
    sent_at: null,
    delivered_at: null,
    failed_at: null,
  };
  const status = (id: number, s: string) => ({
    body: { success: true, data: { sms_id: id, status: s } },
  });

  it('a wrong secret is 404 in the common error shape and reads nothing', async () => {
    const res = await post('nope', BODY).expect(404);
    expect(res.body).toMatchObject({ code: 'not_found', status: 404 });
    expect(fake.calls).toHaveLength(0);
    expect(report).not.toHaveBeenCalled();
  });

  it('without a configured secret the route does not exist', async () => {
    delete process.env.DEVSMS_WEBHOOK_SECRET;
    await post(SECRET, BODY).expect(404);
    await post('', BODY).expect(404);
  });

  it('is public and stores the status read back from GET /sms/status, not the one in the body', async () => {
    fake.on('GET /sms/status?sms_id=126', status(126, 'failed'));
    await post(SECRET, BODY).expect(200, { ok: true });
    expect(fake.callsTo('GET /sms/status?sms_id=126')).toHaveLength(1);
    expect(report).toHaveBeenCalledWith('126', {
      status: 'FAILED',
      parts: null,
      cost: null,
    });
  });

  it('a repeated report writes the same status again (idempotent)', async () => {
    fake.on('GET /sms/status?sms_id=126', status(126, 'delivered'));
    await post(SECRET, BODY).expect(200);
    await post(SECRET, BODY).expect(200);
    expect(report.mock.calls).toEqual([
      report.mock.calls[0],
      report.mock.calls[0],
    ]);
  });

  it('an unknown message, a broken id or a failed read answer 200 and store nothing wrong', async () => {
    report.mockResolvedValueOnce(false);
    fake.on('GET /sms/status?sms_id=126', status(126, 'sent'));
    await post(SECRET, BODY).expect(200);
    await post(SECRET, { sms_id: '../balance' }).expect(200);
    await post(SECRET, {}).expect(200);
    fake.on('GET /sms/status?sms_id=127', { status: 500 });
    await post(SECRET, { ...BODY, sms_id: 127 }).expect(200);
    expect(report).toHaveBeenCalledTimes(1);
  });

  it('the log has neither the phone nor the secret', async () => {
    fake.on('GET /sms/status?sms_id=126', status(126, 'delivered'));
    await post(SECRET, BODY).expect(200);
    await post('wrong-secret', BODY).expect(404);
    const all = logs.join('\n');
    expect(all).toContain('126');
    expect(all).not.toMatch(/998901234567|sss|wrong-secret/);
  });
});
