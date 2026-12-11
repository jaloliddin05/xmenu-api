/**
 * Rules of the branch delivery zones (docs/DELIVERY.md, sections 2, 4 and 9): what a zone polygon must be when
 * it is saved, and the warnings the owner sees (overlapping zones, a zone beyond the venue delivery area).
 * Warnings never block a save.
 */
import type { FieldError } from 'src/infra/errors/app-exception';
import { customRing, inCountry, STORED_DIGITS } from './delivery-area';
import {
  inDeliveryArea,
  LatLng,
  pointInRing,
  Ring,
  ringsCross,
  ringsIntersect,
  roundRing,
  selfIntersects,
} from './geometry';

export const MIN_ZONE_POINTS = 3;
export const MAX_ZONE_POINTS = 500;
export const MAX_ZONES_PER_BRANCH = 20;
export const WHOLE_AREA_ZONE_NAME = 'Вся зона доставки';

/** A stored polygon as a ring; null when the JSON is not a list of 3 or more [lat, lng] pairs. */
export function parseRing(value: unknown): Ring | null {
  const ring = customRing(value);
  return ring && ring.length >= MIN_ZONE_POINTS ? ring : null;
}

/**
 * Problems of a zone polygon the DTO cannot express (field `polygon`): 3-500 [lat, lng] pairs, inside
 * Uzbekistan, no crossing or touching edges after rounding to 6 decimals. Null (the whole delivery area) is fine.
 */
export function polygonProblems(polygon: unknown): FieldError[] {
  if (polygon === null) return [];
  const field = 'polygon';
  if (Array.isArray(polygon) && polygon.length > MAX_ZONE_POINTS)
    return [
      {
        field,
        code: 'too_many_points',
        message: `At most ${MAX_ZONE_POINTS} points`,
      },
    ];
  const ring = customRing(polygon);
  if (!ring)
    return [
      {
        field,
        code: 'invalid_point',
        message: 'polygon must be [[lat, lng], ...]',
      },
    ];
  if (ring.length < MIN_ZONE_POINTS)
    return [
      {
        field,
        code: 'too_few_points',
        message: `At least ${MIN_ZONE_POINTS} points`,
      },
    ];
  if (!ring.every(inCountry))
    return [
      {
        field,
        code: 'outside_uzbekistan',
        message:
          'Every point must be [lat, lng] inside Uzbekistan (are lat and lng swapped?)',
      },
    ];
  if (selfIntersects(ring))
    return [
      {
        field,
        code: 'self_intersection',
        message: 'The outline must not cross or touch itself',
      },
    ];
  return [];
}

/** The polygon as stored: rounded to 6 decimals (about 0.1 m); null stays null. */
export const storedPolygon = (polygon: LatLng[] | null): Ring | null =>
  polygon === null ? null : roundRing(polygon, STORED_DIGITS);

export interface ZoneShape {
  id: string;
  polygon: Ring | null;
  isActive: boolean;
}

export type ZoneWarning =
  | { code: 'zones_overlap'; zoneIds: [string, string] }
  | { code: 'zone_outside_area'; zoneId: string }
  | { code: 'no_delivery_area' };

/** Two drawn zones share some ground: an edge crosses or touches, or one lies inside the other. */
function overlap(a: Ring, b: Ring): boolean {
  return (
    ringsIntersect(a, b) ||
    pointInRing(a[0][0], a[0][1], b) ||
    pointInRing(b[0][0], b[0][1], a)
  );
}

/**
 * Warnings for the zones of one branch (active ones only). Drawn zones that overlap: the higher one in the list
 * wins there, the owner may not mean it. A drawn zone with a point outside the venue delivery area: the part
 * outside is not served. No venue area at all: nothing is served.
 */
/**
 * A drawn zone goes beyond the venue area: a vertex is outside, or an edge crosses the boundary (a concave
 * boundary can cut across a zone whose vertices are all inside).
 */
const leavesArea = (polygon: Ring, area: Ring[][]): boolean =>
  polygon.some((p) => !inDeliveryArea(area, p)) ||
  area.some((rings) => rings.some((ring) => ringsCross(polygon, ring)));

export function zoneWarnings(
  zones: ZoneShape[],
  area: Ring[][] | null,
): ZoneWarning[] {
  const active = zones.filter((z) => z.isActive);
  const warnings: ZoneWarning[] = [];
  if (active.length > 0 && (!area || area.length === 0))
    warnings.push({ code: 'no_delivery_area' });
  const drawn = active.filter(
    (z): z is ZoneShape & { polygon: Ring } => z.polygon !== null,
  );
  for (let i = 0; i < drawn.length; i++)
    for (let j = i + 1; j < drawn.length; j++)
      if (overlap(drawn[i].polygon, drawn[j].polygon))
        warnings.push({
          code: 'zones_overlap',
          zoneIds: [drawn[i].id, drawn[j].id],
        });
  if (area && area.length > 0)
    for (const z of drawn)
      if (leavesArea(z.polygon, area))
        warnings.push({ code: 'zone_outside_area', zoneId: z.id });
  return warnings;
}
