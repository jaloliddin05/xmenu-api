import { INestApplication } from '@nestjs/common';
import { json, urlencoded } from 'express';
import type { NextFunction, Request, Response } from 'express';
import {
  CSP_REPORT_PATH,
  cspReportBodyParser,
} from 'src/modules/csp-report/csp-report.body';
import {
  DELIVERY_AREA_BODY_LIMIT,
  DELIVERY_AREA_PATH,
} from 'src/modules/delivery/delivery-area.body';
import { createValidationPipe } from '../validators/validation-errors';
import { AppErrorFilter } from './app-error-filter';
import { AppException } from './app-exception';
import { dashboardMinVersionMiddleware } from '../http/dashboard-min-version';
import { requestIdMiddleware } from './request-id';

/**
 * Broken JSON from body-parser becomes 400 invalid_body. Nest would turn the parser's SyntaxError into
 * a plain 400 that cannot be told apart from other ones.
 */
function bodyParseErrors(
  err: unknown,
  _req: Request,
  _res: Response,
  next: NextFunction,
): void {
  const type = (err as { type?: unknown } | null)?.type;
  next(type === 'entity.parse.failed' ? new AppException('invalid_body') : err);
}

/**
 * Request ids, the minimum dashboard version header, body parsers, the error filter and the validation pipe, as main.ts and the HTTP specs
 * wire them. The parsers are the ones Nest would add (same defaults); registered here Nest skips its own.
 * CSP reports get their own raw text parser first (16 KB, broken JSON is not an error there). The venue delivery
 * area PUT takes up to 256 KB (drawn outlines); every other route keeps the default 100 KB.
 */
export function configureErrorHandling(app: INestApplication): void {
  app.use(requestIdMiddleware);
  app.use(dashboardMinVersionMiddleware);
  app.use(CSP_REPORT_PATH, cspReportBodyParser);
  const areaBody = json({ limit: DELIVERY_AREA_BODY_LIMIT });
  app.use(
    DELIVERY_AREA_PATH,
    (req: Request, res: Response, next: NextFunction) =>
      req.method === 'PUT' ? areaBody(req, res, next) : next(),
  );
  app.use(json(), urlencoded({ extended: true }), bodyParseErrors);
  app.useGlobalFilters(new AppErrorFilter());
  app.useGlobalPipes(createValidationPipe());
}
