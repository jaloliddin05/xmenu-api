import {
  registerDecorator,
  type ValidationArguments,
  type ValidationOptions,
} from 'class-validator';

/** Push services of the browsers; a subscription endpoint may only point at them (audit B-03). */
const PUSH_SERVICE_DOMAINS = [
  'fcm.googleapis.com',
  'push.services.mozilla.com',
  'notify.windows.com',
  'web.push.apple.com',
] as const;

/** Exact match or a subdomain: the suffix starts with a dot, so `evilfcm.googleapis.com` is not allowed. */
export function isPushServiceHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return PUSH_SERVICE_DOMAINS.some(
    (domain) => host === domain || host.endsWith(`.${domain}`),
  );
}

/** An https URL of a push service: no credentials, default port. */
export function isPushEndpoint(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    !url.port &&
    isPushServiceHost(url.hostname)
  );
}

/** class-validator rule for `isPushEndpoint`. */
export function IsPushEndpoint(options?: ValidationOptions) {
  return (target: object, propertyName: string) =>
    registerDecorator({
      name: 'isPushEndpoint',
      target: target.constructor,
      propertyName,
      options,
      validator: {
        validate: (value: unknown) => isPushEndpoint(value),
        defaultMessage: (args?: ValidationArguments) =>
          `${args?.property} must be an https URL of a browser push service`,
      },
    });
}
