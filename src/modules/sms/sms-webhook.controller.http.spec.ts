import { INestApplication, Logger } from '@nestjs/common';
import request from 'supertest';
import { createHttpApp } from 'src/infra/testing/http-app.fake';
import { FakeSmsxabarnomaServer } from './providers/smsxabarnoma-server.fake';
import { SmsxabarnomaSmsProvider } from './providers/smsxabarnoma-sms.provider';
import { SmsDeliveryReportService } from './sms-delivery-report.service';
import { SMS_MESSAGE_LOG } from './sms-tokens';
import { SmsWebhookController } from './sms-webhook.controller';

const SECRET = 's'.repeat(40);

describe('POST /sms/smsxabarnoma/:secret (delivery reports)', () => {
  const env = { ...process.env };
  let app: INestApplication;
  let fake: FakeSmsxabarnomaServer;
  let report: jest.Mock;
  let logs: string[];

  beforeEach(async () => {
    fake = await new FakeSmsxabarnomaServer().start();
    process.env = {
      ...env,
      SMSXABARNOMA_API_KEY: 'sk_test',
      SMSXABARNOMA_BASE_URL: fake.url,
      SMSXABARNOMA_WEBHOOK_SECRET: SECRET,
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
        SmsxabarnomaSmsProvider,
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
    request(app.getHttpServer()).post(`/sms/smsxabarnoma/${secret}`).send(body);

  const BODY = {
    id: 'sx-1',
    externalId: 'msg-1',
    phone: '998901234567',
    status: 'DELIVERED',
    parts: 1,
    cost: 150,
    error: null,
  };

  it('a wrong secret is 404 in the common error shape and reads nothing', async () => {
    const res = await post('nope', BODY).expect(404);
    expect(res.body).toMatchObject({ code: 'not_found', status: 404 });
    expect(fake.calls).toHaveLength(0);
    expect(report).not.toHaveBeenCalled();
  });

  it('without a configured secret the route does not exist', async () => {
    delete process.env.SMSXABARNOMA_WEBHOOK_SECRET;
    await post(SECRET, BODY).expect(404);
    await post('', BODY).expect(404);
  });

  it('is public and stores the status read back from GET /sms/:id, not the one in the body', async () => {
    fake.on('GET /sms/sx-1', {
      body: { id: 'sx-1', status: 'UNDELIVERED', parts: 2, cost: 300 },
    });
    await post(SECRET, BODY).expect(200, { ok: true });
    expect(fake.callsTo('GET /sms/sx-1')).toHaveLength(1);
    expect(report).toHaveBeenCalledWith('sx-1', {
      id: 'sx-1',
      status: 'UNDELIVERED',
      parts: 2,
      cost: 300,
    });
  });

  it('a repeated report writes the same status again (idempotent)', async () => {
    fake.on('GET /sms/sx-1', {
      body: { id: 'sx-1', status: 'DELIVERED', parts: 1, cost: 150 },
    });
    await post(SECRET, BODY).expect(200);
    await post(SECRET, BODY).expect(200);
    expect(report.mock.calls).toEqual([
      report.mock.calls[0],
      report.mock.calls[0],
    ]);
  });

  it('an unknown message, a broken id or a failed read answer 200 and store nothing wrong', async () => {
    report.mockResolvedValueOnce(false);
    fake.on('GET /sms/sx-1', { body: { id: 'sx-1', status: 'SENT' } });
    await post(SECRET, BODY).expect(200);
    await post(SECRET, { id: '../balance' }).expect(200);
    await post(SECRET, {}).expect(200);
    fake.on('GET /sms/sx-2', { status: 500 });
    await post(SECRET, { ...BODY, id: 'sx-2' }).expect(200);
    expect(report).toHaveBeenCalledTimes(1);
  });

  it('the log has neither the phone nor the secret', async () => {
    fake.on('GET /sms/sx-1', { body: { id: 'sx-1', status: 'DELIVERED' } });
    await post(SECRET, BODY).expect(200);
    await post('wrong-secret', BODY).expect(404);
    const all = logs.join('\n');
    expect(all).toContain('sx-1');
    expect(all).not.toMatch(/998901234567|sss|wrong-secret/);
  });
});
