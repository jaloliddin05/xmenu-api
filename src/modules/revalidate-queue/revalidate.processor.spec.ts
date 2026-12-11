import axios from 'axios';
import { Worker } from 'bullmq';
import {
  REVALIDATE_CONCURRENCY,
  REVALIDATE_TIMEOUT_MS,
  RevalidateProcessor,
} from './revalidate.processor';
import { REVALIDATE_FAILED_KEEP_SECONDS } from './revalidate.service';

jest.mock('bullmq', () => ({
  Worker: jest
    .fn()
    .mockImplementation(() => ({ on: jest.fn(), close: jest.fn() })),
  Queue: jest.fn(),
}));
jest.mock('axios');

/** Audit B-19: a hanging front-end must not hold the only worker slot; failed jobs do not pile up for ever. */
describe('revalidation worker limits', () => {
  it('runs 5 jobs side by side and every request has a 10 s timeout', async () => {
    const prisma = {
      organization: { findUnique: jest.fn(async () => ({ slug: 's' })) },
    };
    const env = { ...process.env };
    process.env.NEXT_PUBLIC_URL = 'http://qr:3000';
    process.env.REVALIDATE_SECRET = 'secret';
    try {
      new RevalidateProcessor(prisma as never);
      const [, handler, options] = (Worker as unknown as jest.Mock).mock
        .calls[0];
      expect(options.concurrency).toBe(5);
      expect(REVALIDATE_CONCURRENCY).toBe(5);
      (axios.post as jest.Mock).mockResolvedValue({ status: 200 });
      await handler({
        id: 'j1',
        data: {
          target: 'qr',
          change: { tenantId: 't1', route: 'menu', slug: 's' },
        },
      });
      expect((axios.post as jest.Mock).mock.calls[0][2]).toEqual({
        timeout: REVALIDATE_TIMEOUT_MS,
      });
      expect(REVALIDATE_TIMEOUT_MS).toBe(10_000);
    } finally {
      process.env = env;
    }
  });

  it('failed jobs are kept for 7 days', () => {
    expect(REVALIDATE_FAILED_KEEP_SECONDS).toBe(7 * 24 * 3600);
  });
});
