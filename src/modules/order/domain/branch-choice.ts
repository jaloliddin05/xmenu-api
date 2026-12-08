import type { OpenState } from 'src/modules/branch/domain/branch-hours';
import { AppException } from 'src/infra/errors/app-exception';
import {
  DeliveryRate,
  DeliveryRules,
  distanceKm,
  LatLng,
  rateFor,
} from 'src/modules/branch/domain/delivery-pricing';
import {
  DeliveryArea,
  inArea,
} from 'src/modules/delivery/domain/delivery-area';

export interface BranchCandidate<B> {
  branch: B & {
    id: string;
    accepts_pickup: boolean;
  };
  /** Working hours were entered; a branch without them is closed (branch_hours_not_set). */
  scheduled: boolean;
  state: OpenState;
  /**
   * Next opening as ISO 8601 with the date and the branch UTC offset (opensAtIso, as in GET /branches);
   * null while open or when nothing opens in the next seven days.
   */
  opensAt: string | null;
}

/** Throws branch_hours_not_set or branch_closed (earliest opening, compared as instants) for closed branches. */
export function throwClosed<B>(
  closed: Pick<BranchCandidate<B>, 'scheduled' | 'opensAt'>[],
  what: string,
): never {
  const scheduled = closed.filter((b) => b.scheduled);
  if (scheduled.length === 0)
    throw new AppException('branch_hours_not_set', {
      message: `No ${what} branch has working hours`,
    });
  // Compared as instants: branches may open on different days and in different time zones
  const next =
    scheduled
      .map((b) => b.opensAt)
      .filter((at): at is string => at !== null)
      .sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;
  throw new AppException('branch_closed', {
    message: 'All branches are closed',
    details: { opensAt: next },
  });
}

const isOpen = <B>(b: BranchCandidate<B>) => b.scheduled && b.state.isOpen;

/**
 * Pickup branch: the one the customer chose; it must take pickup and be open. A branch without working
 * hours never takes orders (branch_hours_not_set); a closed one answers branch_closed with its next opening
 * (details.opensAt: ISO 8601 with date and offset).
 */
export function choosePickupBranch<B>(
  all: BranchCandidate<B>[],
  requestedId: string | undefined,
): BranchCandidate<B>['branch'] {
  if (!requestedId)
    throw new AppException('validation_error', {
      message: 'branchId is required for pickup',
    });
  const chosen = all.find((b) => b.branch.id === requestedId);
  if (!chosen)
    throw new AppException('validation_error', {
      message: 'Branch not found',
    });
  if (!chosen.branch.accepts_pickup)
    throw new AppException('fulfillment_unavailable', {
      message: 'This branch does not offer pickup',
    });
  if (!chosen.scheduled)
    throw new AppException('branch_hours_not_set', {
      message: 'Branch has no working hours',
    });
  if (!isOpen(chosen)) {
    throw new AppException('branch_closed', {
      message: 'Branch is closed',
      details: { opensAt: chosen.opensAt },
    });
  }
  return chosen.branch;
}

/**
 * Deprecated (wave 19, dropped in 23E with GET /branch/:id/delivery-pricing/check): what one branch charged for
 * an address by its wave 19 rules: outside a set venue area nothing (inArea false); the branch rules (zone,
 * distance); otherwise, with an area, the venue default rule from this branch. inArea is null when the venue has
 * no area. The delivery choice is delivery/domain/delivery-choice.ts.
 */
export function branchRateFor(
  rules: DeliveryRules,
  branchPoint: LatLng,
  address: LatLng,
  area: DeliveryArea | null,
): { inArea: boolean | null; rate: DeliveryRate | null } {
  if (area && !inArea(area, address)) return { inArea: false, rate: null };
  const own = rateFor(rules, branchPoint, address);
  const rate: DeliveryRate | null =
    own ??
    (area
      ? { rule: 'default', distanceKm: distanceKm(branchPoint, address) }
      : null);
  return { inArea: area ? true : null, rate };
}
