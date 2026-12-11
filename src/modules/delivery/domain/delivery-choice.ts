/**
 * Branch and zone of a delivery address (docs/DELIVERY.md, section 4). One function for the cart quote and the
 * order; the price is delivery-fee.ts.
 *
 * 0. No venue delivery area: delivery_not_configured; the address outside it: out_of_delivery_zone.
 * 1. Branches with delivery enabled and at least one active zone; none: delivery_not_configured.
 * 2. The zone of each branch that contains the address (the boundary is inside; a zone without a polygon is
 *    the whole area); overlapping zones of one branch: the lowest position.
 * 3. No branch has such a zone: out_of_delivery_zone.
 * 4. Of those, the ones taking orders now; none: branch_closed / branch_hours_not_set with the next opening.
 * 5. The nearest of them in a straight line; a tie goes to the smaller id.
 */
import { AppException } from 'src/infra/errors/app-exception';
import type { OpenState } from 'src/modules/branch/domain/branch-hours';
import { throwClosed } from 'src/modules/order/domain/branch-choice';
import { haversineM } from './delivery-fee';
import { inDeliveryArea, LatLng, pointInRings, Ring } from './geometry';

export interface ZoneCandidate {
  id: string;
  name: string;
  /** One ring; null = the whole venue delivery area */
  polygon: Ring | null;
  position: number;
  price: number | null;
  minOrderSum: number | null;
  freeFromSum: number | null;
  isActive: boolean;
}

export interface DeliveryBranchCandidate<B> {
  branch: B & {
    id: string;
    delivery_enabled: boolean;
    latitude: number;
    longitude: number;
  };
  zones: ZoneCandidate[];
  /** Working hours were entered; a branch without them is closed (branch_hours_not_set). */
  scheduled: boolean;
  state: OpenState;
  /** Next opening, ISO 8601 with the date and offset (opensAtIso); null while open. */
  opensAt: string | null;
}

export interface DeliveryChoice<B> {
  candidate: DeliveryBranchCandidate<B>;
  zone: ZoneCandidate;
  /** Straight line from the branch to the address, whole metres */
  rawM: number;
}

/**
 * A zone that takes orders: active and, while the mode prices by zone, with a price (a zone without one serves
 * nothing, it is skipped like an inactive one: never a free delivery).
 */
const serves = (z: ZoneCandidate, zonePriced: boolean) =>
  z.isActive && !(zonePriced && z.price === null);

/**
 * The zone of one branch that contains the point, or null: serving zones only, the lowest position wins.
 * @param zonePriced the venue mode prices by zone (zone, zone_distance)
 */
export function zoneFor(
  zones: ZoneCandidate[],
  [lat, lng]: LatLng,
  zonePriced = false,
): ZoneCandidate | null {
  const containing = zones
    .filter((z) => serves(z, zonePriced))
    .filter((z) => z.polygon === null || pointInRings(lat, lng, [z.polygon]))
    .sort((a, b) => a.position - b.position || compareIds(a.id, b.id));
  return containing[0] ?? null;
}

const compareIds = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * @param area rings of every part of the venue delivery area; null when the venue has none
 * @param zonePriced the venue mode prices by zone (zone, zone_distance): a zone without a price does not serve
 */
export function chooseDelivery<B>(
  all: DeliveryBranchCandidate<B>[],
  address: LatLng | null,
  area: Ring[][] | null,
  zonePriced = false,
): DeliveryChoice<B> {
  if (!area || area.length === 0)
    throw new AppException('delivery_not_configured', {
      message: 'The venue has no delivery area',
    });
  if (!address || !inDeliveryArea(area, address))
    throw new AppException('out_of_delivery_zone', {
      message: 'The address is outside the venue delivery area',
    });

  const delivering = all.filter(
    (c) => c.branch.delivery_enabled && c.zones.some((z) => z.isActive),
  );
  if (delivering.length === 0)
    throw new AppException('delivery_not_configured', {
      message: 'No branch delivers',
    });

  const covering = delivering.flatMap((candidate) => {
    const zone = zoneFor(candidate.zones, address, zonePriced);
    return zone ? [{ candidate, zone }] : [];
  });
  if (covering.length === 0)
    throw new AppException('out_of_delivery_zone', {
      message: 'No branch zone covers the address',
    });

  const open = covering.filter(
    ({ candidate: c }) => c.scheduled && c.state.isOpen,
  );
  if (open.length === 0)
    throwClosed(
      covering.map(({ candidate }) => candidate),
      'delivering',
    );

  return open
    .map(({ candidate, zone }) => ({
      candidate,
      zone,
      rawM: haversineM(
        [candidate.branch.latitude, candidate.branch.longitude],
        address,
      ),
    }))
    .sort(
      (a, b) =>
        a.rawM - b.rawM ||
        compareIds(a.candidate.branch.id, b.candidate.branch.id),
    )[0];
}
