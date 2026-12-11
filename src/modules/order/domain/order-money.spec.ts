import {
  computeTotals,
  hashOrderRequest,
  itemsSum,
  toSum,
} from './order-money';
import { deliveryFee } from '../../delivery/domain/delivery-fee';

describe('money', () => {
  it('totals', () => {
    expect(computeTotals(97000, 16000)).toEqual({
      subtotal: 97000,
      deliveryFee: 16000,
      discount: 0,
      total: 113000,
    });
    expect(computeTotals(1000, 0, 5000).total).toBe(0); // never negative
  });
  it('the items sum is after the discount, and the free-delivery threshold follows it (docs/DELIVERY.md, 5)', () => {
    expect(itemsSum(160000, 20000)).toBe(140000);
    expect(itemsSum(1000, 5000)).toBe(0);
    const zone = { price: 10000, minOrderSum: null, freeFromSum: 150000 };
    const settings = {
      pricingMode: 'zone' as const,
      fixedPrice: 0,
      basePrice: 0,
      includedKm: 3,
      perKmPrice: 0,
      roundingStep: 1000,
      distanceCoeffPermille: 1300,
    };
    // 160 000 before the discount is free; 140 000 after it is not
    expect(
      deliveryFee({ settings, zone, rawM: 1000, itemsSum: itemsSum(160000) })
        .fee,
    ).toBe(0);
    expect(
      deliveryFee({
        settings,
        zone,
        rawM: 1000,
        itemsSum: itemsSum(160000, 20000),
      }).fee,
    ).toBe(10000);
  });
  it('rounds fractional prices to whole sum', () => {
    expect(toSum(28000)).toBe(28000);
    expect(toSum(1999.6)).toBe(2000);
  });
});

describe('hashOrderRequest', () => {
  const base = {
    fulfillmentMode: 'delivery',
    branchId: 'b1',
    addressId: 'a1',
    phone: '+998901234567',
    paymentMethod: 'click',
    expectedTotal: 100,
    items: [
      {
        itemId: 'p1',
        quantity: 2,
        modifiers: [
          { groupId: 'g1', optionIds: ['x', 'y'] },
          { groupId: 'g0', optionIds: ['z'] },
        ],
      },
    ],
  };

  it('is stable regardless of option/group order', () => {
    const same = {
      ...base,
      items: [
        {
          itemId: 'p1',
          quantity: 2,
          modifiers: [
            { groupId: 'g0', optionIds: ['z'] },
            { groupId: 'g1', optionIds: ['y', 'x'] },
          ],
        },
      ],
    };
    expect(hashOrderRequest(same)).toBe(hashOrderRequest(base));
  });

  it('changes when anything meaningful changes', () => {
    const h = hashOrderRequest(base);
    expect(hashOrderRequest({ ...base, expectedTotal: 101 })).not.toBe(h);
    expect(hashOrderRequest({ ...base, paymentMethod: 'cash' })).not.toBe(h);
    expect(
      hashOrderRequest({ ...base, items: [{ ...base.items[0], quantity: 3 }] }),
    ).not.toBe(h);
    expect(hashOrderRequest({ ...base, comment: 'x' })).not.toBe(h);
    expect(hashOrderRequest({ ...base, expectedDeliveryFee: 5000 })).not.toBe(
      h,
    );
    expect(hashOrderRequest({ ...base, cashChangeFrom: 200000 })).not.toBe(h);
  });
});
