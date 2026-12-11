import { readdirSync } from 'fs';
import { join, relative } from 'path';
import { getMetadataStorage, ValidationTypes } from 'class-validator';
import type { ValidationMetadata } from 'class-validator/types/metadata/ValidationMetadata';

const SRC = join(__dirname, '..', '..');

/** Every DTO source: `*.dto.ts` and anything under a `dto/` folder (specs and fakes aside). */
function dtoFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : dtoFiles(path);
    const isDto =
      e.name.endsWith('.dto.ts') || /[\\/]dto[\\/][^\\/]+\.ts$/.test(path);
    return isDto && !/\.(spec|fake)\.ts$/.test(e.name) ? [path] : [];
  });
}

function allMetadata(): ValidationMetadata[] {
  const stored = (
    getMetadataStorage() as unknown as { validationMetadatas: unknown }
  ).validationMetadatas;
  return stored instanceof Map
    ? [...(stored.values() as Iterable<ValidationMetadata[]>)].flat()
    : (stored as ValidationMetadata[]);
}

/**
 * Audit B-01: a body property that is only @IsOptional() (or @ValidateIf) is let through by the whitelist with any
 * content, objects included, and a nested object once reached Prisma as a relation input. Every DTO property names
 * its type; an object property is checked with @ValidateNested + @Type or @IsObject and read field by field.
 */
describe('DTO properties always carry a type check', () => {
  it('no property is only optional', () => {
    for (const file of dtoFiles(SRC)) jest.requireActual(file);

    const byProperty = new Map<string, ValidationMetadata[]>();
    for (const m of allMetadata()) {
      const target =
        typeof m.target === 'function' ? m.target.name : String(m.target);
      const key = `${target}.${m.propertyName}`;
      byProperty.set(key, [...(byProperty.get(key) ?? []), m]);
    }
    const loose = [...byProperty]
      .filter(([, list]) =>
        list.every((m) => m.type === ValidationTypes.CONDITIONAL_VALIDATION),
      )
      .map(([key]) => key);

    expect(byProperty.size).toBeGreaterThan(50);
    expect(loose).toEqual([]);
  });

  it('finds the DTO files', () => {
    const files = dtoFiles(SRC).map((f) =>
      relative(SRC, f).replace(/\\/g, '/'),
    );
    expect(files).toEqual(
      expect.arrayContaining(['modules/user/dto/update-user.dto.ts']),
    );
  });
});
