import type { NextFunction, Request, Response } from 'express';
import {
  DASHBOARD_MIN_VERSION_HEADER,
  dashboardMinVersion,
  dashboardMinVersionMiddleware,
  dashboardVersionEnvIssues,
} from './dashboard-min-version';

describe('DASHBOARD_MIN_VERSION', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  const run = () => {
    const res = { setHeader: jest.fn() };
    const next = jest.fn();
    dashboardMinVersionMiddleware(
      {} as Request,
      res as unknown as Response,
      next as NextFunction,
    );
    return { res, next };
  };

  it('unset or blank: off, no header', () => {
    expect(dashboardMinVersion({})).toBeNull();
    expect(dashboardMinVersion({ DASHBOARD_MIN_VERSION: ' ' })).toBeNull();
    delete process.env.DASHBOARD_MIN_VERSION;
    const { res, next } = run();
    expect(res.setHeader).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalled();
  });

  it('set: every response carries it', () => {
    process.env.DASHBOARD_MIN_VERSION = '1.3.0';
    const { res, next } = run();
    expect(res.setHeader).toHaveBeenCalledWith(
      DASHBOARD_MIN_VERSION_HEADER,
      '1.3.0',
    );
    expect(next).toHaveBeenCalled();
  });

  it('an unreadable value stops the start and is never sent', () => {
    expect(
      dashboardVersionEnvIssues({ DASHBOARD_MIN_VERSION: 'v2' }).errors,
    ).toEqual(['DASHBOARD_MIN_VERSION must be a version like 1.4.0']);
    expect(
      dashboardVersionEnvIssues({ DASHBOARD_MIN_VERSION: '2.0.1' }).errors,
    ).toEqual([]);
    expect(dashboardVersionEnvIssues({}).errors).toEqual([]);
    expect(dashboardMinVersion({ DASHBOARD_MIN_VERSION: '1.2' })).toBeNull();
  });
});
