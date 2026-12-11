import { AppException } from 'src/infra/errors/app-exception';
import type {
  DeliveryRules,
  LatLng,
} from 'src/modules/branch/domain/delivery-pricing';
import type { DeliveryArea } from 'src/modules/delivery/domain/delivery-area';
import {
  BranchCandidate,
  branchRateFor,
  choosePickupBranch,
} from './branch-choice';

type B = { title: string };
const branch = (
  id: string,
  over: {
    pickup?: boolean;
    scheduled?: boolean;
    isOpen?: boolean;
    opensAt?: string | null;
  } = {},
): BranchCandidate<B> => ({
  branch: {
    id,
    title: id,
    accepts_pickup: over.pickup ?? true,
  },
  scheduled: over.scheduled ?? true,
  state: {
    isOpen: over.isOpen ?? true,
    opensAt: over.opensAt?.slice(11, 16) ?? null,
    opensDate: over.opensAt?.slice(0, 10) ?? null,
  },
  opensAt: over.opensAt ?? null,
});
const noHours = (id: string) => branch(id, { scheduled: false, isOpen: false });

const errorOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e as AppException;
  }
  throw new Error('expected an error');
};

describe('choosePickupBranch', () => {
  describe('pickup', () => {
    it('returns the open branch the customer chose', () => {
      expect(choosePickupBranch([branch('a'), branch('b')], 'b').id).toBe('b');
    });

    it('refuses a branch without working hours with branch_hours_not_set (422)', () => {
      const e = errorOf(() => choosePickupBranch([noHours('a')], 'a'));
      expect(e.code).toBe('branch_hours_not_set');
      expect(e.getStatus()).toBe(422);
    });

    it('refuses a closed branch with branch_closed and the next opening', () => {
      const e = errorOf(() =>
        choosePickupBranch(
          [
            branch('a', {
              isOpen: false,
              opensAt: '2026-11-11T09:00:00+05:00',
            }),
          ],
          'a',
        ),
      );
      expect(e.code).toBe('branch_closed');
      // The same form as GET /branches: the date tells today from tomorrow (W9-09)
      expect(e.getResponse()).toMatchObject({
        details: { opensAt: '2026-11-11T09:00:00+05:00' },
      });
    });

    it('checks pickup support before hours', () => {
      expect(
        errorOf(() =>
          choosePickupBranch(
            [branch('a', { pickup: false, scheduled: false })],
            'a',
          ),
        ).code,
      ).toBe('fulfillment_unavailable');
    });
  });
});

// Branches on a line going north from the address; 0.009 degrees of latitude is about 1 km
const ADDRESS: LatLng = [41.3, 69.25];
const km = (n: number): LatLng => [ADDRESS[0] + n * 0.009, ADDRESS[1]];
const radius = (maxKm: number): DeliveryRules => ({
  zones: [],
  distance: {
    basePrice: 10000,
    includedKm: 1,
    pricePerKm: 1000,
    maxKm,
    minOrder: 0,
    freeFrom: null,
  },
});
const square = (center: LatLng, halfKm: number): LatLng[] => {
  const d = halfKm * 0.009;
  const dl = halfKm * 0.012;
  return [
    [center[0] - d, center[1] - dl],
    [center[0] - d, center[1] + dl],
    [center[0] + d, center[1] + dl],
    [center[0] + d, center[1] - dl],
  ];
};
const AREA: DeliveryArea = {
  parts: [[square(ADDRESS, 5)]],
  defaultRule: {
    basePrice: 9000,
    includedKm: 2,
    pricePerKm: 500,
    minOrder: 0,
    freeFrom: null,
  },
};
const NO_RULES: DeliveryRules = { zones: [], distance: null };
const zoneAround = (center: LatLng, halfKm: number): DeliveryRules => ({
  zones: [
    {
      polygon: square(center, halfKm),
      price: 5000,
      minOrder: 0,
      freeFrom: null,
    },
  ],
  distance: null,
});
describe('branchRateFor (the owner checks one branch)', () => {
  const from = km(1);

  it('outside the area: nothing, even where the branch rule reaches', () => {
    expect(branchRateFor(radius(20), from, km(8), AREA)).toEqual({
      inArea: false,
      rate: null,
    });
  });

  it('inside the area the branch rule applies: zone or distance', () => {
    expect(
      branchRateFor(zoneAround(ADDRESS, 1), from, ADDRESS, AREA),
    ).toMatchObject({ inArea: true, rate: { rule: 'zone', zoneIndex: 0 } });
    expect(branchRateFor(radius(5), from, ADDRESS, AREA)).toMatchObject({
      inArea: true,
      rate: { rule: 'distance' },
    });
  });

  it('inside the area, no branch rule: the default rule from this branch', () => {
    const { inArea, rate } = branchRateFor(NO_RULES, from, ADDRESS, AREA);
    expect(inArea).toBe(true);
    expect(rate?.rule).toBe('default');
    expect(rate?.distanceKm).toBeCloseTo(1, 1);
  });

  it('no area: the branch rules alone, inArea null', () => {
    expect(branchRateFor(radius(5), from, ADDRESS, null)).toMatchObject({
      inArea: null,
      rate: { rule: 'distance' },
    });
    expect(branchRateFor(NO_RULES, from, ADDRESS, null)).toEqual({
      inArea: null,
      rate: null,
    });
  });
});
