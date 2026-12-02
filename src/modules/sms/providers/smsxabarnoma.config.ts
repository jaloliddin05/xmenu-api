import { Env, EnvIssues, isProduction } from 'src/config/env/env-issues';

export const DEFAULT_SMSXABARNOMA_BASE_URL = 'https://smsxabarnoma.uz/api/v1';
/** The only host production sends the API key and the guests' phones to */
export const SMSXABARNOMA_HOST = 'smsxabarnoma.uz';
/** Balance (in sums) below which the daily check alerts the ops chat */
export const DEFAULT_SMS_BALANCE_ALERT_THRESHOLD = 30000;
/** The webhook secret is a path segment: at least this long in production (gen-secrets.sh makes 64 hex characters) */
export const SMSXABARNOMA_WEBHOOK_SECRET_MIN = 32;

/** API base without the trailing slash: SMSXABARNOMA_BASE_URL (tests point it at a fake) or the official address. */
export function smsxabarnomaBaseUrl(env: Env = process.env): string {
  const raw = env.SMSXABARNOMA_BASE_URL?.trim();
  return (raw || DEFAULT_SMSXABARNOMA_BASE_URL).replace(/\/+$/, '');
}

export function smsxabarnomaApiKey(env: Env = process.env): string | null {
  return env.SMSXABARNOMA_API_KEY?.trim() || null;
}

export function smsxabarnomaWebhookSecret(
  env: Env = process.env,
): string | null {
  return env.SMSXABARNOMA_WEBHOOK_SECRET?.trim() || null;
}

export function smsBalanceAlertThreshold(env: Env = process.env): number {
  const n = Number(env.SMS_BALANCE_ALERT_THRESHOLD);
  return env.SMS_BALANCE_ALERT_THRESHOLD && Number.isFinite(n) && n >= 0
    ? n
    : DEFAULT_SMS_BALANCE_ALERT_THRESHOLD;
}

/** https://smsxabarnoma.uz/<path>, nothing else: no port, credentials, query or fragment. */
function isOfficialBase(base: string): boolean {
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    return false;
  }
  return (
    url.protocol === 'https:' &&
    url.hostname === SMSXABARNOMA_HOST &&
    !url.port &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash
  );
}

/**
 * Startup check of the smsxabarnoma settings when it is the provider (smsEnvIssues): the key everywhere it is
 * chosen in production, the official https host in production (any other base would get the key and every phone),
 * a webhook secret long enough in production (without it no delivery reports come back).
 */
export function smsxabarnomaEnvIssues(env: Env = process.env): EnvIssues {
  const issues: EnvIssues = { errors: [], warnings: [] };
  const base = smsxabarnomaBaseUrl(env);
  const secret = smsxabarnomaWebhookSecret(env);
  if (isProduction(env)) {
    if (!smsxabarnomaApiKey(env))
      issues.errors.push(
        'SMS_PROVIDER=smsxabarnoma needs SMSXABARNOMA_API_KEY',
      );
    if (!isOfficialBase(base))
      issues.errors.push(
        `SMSXABARNOMA_BASE_URL must be https://${SMSXABARNOMA_HOST}/… (or unset) when NODE_ENV=production`,
      );
    if (!secret || secret.length < SMSXABARNOMA_WEBHOOK_SECRET_MIN)
      issues.errors.push(
        `SMSXABARNOMA_WEBHOOK_SECRET must be at least ${SMSXABARNOMA_WEBHOOK_SECRET_MIN} characters when NODE_ENV=production`,
      );
    return issues;
  }
  let url: URL | null = null;
  try {
    url = new URL(base);
  } catch {
    // reported below
  }
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:'))
    issues.errors.push('SMSXABARNOMA_BASE_URL must be an http(s) URL');
  if (!secret)
    issues.warnings.push(
      'SMSXABARNOMA_WEBHOOK_SECRET is not set: SMS delivery reports are not received',
    );
  return issues;
}
