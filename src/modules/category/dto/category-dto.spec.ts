import { AppException } from 'src/infra/errors/app-exception';
import { createValidationPipe } from 'src/infra/validators/validation-errors';
import { CreateCategoryDto } from './create-category.dto';
import { UpdateCategoryDto } from './update-category.dto';
import {
  MAX_TITLE_LENGTH,
  MAX_TRANSLATIONS,
} from 'src/modules/product/dto/menu-limits';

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

const one = (tr: Record<string, unknown>) => ({ translations: [tr] });

// Category translations were checked only as "an array": any lang, any title, an object as a findFirst filter (N-02)
describe('category DTO translations (N-02)', () => {
  it('accept what the dashboard sends', async () => {
    const create = {
      translations: [
        { lang: 'ru', title: 'Салаты' },
        { lang: 'uz', title: 'Salatlar' },
        { lang: 'en', title: 'Salads' },
      ],
    };
    expect(await refusedFields(CreateCategoryDto, create)).toEqual([]);
    expect(
      await refusedFields(
        UpdateCategoryDto,
        one({ id: 'tr-1', lang: 'ru', title: 'Салаты', stale: false }),
      ),
    ).toEqual([]);
    expect(await refusedFields(UpdateCategoryDto, {})).toEqual([]);
  });

  it.each([
    ['an unknown language', { lang: 'de', title: 'Salate' }],
    ['a lang object (a Prisma filter)', { lang: { not: 'ru' }, title: 'x' }],
  ])('%s is refused', async (_name, tr) => {
    for (const dto of [CreateCategoryDto, UpdateCategoryDto])
      expect(await refusedFields(dto, one(tr))).toEqual([
        'translations[0].lang',
      ]);
  });

  it.each([
    ['too long', 'x'.repeat(MAX_TITLE_LENGTH + 1)],
    ['empty', ''],
    ['a number', 42],
    ['an object', { set: 'x' }],
  ])('a title %s is refused', async (_name, title) => {
    for (const dto of [CreateCategoryDto, UpdateCategoryDto])
      expect(await refusedFields(dto, one({ lang: 'ru', title }))).toEqual([
        'translations[0].title',
      ]);
  });

  it('an unknown field inside a translation is refused', async () => {
    expect(
      await refusedFields(
        CreateCategoryDto,
        one({ lang: 'ru', title: 'x', category_id: 'c-of-b' }),
      ),
    ).toEqual(['translations[0].category_id']);
  });

  it('the list is capped and a new category needs a title', async () => {
    const many = {
      translations: Array.from({ length: MAX_TRANSLATIONS + 1 }, () => ({
        lang: 'ru',
        title: 'x',
      })),
    };
    expect(await refusedFields(CreateCategoryDto, many)).toEqual([
      'translations',
    ]);
    expect(await refusedFields(UpdateCategoryDto, many)).toEqual([
      'translations',
    ]);
    expect(
      await refusedFields(CreateCategoryDto, { translations: [] }),
    ).toEqual(['translations']);
  });
});
