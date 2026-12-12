import { AppException } from 'src/infra/errors/app-exception';
import { createValidationPipe } from 'src/infra/validators/validation-errors';
import { CreateProductDto } from './create-product.dto';
import { UpdateProductDto } from './update-product.dto';
import { CreateAdditionalProductDto } from './additional-product.dto';
import { UpdateAdditionalProductDto } from './update-additional-product.dto';
import { MAX_PRICE } from './menu-limits';

const check = (metatype: new () => object, value: unknown) =>
  createValidationPipe().transform(value, { type: 'body', metatype });

/** The field names a refused body is blamed on (nested ones as `a[0].b`). */
const refusedFields = async (metatype: new () => object, value: unknown) => {
  const err = await check(metatype, value).then(
    () => null,
    (e: unknown) => e,
  );
  if (!err) return [];
  const body = (err as AppException).getResponse() as {
    fields: { field: string }[];
  };
  return [...new Set(body.fields.map((f) => f.field))];
};

const product = {
  price: 15000,
  unit: 'gr',
  category_id: 'c1',
  translations: [{ lang: 'ru', title: 'Плов', description: 'Вкусный' }],
};
const extra = {
  additional_product_group_id: 'g1',
  price: 5000,
  translations: [{ lang: 'ru', title: 'Кетчуп' }],
};

describe('menu DTO bounds (B-16)', () => {
  it('accept ordinary data', async () => {
    expect(await refusedFields(CreateProductDto, product)).toEqual([]);
    expect(await refusedFields(CreateAdditionalProductDto, extra)).toEqual([]);
    expect(
      await refusedFields(UpdateProductDto, { price: 0, translations: [] }),
    ).toEqual([]);
    expect(
      await refusedFields(CreateProductDto, { ...product, price: MAX_PRICE }),
    ).toEqual([]);
  });

  it.each([-1, 1.5, MAX_PRICE + 1, 'free', 1e21])(
    'a price of %p is refused everywhere',
    async (price) => {
      expect(
        await refusedFields(CreateProductDto, { ...product, price }),
      ).toEqual(['price']);
      expect(await refusedFields(UpdateProductDto, { price })).toEqual([
        'price',
      ]);
      expect(
        await refusedFields(CreateAdditionalProductDto, { ...extra, price }),
      ).toEqual(['price']);
      expect(
        await refusedFields(UpdateAdditionalProductDto, { price }),
      ).toEqual(['price']);
    },
  );

  it('refuses a negative weight or calorie count', async () => {
    expect(
      await refusedFields(CreateProductDto, {
        ...product,
        weight: -5,
        kcal: -1,
      }),
    ).toEqual(['weight', 'kcal']);
  });

  it('refuses a long title, a long description and an unknown language', async () => {
    const fields = await refusedFields(CreateProductDto, {
      ...product,
      translations: [
        { lang: 'ru', title: 'a'.repeat(121), description: 'b'.repeat(2001) },
        { lang: 'kk', title: 'ok' },
      ],
    });
    expect(fields).toEqual(
      expect.arrayContaining([
        'translations[0].title',
        'translations[0].description',
        'translations[1].lang',
      ]),
    );
  });

  it('refuses more translations than there are languages', async () => {
    const t = { lang: 'ru', title: 'x' };
    expect(
      await refusedFields(CreateProductDto, {
        ...product,
        translations: [t, t, t, t],
      }),
    ).toEqual(['translations']);
    expect(
      await refusedFields(CreateAdditionalProductDto, {
        ...extra,
        translations: [t, t, t, t],
      }),
    ).toEqual(['translations']);
  });
});
