import { Env, EnvIssues, isProduction } from 'src/config/env/env-issues';

export const DEFAULT_CLICK_MERCHANT_API_BASE_URL = 'https://api.click.uz';

/**
 * Base of the Click Merchant API calls (refunds): CLICK_MERCHANT_API_BASE_URL (tests and e2e point it at a fake
 * Click), the official address by default. Read on every call, so a test can change it at runtime.
 */
export function clickApiBaseUrl(env: Env = process.env): string {
  const raw = env.CLICK_MERCHANT_API_BASE_URL?.trim();
  return (raw || DEFAULT_CLICK_MERCHANT_API_BASE_URL).replace(/\/+$/, '');
}

/**
 * Startup check (validateEnv): production calls the official Click host only (another base would receive the
 * venues' Click keys); elsewhere an http(s) URL, and an unofficial one is a warning.
 */
export function clickApiEnvIssues(env: Env = process.env): EnvIssues {
  const base = clickApiBaseUrl(env);
  const issues: EnvIssues = { errors: [], warnings: [] };
  if (base === DEFAULT_CLICK_MERCHANT_API_BASE_URL) return issues;
  if (isProduction(env)) {
    issues.errors.push(
      `CLICK_MERCHANT_API_BASE_URL must be ${DEFAULT_CLICK_MERCHANT_API_BASE_URL} (or unset) when NODE_ENV=production`,
    );
    return issues;
  }
  let url: URL | null = null;
  try {
    url = new URL(base);
  } catch {
    // reported below
  }
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
    issues.errors.push('CLICK_MERCHANT_API_BASE_URL must be an http(s) URL');
    return issues;
  }
  issues.warnings.push(
    'CLICK_MERCHANT_API_BASE_URL is not the default: Click refunds do not go to Click',
  );
  return issues;
}
