import { Prisma } from '@prisma/client';

type Row = Record<string, any>;

/** In-memory staff_push_subscription for tests: only the `where` shapes the service uses (equality, not, in). */
export function fakePushSubscriptionTable(
  rows: () => Row[],
  set: (r: Row[]) => void,
) {
  let clock = 0;
  const matches = (row: Row, where: Row = {}) =>
    Object.entries(where).every(([k, v]) => {
      if (v && typeof v === 'object' && 'not' in v) return row[k] !== v.not;
      if (v && typeof v === 'object' && 'in' in v) return v.in.includes(row[k]);
      return row[k] === v;
    });
  return {
    updateMany: jest.fn(async ({ where, data }: Row) => {
      const found = rows().filter((r) => matches(r, where));
      for (const r of found) Object.assign(r, data);
      return { count: found.length };
    }),
    create: jest.fn(async ({ data }: Row) => {
      if (rows().some((r) => r.endpoint === data.endpoint))
        throw new Prisma.PrismaClientKnownRequestError('unique', {
          code: 'P2002',
          clientVersion: 'test',
        });
      rows().push({
        id: `sub-${rows().length}-${clock}`,
        ...data,
        created_at: ++clock,
      });
    }),
    findMany: jest.fn(async ({ where }: Row) =>
      rows()
        .filter((r) => matches(r, where))
        .sort((a, b) => a.created_at - b.created_at),
    ),
    count: jest.fn(
      async ({ where }: Row) => rows().filter((r) => matches(r, where)).length,
    ),
    deleteMany: jest.fn(async ({ where }: Row) => {
      const before = rows().length;
      set(rows().filter((r) => !matches(r, where)));
      return { count: before - rows().length };
    }),
  };
}
