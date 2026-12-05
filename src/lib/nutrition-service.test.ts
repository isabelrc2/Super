import { describe, expect, it } from 'vitest';
import {
  buildNutritionEanCandidates,
  computePricePer100gProtein,
  hasActiveNutritionFilters,
  hasSubstantiveNutritionData,
  matchesNutritionFilters,
  parseDietFilterParam,
  parseExcludeAllergensParam,
  parseMaxNutriscoreParam,
  resolveNutritionFilters,
  resolveNutritionForProducts,
  toProductNutritionSummary,
} from '@/lib/nutrition-service';
import type { ProductNutrition, TypedSupabaseClient } from '@/lib/supabase';

function makeNutritionRow(
  overrides: Partial<ProductNutrition> = {},
): ProductNutrition {
  return {
    ean: '8000139910289',
    nutriscore_grade: 'a',
    nova_group: 1,
    allergens: ['en:gluten'],
    diet_labels: ['en:vegan', 'en:vegetarian', 'en:palm-oil-free'],
    energy_kcal_100g: 351,
    proteins_100g: 14,
    sugars_100g: 3,
    salt_100g: 0,
    ingredients_text: 'Sémola de trigo duro.',
    fetched_at: '2026-12-05T19:00:00.000Z',
    ...overrides,
  };
}

describe('computePricePer100gProtein', () => {
  it('calcula €/100 g de proteína correctamente para kg y L', () => {
    // 3,50 €/kg con 14 g prot/100g -> 140 g prot/kg -> 3,50 / 1,4 = 2,50 €/100g prot
    expect(
      computePricePer100gProtein({
        unitPrice: 3.5,
        unitType: 'kg',
        proteins100g: 14,
      }),
    ).toBe(2.5);

    // 10,00 €/kg con 25 g prot/100g -> 4,00 €/100g prot
    expect(
      computePricePer100gProtein({
        unitPrice: 10,
        unitType: 'kg',
        proteins100g: 25,
      }),
    ).toBe(4);

    // 0,93 €/L con 3,1 g prot/100ml -> 3,00 €/100g prot
    expect(
      computePricePer100gProtein({
        unitPrice: 0.93,
        unitType: 'l',
        proteins100g: 3.1,
      }),
    ).toBe(3);
  });

  it('devuelve null para unidades contables (ud), proteína nula/0 o valores fuera de rango', () => {
    expect(
      computePricePer100gProtein({
        unitPrice: 0.25,
        unitType: 'ud',
        proteins100g: 13,
      }),
    ).toBeNull();
    expect(
      computePricePer100gProtein({
        unitPrice: 4.5,
        unitType: 'kg',
        proteins100g: 0,
      }),
    ).toBeNull();
    expect(
      computePricePer100gProtein({
        unitPrice: 4.5,
        unitType: 'kg',
        proteins100g: null,
      }),
    ).toBeNull();
    expect(
      computePricePer100gProtein({
        unitPrice: 4.5,
        unitType: 'kg',
        proteins100g: 120,
      }),
    ).toBeNull();
    expect(
      computePricePer100gProtein({
        unitPrice: null,
        unitType: 'kg',
        proteins100g: 20,
      }),
    ).toBeNull();
  });
});

describe('caché negativa y toProductNutritionSummary', () => {
  it('detecta filas vacías de caché negativa y devuelve null', () => {
    const emptyRow = makeNutritionRow({
      ean: '8410436322980',
      nutriscore_grade: null,
      nova_group: null,
      allergens: [],
      diet_labels: [],
      energy_kcal_100g: null,
      proteins_100g: null,
      sugars_100g: null,
      salt_100g: null,
      ingredients_text: null,
    });

    expect(hasSubstantiveNutritionData(emptyRow)).toBe(false);
    expect(toProductNutritionSummary(emptyRow, 'direct')).toBeNull();
  });

  it('acepta productos reales con macros a 0 (ej. agua o sal)', () => {
    const waterRow = makeNutritionRow({
      ean: '8410000000001',
      nutriscore_grade: 'a',
      nova_group: 1,
      allergens: [],
      diet_labels: [],
      energy_kcal_100g: 0,
      proteins_100g: 0,
      sugars_100g: 0,
      salt_100g: 0,
      ingredients_text: 'Agua mineral natural',
    });

    expect(hasSubstantiveNutritionData(waterRow)).toBe(true);
    const summary = toProductNutritionSummary(waterRow, 'direct');
    expect(summary?.nutriscoreGrade).toBe('a');
    expect(summary?.hasAllergenEvidence).toBe(true);
  });
});

describe('parseo de filtros y matchesNutritionFilters', () => {
  it('normaliza slugs cortos y tags completos de dieta, alérgenos y Nutri-Score', () => {
    expect(parseDietFilterParam('vegan,en:gluten-free,no-gluten')).toEqual([
      'en:vegan',
      'en:gluten-free',
    ]);
    expect(parseExcludeAllergensParam(['milk', 'en:gluten', 'sesame'])).toEqual([
      'en:milk',
      'en:gluten',
      'en:sesame-seeds',
    ]);
    expect(parseMaxNutriscoreParam('B')).toBe('b');
    expect(parseMaxNutriscoreParam('unknown')).toBeNull();

    const active = resolveNutritionFilters({
      diet: 'vegan',
      excludeAllergens: 'milk',
      maxNutriscore: 'b',
    });
    expect(hasActiveNutritionFilters(active)).toBe(true);
  });

  it('aplica seguridad alimentaria estricta: rechaza nutrition=null ante cualquier filtro activo', () => {
    const allergenFilter = resolveNutritionFilters({
      excludeAllergens: 'gluten',
    });
    const dietFilter = resolveNutritionFilters({ diet: 'vegan' });
    const scoreFilter = resolveNutritionFilters({ maxNutriscore: 'b' });
    const emptyFilter = resolveNutritionFilters({});

    expect(matchesNutritionFilters(null, emptyFilter)).toBe(true);
    expect(matchesNutritionFilters(null, allergenFilter)).toBe(false);
    expect(matchesNutritionFilters(null, dietFilter)).toBe(false);
    expect(matchesNutritionFilters(null, scoreFilter)).toBe(false);
  });

  it('filtra correctamente combinaciones de dieta, exclusión de alérgenos y Nutri-Score', () => {
    const pasta = toProductNutritionSummary(makeNutritionRow(), 'direct');
    const milk = toProductNutritionSummary(
      makeNutritionRow({
        ean: '8414807514202',
        nutriscore_grade: 'c',
        allergens: ['en:milk'],
        diet_labels: ['en:vegetarian', 'en:palm-oil-free'],
        proteins_100g: 3.1,
      }),
      'canonical',
    );

    expect(
      matchesNutritionFilters(
        pasta,
        resolveNutritionFilters({
          diet: 'vegan',
          excludeAllergens: 'milk',
          maxNutriscore: 'a',
        }),
      ),
    ).toBe(true);

    // La pasta contiene gluten -> debe excluirse si excludeAllergens=gluten
    expect(
      matchesNutritionFilters(
        pasta,
        resolveNutritionFilters({ excludeAllergens: 'gluten' }),
      ),
    ).toBe(false);

    // La leche tiene Nutri-Score C -> no pasa maxNutriscore=b
    expect(
      matchesNutritionFilters(
        milk,
        resolveNutritionFilters({ maxNutriscore: 'b' }),
      ),
    ).toBe(false);
    expect(
      matchesNutritionFilters(
        milk,
        resolveNutritionFilters({
          diet: 'vegetarian',
          excludeAllergens: 'gluten',
          maxNutriscore: 'c',
        }),
      ),
    ).toBe(true);
  });
});

describe('resolveNutritionForProducts (EAN directo + herencia canónica)', () => {
  it('expande UPC-A 12 ↔ EAN-13 con 0 inicial', () => {
    expect(buildNutritionEanCandidates('012345678905')).toEqual([
      '012345678905',
      '0012345678905',
    ]);
    expect(buildNutritionEanCandidates('0841480751420')).toEqual([
      '0841480751420',
      '841480751420',
    ]);
  });

  it('hereda nutrición hacia Mercadona/Dia sin EAN mediante canonical_products o hermano Consum', async () => {
    const milkRow = makeNutritionRow({
      ean: '8414807514202',
      nutriscore_grade: 'c',
      allergens: ['en:milk'],
      diet_labels: ['en:vegetarian'],
      proteins_100g: 3.1,
    });

    const mockSupabase = {
      from: (table: string) => {
        expect(table).toBe('product_nutrition');
        return {
          select: () => ({
            in: async (_col: string, eans: string[]) => ({
              data: eans.includes('8414807514202') ? [milkRow] : [],
              error: null,
            }),
          }),
        };
      },
    } as unknown as TypedSupabaseClient;

    const map = await resolveNutritionForProducts({
      products: [
        {
          id: 'prod-consum',
          ean_barcode: '8414807514202',
          canonical_product_id: 'canon-leche',
        },
        {
          id: 'prod-mercadona',
          ean_barcode: null,
          canonical_product_id: 'canon-leche',
        },
        {
          id: 'prod-dia-sin-canon',
          ean_barcode: null,
          canonical_product_id: null,
        },
      ],
      canonicalEanById: new Map([['canon-leche', null]]),
      supabase: mockSupabase,
    });

    expect(map.get('prod-consum')?.origin).toBe('direct');
    expect(map.get('prod-consum')?.proteins100g).toBe(3.1);
    expect(map.get('prod-mercadona')?.origin).toBe('canonical');
    expect(map.get('prod-mercadona')?.proteins100g).toBe(3.1);
    expect(map.has('prod-dia-sin-canon')).toBe(false);
  });
});
