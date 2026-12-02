import {
  isSmsConfigured,
  resolveSmsProviderName,
  smsEnvIssues,
} from './sms.module';

describe('resolveSmsProviderName', () => {
  it('defaults to console outside production and eskiz in production', () => {
    expect(resolveSmsProviderName({ NODE_ENV: 'development' })).toBe('console');
    expect(resolveSmsProviderName({ NODE_ENV: 'production' })).toBe('eskiz');
  });

  it('refuses the console provider in production', () => {
    expect(() =>
      resolveSmsProviderName({
        NODE_ENV: 'production',
        SMS_PROVIDER: 'console',
      }),
    ).toThrow(/not allowed/);
  });

  it('refuses the telegram group provider in production (audit S-01), keeps it elsewhere', () => {
    expect(() =>
      resolveSmsProviderName({
        NODE_ENV: 'production',
        SMS_PROVIDER: 'telegram',
      }),
    ).toThrow(/not allowed/);
    expect(
      resolveSmsProviderName({
        NODE_ENV: 'development',
        SMS_PROVIDER: 'telegram',
      }),
    ).toBe('telegram');
  });

  it('accepts smsxabarnoma everywhere', () => {
    for (const NODE_ENV of ['production', 'development'])
      expect(
        resolveSmsProviderName({ NODE_ENV, SMS_PROVIDER: 'smsxabarnoma' }),
      ).toBe('smsxabarnoma');
  });

  it('rejects unknown providers', () => {
    expect(() =>
      resolveSmsProviderName({ SMS_PROVIDER: 'carrier-pigeon' }),
    ).toThrow();
  });
});

describe('isSmsConfigured', () => {
  it('needs the Eskiz credentials when Eskiz is the provider', () => {
    const env = { NODE_ENV: 'production', SMS_PROVIDER: 'eskiz' };
    expect(isSmsConfigured(env)).toBe(false);
    expect(isSmsConfigured({ ...env, ESKIZ_EMAIL: 'a@b.uz' })).toBe(false);
    expect(
      isSmsConfigured({ ...env, ESKIZ_EMAIL: 'a@b.uz', ESKIZ_PASSWORD: 'x' }),
    ).toBe(true);
  });

  it('needs the OTP group bot and chat when telegram is the provider', () => {
    const env = { NODE_ENV: 'development', SMS_PROVIDER: 'telegram' };
    expect(isSmsConfigured(env)).toBe(false);
    expect(isSmsConfigured({ ...env, OTP_BOT: '1:T' })).toBe(false);
    expect(isSmsConfigured({ ...env, XMENU_CHAT_ID: '-100' })).toBe(false);
    expect(
      isSmsConfigured({ ...env, OTP_BOT: '1:T', XMENU_CHAT_ID: '-100' }),
    ).toBe(true);
    // Production refuses it at boot; if asked anyway, it is not a working provider there
    expect(
      isSmsConfigured({
        NODE_ENV: 'production',
        SMS_PROVIDER: 'telegram',
        OTP_BOT: '1:T',
        XMENU_CHAT_ID: '-100',
      }),
    ).toBe(false);
  });

  it('needs the API key when smsxabarnoma is the provider', () => {
    const env = { NODE_ENV: 'production', SMS_PROVIDER: 'smsxabarnoma' };
    expect(isSmsConfigured(env)).toBe(false);
    expect(isSmsConfigured({ ...env, SMSXABARNOMA_API_KEY: '  ' })).toBe(false);
    expect(isSmsConfigured({ ...env, SMSXABARNOMA_API_KEY: 'sk_x' })).toBe(
      true,
    );
  });

  it('console needs nothing outside production, and is never configured in production', () => {
    expect(
      isSmsConfigured({ NODE_ENV: 'development', SMS_PROVIDER: 'console' }),
    ).toBe(true);
    // The default provider outside production
    expect(isSmsConfigured({ NODE_ENV: 'development' })).toBe(true);
    expect(isSmsConfigured({ NODE_ENV: 'test' })).toBe(true);
    expect(
      isSmsConfigured({ NODE_ENV: 'production', SMS_PROVIDER: 'console' }),
    ).toBe(false);
  });

  it('production without SMS_PROVIDER means Eskiz', () => {
    expect(isSmsConfigured({ NODE_ENV: 'production' })).toBe(false);
    expect(
      isSmsConfigured({
        NODE_ENV: 'production',
        ESKIZ_EMAIL: 'a@b.uz',
        ESKIZ_PASSWORD: 'x',
      }),
    ).toBe(true);
  });
});

describe('smsEnvIssues', () => {
  it('rejects an unknown provider, and console and telegram in production', () => {
    expect(smsEnvIssues({ SMS_PROVIDER: 'pigeon' }).errors).toEqual([
      expect.stringContaining('SMS_PROVIDER'),
    ]);
    for (const SMS_PROVIDER of ['console', 'telegram'])
      expect(
        smsEnvIssues({
          NODE_ENV: 'production',
          SMS_PROVIDER,
          OTP_BOT: '1:T',
          XMENU_CHAT_ID: '-100',
        }).errors,
      ).toEqual([
        `SMS_PROVIDER=${SMS_PROVIDER} is not allowed when NODE_ENV=production`,
      ]);
  });

  it('outside production telegram and console stay allowed', () => {
    for (const SMS_PROVIDER of ['console', 'telegram'])
      expect(
        smsEnvIssues({ NODE_ENV: 'development', SMS_PROVIDER }).errors,
      ).toEqual([]);
  });

  describe('smsxabarnoma', () => {
    const SECRET = 'a'.repeat(32);
    const prod = {
      NODE_ENV: 'production',
      SMS_PROVIDER: 'smsxabarnoma',
      SMSXABARNOMA_API_KEY: 'sk_live',
      SMSXABARNOMA_WEBHOOK_SECRET: SECRET,
    };

    it('production with the key, the official host and a long secret starts', () => {
      expect(smsEnvIssues(prod)).toEqual({ errors: [], warnings: [] });
      expect(
        smsEnvIssues({
          ...prod,
          SMSXABARNOMA_BASE_URL: 'https://smsxabarnoma.uz/api/v1/',
        }).errors,
      ).toEqual([]);
    });

    it('production without the key does not start', () => {
      expect(
        smsEnvIssues({ ...prod, SMSXABARNOMA_API_KEY: '' }).errors,
      ).toEqual([expect.stringContaining('SMSXABARNOMA_API_KEY')]);
    });

    it.each([
      'http://smsxabarnoma.uz/api/v1',
      'https://evil.example/api/v1',
      'https://smsxabarnoma.uz.evil.example/api/v1',
      'https://smsxabarnoma.uz:8443/api/v1',
      'https://user:pw@smsxabarnoma.uz/api/v1',
    ])('production refuses the base %s', (base) => {
      expect(
        smsEnvIssues({ ...prod, SMSXABARNOMA_BASE_URL: base }).errors,
      ).toEqual([expect.stringContaining('SMSXABARNOMA_BASE_URL')]);
    });

    it('production needs a webhook secret of 32+ characters', () => {
      for (const secret of [undefined, 'short'])
        expect(
          smsEnvIssues({ ...prod, SMSXABARNOMA_WEBHOOK_SECRET: secret }).errors,
        ).toEqual([expect.stringContaining('SMSXABARNOMA_WEBHOOK_SECRET')]);
    });

    it('development accepts a fake base and warns without a secret', () => {
      const r = smsEnvIssues({
        NODE_ENV: 'development',
        SMS_PROVIDER: 'smsxabarnoma',
        SMSXABARNOMA_BASE_URL: 'http://127.0.0.1:4999',
      });
      expect(r.errors).toEqual([]);
      expect(r.warnings).toEqual([
        expect.stringContaining('SMSXABARNOMA_WEBHOOK_SECRET'),
      ]);
      expect(
        smsEnvIssues({
          NODE_ENV: 'development',
          SMS_PROVIDER: 'smsxabarnoma',
          SMSXABARNOMA_BASE_URL: 'ftp://x',
        }).errors,
      ).toEqual([expect.stringContaining('http(s)')]);
    });
  });

  it('production needs the credentials of the chosen provider', () => {
    expect(smsEnvIssues({ NODE_ENV: 'production' }).errors).toEqual([
      expect.stringContaining('ESKIZ_EMAIL'),
    ]);
    expect(
      smsEnvIssues({
        NODE_ENV: 'production',
        ESKIZ_EMAIL: 'a@b.uz',
        ESKIZ_PASSWORD: 'p',
      }).errors,
    ).toEqual([]);
  });

  it('development without credentials is not an error (the feature is off)', () => {
    expect(
      smsEnvIssues({ NODE_ENV: 'development', SMS_PROVIDER: 'eskiz' }).errors,
    ).toEqual([]);
  });
});
