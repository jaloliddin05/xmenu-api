import type { Ring } from './geometry';
import {
  MAX_ZONE_POINTS,
  parseRing,
  polygonProblems,
  zoneWarnings,
} from './delivery-zone-rules';

const square = (lat: number, lng: number, side: number): Ring => [
  [lat, lng],
  [lat, lng + side],
  [lat + side, lng + side],
  [lat + side, lng],
];
const AREA: Ring[][] = [[square(41.1, 69.0, 0.5)]];
const codes = (polygon: unknown) => polygonProblems(polygon).map((p) => p.code);

describe('polygonProblems (docs/DELIVERY.md, section 4)', () => {
  it('a plain polygon and the whole area (null) pass', () => {
    expect(codes(square(41.2, 69.2, 0.1))).toEqual([]);
    expect(codes(null)).toEqual([]);
  });

  it('fewer than 3 points', () => {
    expect(
      codes([
        [41.2, 69.2],
        [41.3, 69.3],
      ]),
    ).toEqual(['too_few_points']);
  });

  it('more than 500 points', () => {
    const many = Array.from({ length: MAX_ZONE_POINTS + 1 }, (_, i) => [
      41.2 + Math.cos((2 * Math.PI * i) / 501) / 100,
      69.2 + Math.sin((2 * Math.PI * i) / 501) / 100,
    ]);
    expect(codes(many)).toEqual(['too_many_points']);
    expect(codes(many.slice(0, MAX_ZONE_POINTS))).toEqual([]);
  });

  it('not a list of pairs', () => {
    expect(codes('x')).toEqual(['invalid_point']);
    expect(codes([[41.2], [41.3, 69.3], [41.4, 69.2]])).toEqual([
      'invalid_point',
    ]);
  });

  it('outside Uzbekistan (lat and lng swapped)', () => {
    expect(
      codes([
        [69.2, 41.2],
        [69.3, 41.2],
        [69.3, 41.3],
      ]),
    ).toEqual(['outside_uzbekistan']);
  });

  it('a crossing outline (bow tie)', () => {
    expect(
      codes([
        [41.2, 69.2],
        [41.3, 69.3],
        [41.3, 69.2],
        [41.2, 69.3],
      ]),
    ).toEqual(['self_intersection']);
  });
});

describe('parseRing', () => {
  it('reads a stored ring, null for anything else', () => {
    expect(parseRing(square(41.2, 69.2, 0.1))).toHaveLength(4);
    expect(parseRing(null)).toBeNull();
    expect(parseRing([[41, 69]])).toBeNull();
  });
});

describe('zoneWarnings', () => {
  const z = (id: string, polygon: Ring | null, isActive = true) => ({
    id,
    polygon,
    isActive,
  });

  it('no warnings for separate zones inside the area', () => {
    expect(
      zoneWarnings(
        [z('a', square(41.2, 69.1, 0.05)), z('b', square(41.3, 69.3, 0.05))],
        AREA,
      ),
    ).toEqual([]);
  });

  it('crossing zones and a zone inside another overlap', () => {
    expect(
      zoneWarnings(
        [
          z('a', square(41.2, 69.1, 0.1)),
          z('b', square(41.25, 69.15, 0.1)),
          z('c', square(41.22, 69.12, 0.01)),
        ],
        AREA,
      ),
    ).toEqual([
      { code: 'zones_overlap', zoneIds: ['a', 'b'] },
      { code: 'zones_overlap', zoneIds: ['a', 'c'] },
    ]);
  });

  it('the whole area zone and inactive zones raise no overlap', () => {
    expect(
      zoneWarnings(
        [
          z('whole', null),
          z('a', square(41.2, 69.1, 0.1)),
          z('off', square(41.25, 69.15, 0.1), false),
        ],
        AREA,
      ),
    ).toEqual([]);
  });

  it('a zone reaching beyond the venue area', () => {
    expect(zoneWarnings([z('a', square(41.5, 69.4, 0.2))], AREA)).toEqual([
      { code: 'zone_outside_area', zoneId: 'a' },
    ]);
  });

  it('a concave boundary cutting across a zone whose vertices are all inside', () => {
    // A U: two arms (lng 69.0-69.1 and 69.2-69.3) joined by a base (lat 41.0-41.1); the notch between is outside
    const U: Ring[][] = [
      [
        [
          [41.0, 69.0],
          [41.0, 69.3],
          [41.3, 69.3],
          [41.3, 69.2],
          [41.1, 69.2],
          [41.1, 69.1],
          [41.3, 69.1],
          [41.3, 69.0],
        ],
      ],
    ];
    const across: Ring = [
      [41.2, 69.05],
      [41.2, 69.25],
      [41.25, 69.25],
      [41.25, 69.05],
    ];
    expect(zoneWarnings([z('across', across)], U)).toEqual([
      { code: 'zone_outside_area', zoneId: 'across' },
    ]);
    // Inside the base: no warning, and a zone along the whole boundary only touches it
    expect(zoneWarnings([z('base', square(41.01, 69.01, 0.08))], U)).toEqual(
      [],
    );
    expect(zoneWarnings([z('same', AREA[0][0])], AREA)).toEqual([]);
  });

  it('no venue area: nothing is served', () => {
    expect(zoneWarnings([z('whole', null)], null)).toEqual([
      { code: 'no_delivery_area' },
    ]);
    expect(zoneWarnings([], null)).toEqual([]);
  });
});
