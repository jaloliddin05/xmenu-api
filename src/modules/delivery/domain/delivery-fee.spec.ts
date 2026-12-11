import {
  DeliveryPricing,
  DeliveryPricingMode,
  deliveryFee,
  haversineM,
  ZonePricing,
} from './delivery-fee';

// docs/DELIVERY.md, section 5: coefficient 1.3, step 1000, base_price 8000, included_km 3, per_km_price 2000,
// zone: price 10 000, free from 150 000, minimum 50 000
const settings = (
  pricingMode: DeliveryPricingMode,
  over: Partial<DeliveryPricing> = {},
): DeliveryPricing => ({
  pricingMode,
  fixedPrice: 10000,
  basePrice: 8000,
  includedKm: 3,
  perKmPrice: 2000,
  roundingStep: 1000,
  distanceCoeffPermille: 1300,
  ...over,
});
const ZONE: ZonePricing = {
  price: 10000,
  minOrderSum: 50000,
  freeFromSum: 150000,
};
const fee = (
  mode: DeliveryPricingMode,
  rawM: number,
  itemsSum: number,
  over: Partial<DeliveryPricing> = {},
  zone: ZonePricing = ZONE,
) => deliveryFee({ settings: settings(mode, over), zone, rawM, itemsSum });

describe('deliveryFee: the table of docs/DELIVERY.md, section 5', () => {
  // mode, straight line m, dM (null: not shown in the table), items sum, price
  it.each<[DeliveryPricingMode, number, number | null, number, number]>([
    ['fixed', 9000, null, 100000, 10000],
    ['zone', 9000, null, 100000, 10000],
    ['distance', 2000, 2600, 100000, 8000],
    ['distance', 4000, 5200, 100000, 13000],
    ['distance', 4000, 5200, 150000, 0],
    ['zone_distance', 3000, 3900, 100000, 12000],
    ['zone_distance', 2300, 2990, 100000, 10000],
    ['zone', 1000, null, 40000, 10000],
  ])(
    '%s, %i m (dM %p), items %i: price %i',
    (mode, rawM, dM, itemsSum, price) => {
      const r = fee(mode, rawM, itemsSum);
      expect(r.fee).toBe(price);
      if (dM !== null) expect(r.dM).toBe(dM);
    },
  );

  it('distance 4.0 km: 8000 + 2.2 km x 2000 = 12 400 -> 13 000', () => {
    expect(fee('distance', 4000, 100000)).toMatchObject({
      extraM: 2200,
      extra: 4400,
      base: 12400,
      feeBeforeFree: 13000,
    });
  });

  it('distance 4.0 km, items 150 000: free, feeBeforeFree 13 000', () => {
    expect(fee('distance', 4000, 150000)).toMatchObject({
      fee: 0,
      feeBeforeFree: 13000,
      isFree: true,
      freeRemaining: 0,
    });
  });

  it('zone_distance 3.0 km: 10 000 + 0.9 km x 2000 = 11 800 -> 12 000', () => {
    expect(fee('zone_distance', 3000, 100000)).toMatchObject({
      extra: 1800,
      base: 11800,
      fee: 12000,
    });
  });

  it('zone 1.0 km, items 40 000: shortfall 10 000, cannot order', () => {
    expect(fee('zone', 1000, 40000)).toMatchObject({
      fee: 10000,
      shortfall: 10000,
      orderable: false,
      freeRemaining: 110000,
    });
  });
});

describe('deliveryFee: edge cases (docs/DELIVERY.md, section 10 p. 1)', () => {
  it('distance exactly included_km: no surcharge', () => {
    const r = fee('distance', 3000, 100000, { distanceCoeffPermille: 1000 });
    expect(r.dM).toBe(3000);
    expect(r.extra).toBe(0);
    expect(r.fee).toBe(8000);
  });

  it('one metre over included_km: surcharge 2, rounded up to the next step', () => {
    const r = fee('distance', 3001, 100000, { distanceCoeffPermille: 1000 });
    expect(r.extra).toBe(2);
    expect(r.fee).toBe(9000);
  });

  it('a price exactly a multiple of the step is not raised', () => {
    const r = fee('distance', 5000, 100000, { distanceCoeffPermille: 1000 });
    expect(r.base).toBe(12000);
    expect(r.fee).toBe(12000);
  });

  it('items sum equal to free_from_sum: free', () => {
    expect(fee('zone', 1000, 150000)).toMatchObject({ isFree: true, fee: 0 });
  });

  it('items sum equal to min_order_sum: orderable', () => {
    expect(fee('zone', 1000, 50000)).toMatchObject({
      shortfall: 0,
      orderable: true,
    });
  });

  it('no thresholds: never free, no minimum', () => {
    const none = { price: 10000, minOrderSum: null, freeFromSum: null };
    expect(fee('zone', 1000, 0, {}, none)).toMatchObject({
      fee: 10000,
      isFree: false,
      freeRemaining: null,
      shortfall: 0,
      orderable: true,
    });
  });

  it('whole numbers only: no float noise lifts a price by a step', () => {
    for (let rawM = 0; rawM <= 20000; rawM += 7) {
      const r = fee('zone_distance', rawM, 100000);
      expect(Number.isInteger(r.dM)).toBe(true);
      expect(Number.isInteger(r.extra)).toBe(true);
      expect(r.fee % 1000).toBe(0);
      expect(r.fee).toBeGreaterThanOrEqual(r.base);
      expect(r.fee - r.base).toBeLessThan(1000);
    }
  });

  it('fixed and zone modes do not depend on the distance', () => {
    for (const mode of ['fixed', 'zone'] as const) {
      expect(fee(mode, 100, 100000).fee).toBe(fee(mode, 50000, 100000).fee);
      expect(fee(mode, 50000, 100000).extra).toBe(0);
    }
  });

  it('a zone without a price in mode fixed: the fixed price', () => {
    const r = fee('fixed', 1000, 100000, {}, { ...ZONE, price: null });
    expect(r.fee).toBe(10000);
  });
});

describe('a zone without a price', () => {
  it('is a program error in the modes priced by zone, never a price of 0', () => {
    const unpriced = { ...ZONE, price: null };
    expect(() => fee('zone', 1000, 100000, {}, unpriced)).toThrow();
    expect(() => fee('zone_distance', 1000, 100000, {}, unpriced)).toThrow();
    expect(fee('distance', 1000, 100000, {}, unpriced).fee).toBe(8000);
  });
});

describe('haversineM', () => {
  it('whole metres, about 111 km per degree of latitude', () => {
    const d = haversineM([41, 69], [42, 69]);
    expect(Number.isInteger(d)).toBe(true);
    expect(d).toBe(111195);
  });

  it('zero for the same point', () => {
    expect(haversineM([41.3, 69.2], [41.3, 69.2])).toBe(0);
  });
});
