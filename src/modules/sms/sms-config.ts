import { Env, EnvIssues, isProduction } from 'src/config/env/env-issues';
import {
  smsxabarnomaApiKey,
  smsxabarnomaEnvIssues,
} from './providers/smsxabarnoma.config';

export const SMS_PROVIDER_NAMES = [
  'eskiz',
  'smsxabarnoma',
  'telegram',
  'console',
] as const;
export type SmsProviderName = (typeof SMS_PROVIDER_NAMES)[number];

/**
 * Providers production refuses (audit S-01): console swallows every code, telegram posts every code of every guest
 * and owner into one group chat.
 */
const NOT_IN_PRODUCTION: readonly SmsProviderName[] = ['console', 'telegram'];

const PROVIDERS_TEXT = 'eskiz, smsxabarnoma, telegram or console';

function isProviderName(name: string): name is SmsProviderName {
  return (SMS_PROVIDER_NAMES as readonly string[]).includes(name);
}

function notInProduction(name: SmsProviderName): string {
  return `SMS_PROVIDER=${name} is not allowed when NODE_ENV=production`;
}

/** SMS_PROVIDER (default: eskiz in production, console elsewhere); production refuses console and telegram. */
export function resolveSmsProviderName(
  env: NodeJS.ProcessEnv = process.env,
): SmsProviderName {
  const isProd = env.NODE_ENV === 'production';
  const name = env.SMS_PROVIDER || (isProd ? 'eskiz' : 'console');
  if (!isProviderName(name))
    throw new Error(`SMS_PROVIDER must be ${PROVIDERS_TEXT}`);
  // Fail at boot, not on the first OTP
  if (isProd && NOT_IN_PRODUCTION.includes(name))
    throw new Error(notInProduction(name));
  return name;
}

/**
 * Whether the chosen provider has what it needs to send: eskiz its credentials, smsxabarnoma its API key, telegram
 * the OTP group bot and chat (OTP_BOT, XMENU_CHAT_ID), console a non-production run (production refuses console and
 * telegram at boot). A static configuration check, not a probe of the provider: a provider that is down still
 * answers 503 sms_unavailable per request.
 */
export function isSmsConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.SMS_PROVIDER as SmsProviderName | undefined;
  if (env.NODE_ENV === 'production' && raw && NOT_IN_PRODUCTION.includes(raw))
    return false;
  switch (resolveSmsProviderName(env)) {
    case 'eskiz':
      return Boolean(env.ESKIZ_EMAIL && env.ESKIZ_PASSWORD);
    case 'smsxabarnoma':
      return Boolean(smsxabarnomaApiKey(env));
    case 'telegram':
      return Boolean(env.OTP_BOT && env.XMENU_CHAT_ID);
    case 'console':
      return true;
  }
}

/**
 * Startup check (validateEnv): a known provider, never console or telegram in production, and in production a
 * provider that has what it needs (owners could not sign up and customers could not log in otherwise).
 */
export function smsEnvIssues(env: Env = process.env): EnvIssues {
  const issues: EnvIssues = { errors: [], warnings: [] };
  const raw = env.SMS_PROVIDER;
  if (raw && !isProviderName(raw)) {
    issues.errors.push(`SMS_PROVIDER must be ${PROVIDERS_TEXT}`);
    return issues;
  }
  if (
    isProduction(env) &&
    raw &&
    NOT_IN_PRODUCTION.includes(raw as SmsProviderName)
  ) {
    issues.errors.push(notInProduction(raw as SmsProviderName));
    return issues;
  }
  const name = resolveSmsProviderName(env);
  if (name === 'smsxabarnoma') return smsxabarnomaEnvIssues(env);
  if (isProduction(env) && !isSmsConfigured(env))
    issues.errors.push(
      'SMS_PROVIDER=eskiz needs ESKIZ_EMAIL and ESKIZ_PASSWORD',
    );
  return issues;
}
