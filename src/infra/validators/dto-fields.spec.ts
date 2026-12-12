import { readdirSync, readFileSync } from 'fs';
import { join, relative } from 'path';
import * as ts from 'typescript';
import { getMetadataStorage, ValidationTypes } from 'class-validator';
import type { ValidationMetadata } from 'class-validator/types/metadata/ValidationMetadata';
import { defaultMetadataStorage } from 'class-transformer/cjs/storage';

const SRC = join(__dirname, '..', '..');

/** `Foo`, `Foo[]`, `Array<Foo>` (optionally `| null`) -> `Foo`; anything else (string, Record<…>, unions) -> null. */
function elementTypeName(type: ts.TypeNode): string | null {
  if (ts.isUnionTypeNode(type)) {
    const rest = type.types.filter(
      (t) =>
        !(
          ts.isLiteralTypeNode(t) &&
          t.literal.kind === ts.SyntaxKind.NullKeyword
        ) && t.kind !== ts.SyntaxKind.UndefinedKeyword,
    );
    return rest.length === 1 ? elementTypeName(rest[0]) : null;
  }
  if (ts.isArrayTypeNode(type)) return elementTypeName(type.elementType);
  if (ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName)) {
    const [arg] = type.typeArguments ?? [];
    if (type.typeName.text === 'Array' && arg) return elementTypeName(arg);
    return type.typeArguments ? null : type.typeName.text;
  }
  return null;
}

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

  /**
   * N-02: `translations: SomeDto[]` with @IsArray but no @ValidateNested + @Type let every element through
   * unchecked (the element class's own decorators never ran). The element type is read from the source, because
   * reflection only says "Array".
   */
  it('an array or object of a DTO class is validated element by element', () => {
    const files = dtoFiles(SRC);
    for (const file of files) jest.requireActual(file);

    const declared = new Map<string, string>(); // Class.property -> element type name
    const classes = new Set<string>();
    for (const file of files) {
      const source = ts.createSourceFile(
        file,
        readFileSync(file, 'utf8'),
        ts.ScriptTarget.Latest,
      );
      source.forEachChild((node) => {
        if (!ts.isClassDeclaration(node) || !node.name) return;
        classes.add(node.name.text);
        for (const member of node.members) {
          if (!ts.isPropertyDeclaration(member) || !member.type) continue;
          const name = elementTypeName(member.type);
          if (name)
            declared.set(
              `${node.name.text}.${member.name.getText(source)}`,
              name,
            );
        }
      });
    }

    const byProperty = new Map<string, ValidationMetadata[]>();
    for (const m of allMetadata()) {
      if (typeof m.target !== 'function') continue;
      const key = `${m.target.name}.${m.propertyName}`;
      byProperty.set(key, [...(byProperty.get(key) ?? []), m]);
    }
    const unchecked = [...byProperty]
      .filter(([key, list]) => {
        const element = declared.get(key);
        if (!element || !classes.has(element)) return false;
        const target = list[0].target as new () => object;
        const nested = list.some(
          (m) => m.type === ValidationTypes.NESTED_VALIDATION,
        );
        const typed = !!defaultMetadataStorage.findTypeMetadata(
          target,
          list[0].propertyName,
        );
        return !(nested && typed);
      })
      .map(([key]) => key);

    expect(declared.size).toBeGreaterThan(20);
    expect(unchecked).toEqual([]);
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
