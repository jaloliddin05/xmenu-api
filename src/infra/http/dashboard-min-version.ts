import type { NextFunction, Request, Response } from 'express';
import type { Env, EnvIssues } from 'src/config/env/env-issues';

export const DASHBOARD_MIN_VERSION_HEADER = 'X-Dashboard-Min-Version';

const VERSION_RE = /^\d+\.\d+\.\d+$/;

/**
 * DASHBOARD_MIN_VERSION: the oldest dashboard build (its package.json version, x.y.z) that still works with this
 * API. An installed dashboard (PWA) keeps its cached shell until the operator presses «Обновить»; an older build
 * sees this value and updates itself (xmenu-dashboard/src/pwa/minVersion.js). Unset or blank: off.
 * → the version, or null when off or unreadable (validateEnv reports an unreadable value).
 */
export function dashboardMinVersion(env: Env = process.env): string | null {
  const raw = env.DASHBOARD_MIN_VERSION?.trim();
  return raw && VERSION_RE.test(raw) ? raw : null;
}

/** Startup check (validateEnv): a set but unreadable DASHBOARD_MIN_VERSION stops the start everywhere. */
export function dashboardVersionEnvIssues(env: Env = process.env): EnvIssues {
  const raw = env.DASHBOARD_MIN_VERSION?.trim();
  return !raw || VERSION_RE.test(raw)
    ? { errors: [], warnings: [] }
    : {
        errors: ['DASHBOARD_MIN_VERSION must be a version like 1.4.0'],
        warnings: [],
      };
}

/** Every response carries the minimum dashboard version while it is set (CORS exposes the header). */
export function dashboardMinVersionMiddleware(
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  const version = dashboardMinVersion();
  if (version) res.setHeader(DASHBOARD_MIN_VERSION_HEADER, version);
  next();
}
