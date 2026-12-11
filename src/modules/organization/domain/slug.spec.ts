import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateSlugDto } from '../dto/update-slug.dto';
import { isValidSlug, slugify } from './slug';

describe('slug rules', () => {
  it.each(['mant', 'cafe-24', 'a1b', 'x'.repeat(63)])('accepts %p', (s) =>
    expect(isValidSlug(s)).toBe(true),
  );

  it.each([
    ['too short', 'ab'],
    ['too long', 'x'.repeat(64)],
    ['slash', 'mant/menu'],
    ['path', '../mant'],
    ['upper case', 'Mant'],
    ['underscore', 'mant_cafe'],
    ['leading dash', '-mant'],
    ['trailing dash', 'mant-'],
    ['double dash', 'mant--cafe'],
    ['space', 'mant cafe'],
    ['cyrillic', 'мант'],
    ['uuid', '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e'],
    ['reserved host name', 'api'],
    ['reserved host name', 'dashboard'],
    ['not a string', 42],
  ])('refuses %s', (_why, s) => expect(isValidSlug(s)).toBe(false));

  it('keeps reserved names off by name only, not as a prefix', () => {
    expect(isValidSlug('api-cafe')).toBe(true);
    expect(isValidSlug('www2')).toBe(true);
  });

  it('proposes a valid slug from a name', () => {
    expect(slugify('  Cafe  Example_24! ')).toBe('cafe-example-24');
    expect(slugify('Burger--King')).toBe('burger-king');
  });

  it('transliterates Russian and Uzbek cyrillic', () => {
    expect(slugify('Кафе Браузер')).toBe('kafe-brauzer');
    expect(slugify('Ўзбек ошхонаси')).toBe('ozbek-oshxonasi');
    expect(slugify('Шашлык №1')).toBe('shashlyk-1');
    expect(slugify('Мант')).toBe('mant');
    expect(slugify('Хлеб и Щи')).toBe('khleb-i-shchi');
    expect(slugify('Қовурдоқ ҳовли')).toBe('qovurdoq-hovli');
  });

  it('keeps transliterated proposals within the length limit', () => {
    const s = slugify('Щ'.repeat(30));
    expect(s.length).toBeLessThanOrEqual(63);
    expect(isValidSlug(s)).toBe(true);
  });

  it('gives names with nothing usable a random valid slug', () => {
    for (const name of ['寿司', '', '!!!', 'ab', 'API', 'Dashboard', 'Админ']) {
      const s = slugify(name);
      expect(s).toMatch(/^venue-[a-z0-9]{6}$/);
      expect(isValidSlug(s)).toBe(true);
    }
  });

  it('keeps proposals within the length limit', () => {
    expect(slugify('a'.repeat(100), 59)).toHaveLength(59);
  });

  it('UpdateSlugDto validates slug with the same rules', async () => {
    const errors = async (slug: unknown) =>
      (await validate(plainToInstance(UpdateSlugDto, { slug }))).map(
        (e) => e.property,
      );
    expect(await errors('cafe-example')).toEqual([]);
    expect(await errors('mant/menu')).toEqual(['slug']);
    expect(await errors('3F2B8C1E-4D5A-4B6C-8D7E-9F0A1B2C3D4E')).toEqual([
      'slug',
    ]);
    expect(await errors(undefined)).toEqual(['slug']);
  });
});
