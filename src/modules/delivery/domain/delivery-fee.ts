/**
 * Delivery price (docs/DELIVERY.md, section 5). Pure functions on whole numbers only: metres and UZS. A float
 * anywhere would let 12 000.0000001 round up to 13 000.
 *
 *   dM     = floor(rawM * coeff_permille / 1000)
 *   extra  = floor(max(0, dM - included_km * 1000) * per_km_price / 1000)
 *   base   = fixed: fixed_price | zone: zone.price | distance: base_price + extra | zone_distance: zone.price + extra
 *   feeBeforeFree = ceil(base / rounding_step) * rounding_step
 *   fee    = itemsSum >= zone.free_from_sum ? 0 : feeBeforeFree
 *   shortfall = max(0, zone.min_order_sum - itemsSum)
 */
import type { LatLng } from './geometry';

export const DELIVERY_PRICING_MODES = [
  'fixed',
  'zone',
  'distance',
  'zone_distance',
] as const;
export type DeliveryPricingMode = (typeof DELIVERY_PRICING_MODES)[number];

/** Modes that take the price from the zone: an active zone needs a price there. */
export const ZONE_PRICED_MODES: readonly DeliveryPricingMode[] = [
  'zone',
  'zone_distance',
];

export const ROUNDING_STEPS = [100, 500, 1000] as const;

export interface DeliveryPricing {
  pricingMode: DeliveryPricingMode;
  fixedPrice: number;
  basePrice: number;
  includedKm: number;
  perKmPrice: number;
  roundingStep: number;
  distanceCoeffPermille: number;
}

/** What the price needs from the zone; null fields mean "not set" (no minimum, never free). */
export interface ZonePricing {
  price: number | null;
  minOrderSum: number | null;
  freeFromSum: number | null;
}

export interface DeliveryFee {
  /** Straight line, metres */
  rawM: number;
  /** After the coefficient, metres */
  dM: number;
  /** Metres over the included km (modes distance and zone_distance; 0 otherwise) */
  extraM: number;
  /** Surcharge for extraM */
  extra: number;
  /** Price before rounding */
  base: number;
  feeBeforeFree: number;
  fee: number;
  isFree: boolean;
  /** How much more to order for free delivery; null when the zone is never free */
  freeRemaining: number | null;
  /** How much is missing to the zone minimum; 0 when there is none */
  shortfall: number;
  orderable: boolean;
}

const EARTH_RADIUS_M = 6371008.8;
const rad = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle (straight line) distance, whole metres. */
export function haversineM(a: LatLng, b: LatLng): number {
  const dLat = rad(b[0] - a[0]);
  const dLng = rad(b[1] - a[1]);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h))));
}

/** The zone price in a mode that prices by zone: choosing a zone skips the ones without it, so null is a bug. */
function zonePriceOf(zone: ZonePricing): number {
  if (zone.price === null)
    throw new Error('A zone without a price reached the delivery fee');
  return zone.price;
}

/** Price of one delivery: venue settings, the zone the address fell into, the distance and the items sum. */
export function deliveryFee(input: {
  settings: DeliveryPricing;
  zone: ZonePricing;
  rawM: number;
  itemsSum: number;
}): DeliveryFee {
  const { settings: s, zone, itemsSum } = input;
  const rawM = Math.max(0, Math.trunc(input.rawM));
  const dM = Math.floor((rawM * s.distanceCoeffPermille) / 1000);
  const byDistance =
    s.pricingMode === 'distance' || s.pricingMode === 'zone_distance';
  const extraM = byDistance ? Math.max(0, dM - s.includedKm * 1000) : 0;
  const extra = Math.floor((extraM * s.perKmPrice) / 1000);
  const zonePrice =
    s.pricingMode === 'zone' || s.pricingMode === 'zone_distance'
      ? zonePriceOf(zone)
      : 0;
  const base =
    s.pricingMode === 'fixed'
      ? s.fixedPrice
      : s.pricingMode === 'zone'
        ? zonePrice
        : s.pricingMode === 'distance'
          ? s.basePrice + extra
          : zonePrice + extra;
  const feeBeforeFree = Math.ceil(base / s.roundingStep) * s.roundingStep;
  const isFree = zone.freeFromSum !== null && itemsSum >= zone.freeFromSum;
  const shortfall = Math.max(0, (zone.minOrderSum ?? 0) - itemsSum);
  return {
    rawM,
    dM,
    extraM,
    extra,
    base,
    feeBeforeFree,
    fee: isFree ? 0 : feeBeforeFree,
    isFree,
    freeRemaining:
      zone.freeFromSum === null
        ? null
        : Math.max(0, zone.freeFromSum - itemsSum),
    shortfall,
    orderable: shortfall === 0,
  };
}
