import { AppException } from 'src/infra/errors/app-exception';
import {
  chooseDelivery,
  DeliveryBranchCandidate,
  ZoneCandidate,
  zoneFor,
} from './delivery-choice';
import type { LatLng, Ring } from './geometry';

// Squares by their south-west corner and side, in degrees: [lat, lng]
const square = (lat: number, lng: number, side: number): Ring => [
  [lat, lng],
  [lat, lng + side],
  [lat + side, lng + side],
  [lat + side, lng],
];
// The venue delivery area: a large square around Tashkent
const AREA: Ring[][] = [[square(41.1, 69.0, 0.5)]];

const zone = (
  id: string,
  polygon: Ring | null,
  over: Partial<ZoneCandidate> = {},
): ZoneCandidate => ({
  id,
  name: id,
  polygon,
  position: 0,
  price: 10000,
  minOrderSum: null,
  freeFromSum: null,
  isActive: true,
  ...over,
});

type B = { title: string };
const branch = (
  id: string,
  at: LatLng,
  zones: ZoneCandidate[],
  over: {
    enabled?: boolean;
    scheduled?: boolean;
    isOpen?: boolean;
    opensAt?: string | null;
  } = {},
): DeliveryBranchCandidate<B> => ({
  branch: {
    id,
    title: id,
    delivery_enabled: over.enabled ?? true,
    latitude: at[0],
    longitude: at[1],
  },
  zones,
  scheduled: over.scheduled ?? true,
  state: {
    isOpen: over.isOpen ?? true,
    opensAt: over.opensAt?.slice(11, 16) ?? null,
    opensDate: over.opensAt?.slice(0, 10) ?? null,
  },
  opensAt: over.opensAt ?? null,
});

const errorOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e as AppException;
  }
  throw new Error('expected an error');
};

const ADDRESS: LatLng = [41.3, 69.25];
const NEAR = square(41.25, 69.2, 0.1); // contains ADDRESS
const FAR = square(41.4, 69.4, 0.1); // does not

describe('chooseDelivery (docs/DELIVERY.md, section 4)', () => {
  describe('step 0: the venue delivery area', () => {
    it('no area: delivery_not_configured', () => {
      const all = [branch('a', [41.3, 69.24], [zone('z', NEAR)])];
      expect(errorOf(() => chooseDelivery(all, ADDRESS, null)).code).toBe(
        'delivery_not_configured',
      );
    });

    it('address outside the area: out_of_delivery_zone, even inside a zone', () => {
      const outside: LatLng = [41.8, 69.25];
      const all = [
        branch('a', [41.3, 69.24], [zone('z', square(41.7, 69.2, 0.2))]),
      ];
      expect(errorOf(() => chooseDelivery(all, outside, AREA)).code).toBe(
        'out_of_delivery_zone',
      );
    });

    it('no address point: out_of_delivery_zone', () => {
      const all = [branch('a', [41.3, 69.24], [zone('z', NEAR)])];
      expect(errorOf(() => chooseDelivery(all, null, AREA)).code).toBe(
        'out_of_delivery_zone',
      );
    });
  });

  describe('steps 1-3: branches and zones', () => {
    it('no branch with delivery enabled: delivery_not_configured', () => {
      const all = [
        branch('a', [41.3, 69.24], [zone('z', NEAR)], { enabled: false }),
      ];
      expect(errorOf(() => chooseDelivery(all, ADDRESS, AREA)).code).toBe(
        'delivery_not_configured',
      );
    });

    it('a branch with only inactive zones does not deliver', () => {
      const all = [
        branch('a', [41.3, 69.24], [zone('z', NEAR, { isActive: false })]),
      ];
      expect(errorOf(() => chooseDelivery(all, ADDRESS, AREA)).code).toBe(
        'delivery_not_configured',
      );
    });

    it('no zone contains the address: out_of_delivery_zone', () => {
      const all = [branch('a', [41.3, 69.24], [zone('z', FAR)])];
      expect(errorOf(() => chooseDelivery(all, ADDRESS, AREA)).code).toBe(
        'out_of_delivery_zone',
      );
    });

    it('a point on the zone boundary is inside', () => {
      const onEdge: LatLng = [41.25, 69.25];
      const all = [branch('a', [41.3, 69.24], [zone('z', NEAR)])];
      expect(chooseDelivery(all, onEdge, AREA).zone.id).toBe('z');
    });

    it('overlapping zones of one branch: the lowest position wins', () => {
      const inner = square(41.28, 69.23, 0.04);
      const all = [
        branch(
          'a',
          [41.3, 69.24],
          [
            zone('outer', NEAR, { position: 1 }),
            zone('inner', inner, { position: 0 }),
          ],
        ),
      ];
      expect(chooseDelivery(all, ADDRESS, AREA).zone.id).toBe('inner');
    });

    it('an inactive zone is skipped, the next one by position takes the address', () => {
      const inner = square(41.28, 69.23, 0.04);
      const all = [
        branch(
          'a',
          [41.3, 69.24],
          [
            zone('inner', inner, { position: 0, isActive: false }),
            zone('outer', NEAR, { position: 1 }),
          ],
        ),
      ];
      expect(chooseDelivery(all, ADDRESS, AREA).zone.id).toBe('outer');
    });
  });

  describe('"the whole delivery area" (polygon null)', () => {
    it('covers every address inside the venue area', () => {
      const all = [branch('a', [41.3, 69.24], [zone('whole', null)])];
      const r = chooseDelivery(all, [41.5, 69.4], AREA);
      expect(r.zone.id).toBe('whole');
    });

    it('below a drawn zone in the list: the drawn zone wins where it covers', () => {
      const all = [
        branch(
          'a',
          [41.3, 69.24],
          [
            zone('drawn', NEAR, { position: 0, price: 8000 }),
            zone('whole', null, { position: 1, price: 15000 }),
          ],
        ),
      ];
      expect(chooseDelivery(all, ADDRESS, AREA).zone.id).toBe('drawn');
      expect(chooseDelivery(all, [41.5, 69.45], AREA).zone.id).toBe('whole');
    });

    it('above a drawn zone in the list: it takes the drawn zone too', () => {
      const all = [
        branch(
          'a',
          [41.3, 69.24],
          [
            zone('whole', null, { position: 0 }),
            zone('drawn', NEAR, { position: 1 }),
          ],
        ),
      ];
      expect(chooseDelivery(all, ADDRESS, AREA).zone.id).toBe('whole');
    });

    it('a zone without a price does not serve in a mode priced by zone: the next one, else out_of_delivery_zone', () => {
      const unpriced = zone('unpriced', NEAR, { position: 0, price: null });
      const next = zone('next', NEAR, { position: 1 });
      const both = [branch('a', [41.3, 69.24], [unpriced, next])];
      expect(chooseDelivery(both, ADDRESS, AREA, true).zone.id).toBe('next');
      const alone = [branch('a', [41.3, 69.24], [unpriced])];
      expect(
        errorOf(() => chooseDelivery(alone, ADDRESS, AREA, true)).code,
      ).toBe('out_of_delivery_zone');
      // Modes that do not price by zone do not need its price
      expect(chooseDelivery(alone, ADDRESS, AREA, false).zone.id).toBe(
        'unpriced',
      );
    });

    it('does not reach beyond the venue area', () => {
      const all = [branch('a', [41.3, 69.24], [zone('whole', null)])];
      expect(errorOf(() => chooseDelivery(all, [42.5, 69.25], AREA)).code).toBe(
        'out_of_delivery_zone',
      );
    });
  });

  describe('steps 4-5: open branches, the nearest one', () => {
    it('two branches cover the address: the nearest wins', () => {
      const all = [
        branch('far', [41.5, 69.5], [zone('zf', null)]),
        branch('near', [41.31, 69.25], [zone('zn', NEAR)]),
      ];
      const r = chooseDelivery(all, ADDRESS, AREA);
      expect(r.candidate.branch.id).toBe('near');
      expect(r.zone.id).toBe('zn');
      expect(r.rawM).toBe(1112);
    });

    it('only one branch covers the address: it wins even when farther', () => {
      const all = [
        branch('near', [41.3, 69.26], [zone('zn', FAR)]),
        branch('far', [41.5, 69.5], [zone('zf', NEAR)]),
      ];
      expect(chooseDelivery(all, ADDRESS, AREA).candidate.branch.id).toBe(
        'far',
      );
    });

    it('the nearest is closed: the open one wins', () => {
      const all = [
        branch('near', [41.31, 69.25], [zone('zn', NEAR)], { isOpen: false }),
        branch('far', [41.5, 69.5], [zone('zf', null)]),
      ];
      expect(chooseDelivery(all, ADDRESS, AREA).candidate.branch.id).toBe(
        'far',
      );
    });

    it('every covering branch closed: branch_closed with the earliest opening', () => {
      const all = [
        branch('a', [41.31, 69.25], [zone('za', NEAR)], {
          isOpen: false,
          opensAt: '2026-12-09T10:00:00+05:00',
        }),
        branch('b', [41.5, 69.5], [zone('zb', null)], {
          isOpen: false,
          opensAt: '2026-12-09T09:00:00+05:00',
        }),
        // Open, but its zone does not cover the address
        branch('c', [41.3, 69.26], [zone('zc', FAR)]),
      ];
      const e = errorOf(() => chooseDelivery(all, ADDRESS, AREA));
      expect(e.code).toBe('branch_closed');
      expect(e.details).toEqual({ opensAt: '2026-12-09T09:00:00+05:00' });
    });

    it('covering branches without working hours: branch_hours_not_set', () => {
      const all = [
        branch('a', [41.31, 69.25], [zone('za', NEAR)], {
          scheduled: false,
          isOpen: false,
        }),
      ];
      expect(errorOf(() => chooseDelivery(all, ADDRESS, AREA)).code).toBe(
        'branch_hours_not_set',
      );
    });

    it('a tie in distance goes to the smaller id', () => {
      const all = [
        branch('b', [41.31, 69.25], [zone('zb', NEAR)]),
        branch('a', [41.31, 69.25], [zone('za', NEAR)]),
      ];
      expect(chooseDelivery(all, ADDRESS, AREA).candidate.branch.id).toBe('a');
    });
  });
});

describe('zoneFor', () => {
  it('equal positions: the smaller id', () => {
    expect(zoneFor([zone('b', NEAR), zone('a', null)], ADDRESS)?.id).toBe('a');
  });
  it('null when nothing contains the point', () => {
    expect(zoneFor([zone('z', FAR)], ADDRESS)).toBeNull();
  });
});
