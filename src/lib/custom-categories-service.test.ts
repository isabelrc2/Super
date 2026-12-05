import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TypedSupabaseClient } from '@/lib/supabase';
import {
  computeSubstituteBarSections,
  computeSubstituteProteinSection,
  createCustomCategory,
  CustomCategoryServiceError,
  deleteCustomCategory,
  evaluateSubstituteEligibility,
  excludeProduct,
  isValidUuid,
  restoreExcludedProduct,
  updateCustomCategory,
  upsertCategoryItem,
  upsertProductWatchlist,
  validateCategoryItemInput,
  validateCustomCategoryInput,
  type EnrichedCategoryItem,
} from '@/lib/custom-categories-service';

vi.mock('@/lib/auth', () => ({
  getOptionalUser: vi.fn(),
  createSupabaseServerClient: vi.fn(),
}));

import { GET as groupsGet, POST as groupsPost } from '@/app/api/groups/route';
import { POST as exclusionsPost } from '@/app/api/exclusions/route';
import { POST as watchlistsPost } from '@/app/api/watchlists/route';
import { getOptionalUser } from '@/lib/auth';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const CAT_ID = '22222222-2222-4222-8222-222222222222';
const PROD_A = '33333333-3333-4333-8333-333333333333';
const PROD_B = '44444444-4444-4444-8444-444444444444';
const PROD_C = '55555555-5555-4555-8555-555555555555';
const PROD_D = '66666666-6666-4666-8666-666666666666';

function makeEnrichedItem(
  overrides: Partial<EnrichedCategoryItem> & {
    itemId: string;
    productId: string;
    rawName: string;
    currentPrice: number | null;
    currentUnitPrice: number | null;
    unitType: 'kg' | 'l' | 'ud' | null;
  },
): EnrichedCategoryItem {
  const qualityTier = overrides.qualityTier ?? 2;
  const maxAcceptableUnitPrice = overrides.maxAcceptableUnitPrice ?? null;
  const netQuantity = overrides.netQuantity ?? 1;
  const isRecentDrop = overrides.isRecentDrop ?? false;
  const is30dLow = overrides.is30dLow ?? false;
  const eligibility =
    overrides.eligibility ??
    evaluateSubstituteEligibility({
      isExcluded: false,
      maxPackSize: null,
      netQuantity,
      qualityTier,
      maxAcceptableUnitPrice,
      currentPrice: overrides.currentPrice,
      currentUnitPrice: overrides.currentUnitPrice,
      isRecentDrop,
      is30dLow,
    });

  return {
    customCategoryId: CAT_ID,
    qualityTier,
    maxAcceptableUnitPrice,
    notes: null,
    createdAt: '2026-12-05T10:00:00.000Z',
    brand: null,
    categoryName: 'Lácteos',
    canonicalProductId: null,
    imageUrl: null,
    productUrl: null,
    netQuantity,
    formattedFormat: '1 L',
    supermarket: { id: 'sup-1', slug: 'mercadona', name: 'Mercadona' },
    loyaltyPrice: null,
    promoType: 'none',
    promoMinUnits: 1,
    lastUpdatedAt: '2026-12-05T03:00:00.000Z',
    deltaPrevPct: null,
    minUnitPrice30d: null,
    avgUnitPrice30d: null,
    isRecentDrop,
    is30dLow,
    isShrinkflation: false,
    isWatched: false,
    ...overrides,
    eligibility,
  };
}

describe('Validadores de custom-categories-service', () => {
  it('valida UUIDs correctamente', () => {
    expect(isValidUuid(CAT_ID)).toBe(true);
    expect(isValidUuid('not-a-uuid')).toBe(false);
    expect(isValidUuid('')).toBe(false);
  });

  it('valida y normaliza CustomCategoryInput', () => {
    const valid = validateCustomCategoryInput({
      name: '  Leche entera  ',
      description: '  Para café y desayunos ',
      colorHex: '#0284C7',
      maxPackSize: '1.5',
      isNonPerishable: true,
    });

    expect(valid).toEqual({
      name: 'Leche entera',
      description: 'Para café y desayunos',
      color_hex: '#0284c7',
      is_substitute_group: true,
      max_pack_size: 1.5,
      is_non_perishable: true,
      parent_id: null,
      base_canonical_id: null,
      sort_order: 0,
    });

    expect(() => validateCustomCategoryInput({ name: '   ' })).toThrow(
      CustomCategoryServiceError,
    );
    expect(() =>
      validateCustomCategoryInput({ name: 'Leche', maxPackSize: 0 }),
    ).toThrow(/número positivo/);
    expect(() =>
      validateCustomCategoryInput({ name: 'Leche', colorHex: 'rojo' }),
    ).toThrow(/hexadecimal/);
  });

  it('valida CategoryItemInput (quality_tier 1|2|3 y tope positivo)', () => {
    expect(
      validateCategoryItemInput({
        qualityTier: 1,
        maxAcceptableUnitPrice: '1.25',
        notes: ' Preferida ',
      }),
    ).toEqual({
      quality_tier: 1,
      max_acceptable_unit_price: 1.25,
      notes: 'Preferida',
    });

    expect(() => validateCategoryItemInput({ qualityTier: 4 })).toThrow(
      /nivel de calidad/i,
    );
    expect(() =>
      validateCategoryItemInput({ qualityTier: 2, maxAcceptableUnitPrice: -1 }),
    ).toThrow(/número positivo/);
  });
});

describe('evaluateSubstituteEligibility', () => {
  it('marca como elegible un producto válido que respeta envase máximo, tope y calidad', () => {
    const result = evaluateSubstituteEligibility({
      isExcluded: false,
      maxPackSize: 1.5,
      netQuantity: 1,
      qualityTier: 1,
      maxAcceptableUnitPrice: 1.2,
      currentPrice: 1.05,
      currentUnitPrice: 1.05,
      isRecentDrop: false,
      is30dLow: false,
    });

    expect(result.isEligible).toBe(true);
    expect(result.ineligibleReasons).toEqual([]);
  });

  it('descarta por exclusión, exceso de max_pack_size, exceso de tope €/ud y sin precio', () => {
    const result = evaluateSubstituteEligibility({
      isExcluded: true,
      maxPackSize: 1,
      netQuantity: 2,
      qualityTier: 2,
      maxAcceptableUnitPrice: 1.0,
      currentPrice: 2.5,
      currentUnitPrice: 1.25,
      isRecentDrop: false,
      is30dLow: false,
    });

    expect(result.isEligible).toBe(false);
    expect(result.isExcluded).toBe(true);
    expect(result.exceedsMaxPackSize).toBe(true);
    expect(result.exceedsMaxUnitPrice).toBe(true);
    expect(result.ineligibleReasons).toEqual([
      'excluded',
      'exceeds_max_pack_size',
      'exceeds_max_unit_price',
    ]);

    const noPrice = evaluateSubstituteEligibility({
      isExcluded: false,
      maxPackSize: null,
      netQuantity: 1,
      qualityTier: 2,
      maxAcceptableUnitPrice: null,
      currentPrice: null,
      currentUnitPrice: null,
      isRecentDrop: false,
      is30dLow: false,
    });
    expect(noPrice.isEligible).toBe(false);
    expect(noPrice.ineligibleReasons).toEqual(['no_price_in_zone']);
  });

  it('aplica la regla de quality_tier = 3 (solo elegible si isRecentDrop o is30dLow)', () => {
    const waiting = evaluateSubstituteEligibility({
      isExcluded: false,
      maxPackSize: null,
      netQuantity: 1,
      qualityTier: 3,
      maxAcceptableUnitPrice: null,
      currentPrice: 0.9,
      currentUnitPrice: 0.9,
      isRecentDrop: false,
      is30dLow: false,
    });
    expect(waiting.isEligible).toBe(false);
    expect(waiting.waitingForOffer).toBe(true);
    expect(waiting.ineligibleReasons).toEqual(['tier_3_not_on_offer']);

    const onDrop = evaluateSubstituteEligibility({
      isExcluded: false,
      maxPackSize: null,
      netQuantity: 1,
      qualityTier: 3,
      maxAcceptableUnitPrice: null,
      currentPrice: 0.85,
      currentUnitPrice: 0.85,
      isRecentDrop: true,
      is30dLow: false,
    });
    expect(onDrop.isEligible).toBe(true);
    expect(onDrop.waitingForOffer).toBe(false);

    const on30dLow = evaluateSubstituteEligibility({
      isExcluded: false,
      maxPackSize: null,
      netQuantity: 1,
      qualityTier: 3,
      maxAcceptableUnitPrice: null,
      currentPrice: 0.85,
      currentUnitPrice: 0.85,
      isRecentDrop: false,
      is30dLow: true,
    });
    expect(on30dLow.isEligible).toBe(true);
  });
});

describe('computeSubstituteBarSections', () => {
  it('calcula barras proporcionales ordenadas por unitPrice ASC y selecciona el mejor elegible saltando ítems filtrados', () => {
    const oversizedCheaper = makeEnrichedItem({
      itemId: 'item-1',
      productId: PROD_A,
      rawName: 'Garrafa leche 6 L',
      netQuantity: 6,
      unitType: 'l',
      currentPrice: 4.8,
      currentUnitPrice: 0.8,
      eligibility: evaluateSubstituteEligibility({
        isExcluded: false,
        maxPackSize: 2,
        netQuantity: 6,
        qualityTier: 2,
        maxAcceptableUnitPrice: null,
        currentPrice: 4.8,
        currentUnitPrice: 0.8,
        isRecentDrop: false,
        is30dLow: false,
      }),
    });

    const bestEligible = makeEnrichedItem({
      itemId: 'item-2',
      productId: PROD_B,
      rawName: 'Leche Hacendado 1 L',
      netQuantity: 1,
      unitType: 'l',
      currentPrice: 1.0,
      currentUnitPrice: 1.0,
    });

    const expensive = makeEnrichedItem({
      itemId: 'item-3',
      productId: PROD_C,
      rawName: 'Leche Pascual 1 L',
      netQuantity: 1,
      unitType: 'l',
      currentPrice: 2.0,
      currentUnitPrice: 2.0,
    });

    const { sections, unpricedItems } = computeSubstituteBarSections([
      expensive,
      oversizedCheaper,
      bestEligible,
    ]);

    expect(unpricedItems).toEqual([]);
    expect(sections).toHaveLength(1);
    const lSection = sections[0];
    expect(lSection?.unitSuffix).toBe('€/L');
    expect(lSection?.bestEligibleItemId).toBe('item-2');
    expect(lSection?.bestEligibleUnitPrice).toBe(1.0);
    expect(lSection?.eligibleCount).toBe(2);
    expect(lSection?.totalCount).toBe(3);

    // Ordenados por unitPrice ASC: 0.8 -> 1.0 -> 2.0
    expect(lSection?.bars.map((b) => b.item.itemId)).toEqual([
      'item-1',
      'item-2',
      'item-3',
    ]);
    expect(lSection?.bars.map((b) => b.widthPct)).toEqual([40, 50, 100]);
    expect(lSection?.bars[1]?.isBestEligible).toBe(true);
    expect(lSection?.bars[1]?.savingsVsWorstPct).toBe(50);
    expect(lSection?.bars[2]?.deltaVsBestPct).toBe(100);

    // Modo solo elegibles excluye la garrafa de 6 L
    const onlyEligible = computeSubstituteBarSections(
      [expensive, oversizedCheaper, bestEligible],
      { includeIneligible: false },
    );
    expect(onlyEligible.sections[0]?.bars.map((b) => b.item.itemId)).toEqual([
      'item-2',
      'item-3',
    ]);
  });

  it('separa unidades incompatibles (kg vs ud) en secciones distintas y aísla ítems sin precio', () => {
    const kgItem = makeEnrichedItem({
      itemId: 'item-kg',
      productId: PROD_A,
      rawName: 'Arroz 1 kg',
      unitType: 'kg',
      currentPrice: 1.5,
      currentUnitPrice: 1.5,
    });
    const udItem = makeEnrichedItem({
      itemId: 'item-ud',
      productId: PROD_B,
      rawName: 'Huevos 12 ud',
      unitType: 'ud',
      currentPrice: 2.4,
      currentUnitPrice: 0.2,
    });
    const unpricedItem = makeEnrichedItem({
      itemId: 'item-none',
      productId: PROD_D,
      rawName: 'Sin stock en CP',
      unitType: 'kg',
      currentPrice: null,
      currentUnitPrice: null,
    });

    const { sections, unpricedItems } = computeSubstituteBarSections([
      udItem,
      unpricedItem,
      kgItem,
    ]);

    expect(sections.map((s) => s.unitType)).toEqual(['kg', 'ud']);
    expect(unpricedItems.map((i) => i.itemId)).toEqual(['item-none']);
  });
});

describe('CRUD y aislamiento RLS en custom-categories-service', () => {
  it('createCustomCategory, updateCustomCategory y deleteCustomCategory filtran siempre por user_id', async () => {
    const calls: Array<{ table: string; op: string; args: unknown[] }> = [];

    const mockSupabase = {
      from: (table: string) => ({
        insert: (payload: unknown) => {
          calls.push({ table, op: 'insert', args: [payload] });
          return {
            select: () => ({
              single: async () => ({
                data: {
                  id: CAT_ID,
                  user_id: USER_ID,
                  parent_id: null,
                  base_canonical_id: null,
                  name: 'Leche',
                  description: null,
                  color_hex: '#16a34a',
                  is_substitute_group: true,
                  max_pack_size: 2,
                  is_non_perishable: true,
                  sort_order: 0,
                  created_at: '2026-12-05T10:00:00.000Z',
                  updated_at: '2026-12-05T10:00:00.000Z',
                },
                error: null,
              }),
            }),
          };
        },
        select: () => ({
          eq: (col1: string, val1: string) => ({
            eq: (col2: string, val2: string) => {
              calls.push({
                table,
                op: 'select-eq2',
                args: [col1, val1, col2, val2],
              });
              return {
                maybeSingle: async () => ({
                  data: {
                    id: CAT_ID,
                    user_id: USER_ID,
                    parent_id: null,
                    base_canonical_id: null,
                    name: 'Leche',
                    description: null,
                    color_hex: '#16a34a',
                    is_substitute_group: true,
                    max_pack_size: 2,
                    is_non_perishable: true,
                    sort_order: 0,
                    created_at: '2026-12-05T10:00:00.000Z',
                    updated_at: '2026-12-05T10:00:00.000Z',
                  },
                  error: null,
                }),
              };
            },
          }),
        }),
        update: (payload: unknown) => ({
          eq: (col1: string, val1: string) => ({
            eq: (col2: string, val2: string) => {
              calls.push({
                table,
                op: 'update-eq2',
                args: [payload, col1, val1, col2, val2],
              });
              return {
                select: () => ({
                  single: async () => ({
                    data: {
                      id: CAT_ID,
                      user_id: USER_ID,
                      name: 'Leche AOVE',
                    },
                    error: null,
                  }),
                }),
              };
            },
          }),
        }),
        delete: () => ({
          eq: (col1: string, val1: string) => ({
            eq: async (col2: string, val2: string) => {
              calls.push({
                table,
                op: 'delete-eq2',
                args: [col1, val1, col2, val2],
              });
              return { error: null };
            },
          }),
        }),
      }),
    } as unknown as TypedSupabaseClient;

    const created = await createCustomCategory(
      USER_ID,
      { name: 'Leche', maxPackSize: 2, isNonPerishable: true },
      { supabase: mockSupabase },
    );
    expect(created.id).toBe(CAT_ID);
    expect(calls[0]?.op).toBe('insert');

    await updateCustomCategory(
      USER_ID,
      CAT_ID,
      { name: 'Leche AOVE' },
      { supabase: mockSupabase, now: new Date('2026-12-05T12:00:00.000Z') },
    );
    expect(calls.some((c) => c.op === 'update-eq2')).toBe(true);

    await deleteCustomCategory(USER_ID, CAT_ID, { supabase: mockSupabase });
    expect(
      calls.find((c) => c.op === 'delete-eq2')?.args,
    ).toEqual(['id', CAT_ID, 'user_id', USER_ID]);
  });

  it('upsertCategoryItem rechaza insertar si la categoría no pertenece al usuario', async () => {
    const mockSupabase = {
      from: (table: string) => {
        if (table === 'custom_categories') {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: null, error: null }),
                }),
              }),
            }),
          };
        }
        throw new Error('No debería intentar escribir en custom_category_items');
      },
    } as unknown as TypedSupabaseClient;

    await expect(
      upsertCategoryItem(
        USER_ID,
        CAT_ID,
        { productId: PROD_A, qualityTier: 1 },
        { supabase: mockSupabase },
      ),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it('excludeProduct y restoreExcludedProduct operan sobre user_product_exclusions', async () => {
    const ops: string[] = [];
    const mockSupabase = {
      from: (table: string) => {
        expect(table).toBe('user_product_exclusions');
        return {
          upsert: (payload: unknown, opts: { onConflict: string }) => {
            ops.push(`upsert:${opts.onConflict}`);
            return {
              select: () => ({
                single: async () => ({
                  data: {
                    id: 'ex-1',
                    ...(payload as object),
                    created_at: '2026-12-05T10:00:00.000Z',
                  },
                  error: null,
                }),
              }),
            };
          },
          delete: () => ({
            eq: () => ({
              eq: async () => {
                ops.push('delete');
                return { error: null };
              },
            }),
          }),
        };
      },
    } as unknown as TypedSupabaseClient;

    const ex = await excludeProduct(
      USER_ID,
      { productId: PROD_A, reason: 'No me gusta esta marca' },
      { supabase: mockSupabase },
    );
    expect(ex.supermarket_product_id).toBe(PROD_A);
    await restoreExcludedProduct(USER_ID, PROD_A, { supabase: mockSupabase });
    expect(ops).toEqual(['upsert:user_id,supermarket_product_id', 'delete']);
  });

  it('upsertProductWatchlist actualiza fila existente o inserta nueva sin usar onConflict inexistente', async () => {
    const ops: string[] = [];
    let existingRow: Array<{ id: string }> = [];

    const mockSupabase = {
      from: (table: string) => {
        expect(table).toBe('price_watchlists');
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                order: () => ({
                  limit: async () => ({ data: existingRow, error: null }),
                }),
              }),
            }),
          }),
          insert: (payload: unknown) => {
            ops.push('insert');
            return {
              select: () => ({
                single: async () => ({
                  data: { id: 'w-1', ...(payload as object) },
                  error: null,
                }),
              }),
            };
          },
          update: (payload: unknown) => {
            ops.push('update');
            return {
              eq: () => ({
                eq: () => ({
                  select: () => ({
                    single: async () => ({
                      data: { id: 'w-1', ...(payload as object) },
                      error: null,
                    }),
                  }),
                }),
              }),
            };
          },
        };
      },
    } as unknown as TypedSupabaseClient;

    // 1. Primera vez -> INSERT
    await upsertProductWatchlist(
      USER_ID,
      { productId: PROD_A, targetUnitPrice: 1.1 },
      { supabase: mockSupabase },
    );

    // 2. Segunda vez -> UPDATE sobre la fila existente
    existingRow = [{ id: 'w-1' }];
    await upsertProductWatchlist(
      USER_ID,
      { productId: PROD_A, targetUnitPrice: 0.95, minDropPercent: 10 },
      { supabase: mockSupabase },
    );

    expect(ops).toEqual(['insert', 'update']);
  });
});

describe('Route Handlers protegidos (/api/groups, /api/exclusions, /api/watchlists)', () => {
  const originalUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const originalKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  beforeEach(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-test-key';
    vi.mocked(getOptionalUser).mockReset();
  });

  it('devuelven HTTP 401 con loginUrl cuando el usuario es anónimo', async () => {
    vi.mocked(getOptionalUser).mockResolvedValue(null);

    const resGroups = await groupsGet(
      new Request('http://localhost:3000/api/groups?cp=28010'),
    );
    expect(resGroups.status).toBe(401);
    expect(resGroups.headers.get('cache-control')).toBe('no-store');
    expect((await resGroups.json()) as { loginUrl: string }).toMatchObject({
      loginUrl: '/login?next=/grupos',
    });

    const resExcl = await exclusionsPost(
      new Request('http://localhost:3000/api/exclusions', {
        method: 'POST',
        body: JSON.stringify({ productId: PROD_A }),
      }),
    );
    expect(resExcl.status).toBe(401);
    expect((await resExcl.json()) as { loginUrl: string }).toMatchObject({
      loginUrl: '/login?next=/',
    });

    const resWatch = await watchlistsPost(
      new Request('http://localhost:3000/api/watchlists', {
        method: 'POST',
        body: JSON.stringify({ productId: PROD_A }),
      }),
    );
    expect(resWatch.status).toBe(401);
    expect((await resWatch.json()) as { loginUrl: string }).toMatchObject({
      loginUrl: '/login?next=/',
    });

    process.env.NEXT_PUBLIC_SUPABASE_URL = originalUrl;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = originalKey;
  });

  it('devuelve HTTP 400 ante JSON malformado o código postal inválido', async () => {
    vi.mocked(getOptionalUser).mockResolvedValue({
      id: USER_ID,
      email: 'test@example.com',
    } as never);

    const badCp = await groupsGet(
      new Request('http://localhost:3000/api/groups?cp=abc'),
    );
    expect(badCp.status).toBe(400);

    const badJson = await groupsPost(
      new Request('http://localhost:3000/api/groups', {
        method: 'POST',
        body: '{invalid-json',
      }),
    );
    expect(badJson.status).toBe(400);

    process.env.NEXT_PUBLIC_SUPABASE_URL = originalUrl;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = originalKey;
  });
});

describe('computeSubstituteProteinSection (€/100 g de proteína)', () => {
  it('unifica sustitutos en kg y L ordenados por €/100 g de proteína y separa ítems sin proteína', () => {
    const pastaItem = makeEnrichedItem({
      itemId: 'i-pasta',
      productId: PROD_A,
      rawName: 'Pasta Garofalo 500 g',
      currentPrice: 1.75,
      currentUnitPrice: 3.5, // 14 g prot -> 2.50 €/100g prot
      unitType: 'kg',
      nutrition: {
        ean: '8000139910289',
        origin: 'direct',
        nutriscoreGrade: 'a',
        novaGroup: 1,
        allergens: ['en:gluten'],
        dietLabels: ['en:vegan'],
        energyKcal100g: 351,
        proteins100g: 14,
        sugars100g: 3,
        salt100g: 0,
        ingredientsText: 'Sémola de trigo',
        hasAllergenEvidence: true,
      },
    });

    const milkItem = makeEnrichedItem({
      itemId: 'i-leche',
      productId: PROD_B,
      rawName: 'Leche Entera 1 L',
      currentPrice: 0.93,
      currentUnitPrice: 0.93, // 3.1 g prot -> 3.00 €/100g prot
      unitType: 'l',
      nutrition: {
        ean: '8414807514202',
        origin: 'canonical',
        nutriscoreGrade: 'c',
        novaGroup: 1,
        allergens: ['en:milk'],
        dietLabels: ['en:vegetarian'],
        energyKcal100g: 63,
        proteins100g: 3.1,
        sugars100g: 4.6,
        salt100g: 0.13,
        ingredientsText: 'Leche entera',
        hasAllergenEvidence: true,
      },
    });

    const tunaExcluded = makeEnrichedItem({
      itemId: 'i-atun-excl',
      productId: PROD_C,
      rawName: 'Atún descartado',
      currentPrice: 1.0,
      currentUnitPrice: 5.0, // 25 g prot -> 2.00 €/100g prot (pero descartado)
      unitType: 'kg',
      nutrition: {
        ean: '8410967002214',
        origin: 'direct',
        nutriscoreGrade: 'a',
        novaGroup: 3,
        allergens: ['en:fish'],
        dietLabels: [],
        energyKcal100g: 99,
        proteins100g: 25,
        sugars100g: 0,
        salt100g: 0.9,
        ingredientsText: 'Atún',
        hasAllergenEvidence: true,
      },
      eligibility: evaluateSubstituteEligibility({
        isExcluded: true,
        maxPackSize: null,
        netQuantity: 0.2,
        qualityTier: 2,
        maxAcceptableUnitPrice: null,
        currentPrice: 1.0,
        currentUnitPrice: 5.0,
        isRecentDrop: false,
        is30dLow: false,
      }),
    });

    const eggsUnits = makeEnrichedItem({
      itemId: 'i-huevos',
      productId: PROD_D,
      rawName: 'Huevos 12 ud',
      currentPrice: 2.4,
      currentUnitPrice: 0.2,
      unitType: 'ud',
      nutrition: {
        ean: '8400000000001',
        origin: 'direct',
        nutriscoreGrade: 'a',
        novaGroup: 1,
        allergens: ['en:eggs'],
        dietLabels: [],
        energyKcal100g: 155,
        proteins100g: 13,
        sugars100g: 1,
        salt100g: 0.3,
        ingredientsText: 'Huevos',
        hasAllergenEvidence: true,
      },
    });

    const allResult = computeSubstituteProteinSection([
      milkItem,
      pastaItem,
      tunaExcluded,
      eggsUnits,
    ]);

    expect(allResult.itemsWithoutProtein.map((i) => i.itemId)).toEqual([
      'i-huevos',
    ]);
    expect(allResult.proteinSection).not.toBeNull();
    expect(allResult.proteinSection?.bars.map((b) => b.item.itemId)).toEqual([
      'i-atun-excl',
      'i-pasta',
      'i-leche',
    ]);
    expect(allResult.proteinSection?.bestEligibleItemId).toBe('i-pasta');
    expect(allResult.proteinSection?.bestEligibleProteinPrice).toBe(2.5);
    expect(allResult.proteinSection?.eligibleCount).toBe(2);

    const onlyEligible = computeSubstituteProteinSection(
      [milkItem, pastaItem, tunaExcluded, eggsUnits],
      { includeIneligible: false },
    );
    expect(onlyEligible.proteinSection?.bars.map((b) => b.item.itemId)).toEqual(
      ['i-pasta', 'i-leche'],
    );
    expect(onlyEligible.proteinSection?.bars[0]?.isBestEligible).toBe(true);
    expect(onlyEligible.proteinSection?.bars[0]?.savingsVsWorstPct).toBe(16.7);
  });
});
