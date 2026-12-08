import { createValidationPipe } from 'src/infra/validators/validation-errors';
import { CreateOrderDto } from './create-order.dto';

const pipe = createValidationPipe();
const run = (body: object) =>
  pipe.transform(body, { type: 'body', metatype: CreateOrderDto });

const body = (over: Record<string, unknown> = {}) => ({
  fulfillmentMode: 'delivery',
  addressId: 'a1',
  phone: '+998901234567',
  paymentMethod: 'cash',
  items: [{ itemId: 'p1', quantity: 1 }],
  ...over,
});

describe('CreateOrderDto: expectedDeliveryFee (docs/DELIVERY.md, section 12)', () => {
  it('is required for delivery: validation_error on the field', async () => {
    await expect(run(body())).rejects.toMatchObject({
      response: {
        code: 'validation_error',
        fields: expect.arrayContaining([
          expect.objectContaining({
            field: 'expectedDeliveryFee',
            code: 'is_defined',
          }),
        ]),
      },
    });
  });

  it('takes the fee the guest saw, 0 included (free delivery)', async () => {
    await expect(run(body({ expectedDeliveryFee: 0 }))).resolves.toMatchObject({
      expectedDeliveryFee: 0,
    });
    await expect(
      run(body({ expectedDeliveryFee: 12000 })),
    ).resolves.toMatchObject({ expectedDeliveryFee: 12000 });
  });

  it('is not needed for pickup', async () => {
    await expect(
      run(
        body({
          fulfillmentMode: 'pickup',
          branchId: 'b1',
          addressId: undefined,
        }),
      ),
    ).resolves.toMatchObject({ fulfillmentMode: 'pickup' });
  });
});
