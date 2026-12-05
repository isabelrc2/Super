import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type {
  ProductNutritionInsert,
  TypedSupabaseClient,
} from '../src/lib/supabase';
import {
  buildEmptyNutritionRow,
  enrichMissingNutrition,
  normalizeOpenFoodFactsProduct,
  parseCliArgs,
  selectMissingEans,
  type OpenFoodFactsSearchResponse,
} from './enrich-nutrition';

const fixturePath = resolve(
  process.cwd(),
  'workers/fixtures/openfoodfacts-sample.json',
);
const fixturePayload = JSON.parse(
  readFileSync(fixturePath, 'utf-8'),
) as OpenFoodFactsSearchResponse;

const FIXED_NOW = new Date('2026-12-05T19:30:00.000Z');
const FIXED_ISO = FIXED_NOW.toISOString();

describe('normalizeOpenFoodFactsProduct (fixture real sin red)', () => {
  it('normaliza pasta Garofalo (Nutri-Score, NOVA, alérgenos, dietas, macros y texto limpio)', () => {
    const raw = fixturePayload.products!.find(
      (p) => p.code === '8000139910289',
    )!;
    const row = normalizeOpenFoodFactsProduct(raw, '8000139910289', FIXED_ISO);

    expect(row).toEqual({
      ean: '8000139910289',
      nutriscore_grade: 'a',
      nova_group: 1,
      allergens: ['en:gluten'],
      diet_labels: ['en:palm-oil-free', 'en:vegan', 'en:vegetarian'],
      energy_kcal_100g: 351,
      proteins_100g: 14,
      sugars_100g: 3,
      salt_100g: 0,
      ingredients_text: 'Sémola de trigo duro.',
      fetched_at: FIXED_ISO,
    });
  });

  it('mapea en:no-gluten -> en:gluten-free y respeta en:non-vegan en lácteo Activia', () => {
    const raw = fixturePayload.products!.find(
      (p) => p.code === '8410500003654',
    )!;
    const row = normalizeOpenFoodFactsProduct(raw, '8410500003654', FIXED_ISO);

    expect(row.nutriscore_grade).toBe('a');
    expect(row.nova_group).toBe(4);
    expect(row.allergens).toEqual(['en:milk']);
    expect(row.diet_labels).toEqual([
      'en:gluten-free',
      'en:no-added-sugar',
      'en:palm-oil-free',
    ]);
    expect(row.energy_kcal_100g).toBe(46.67);
    expect(row.proteins_100g).toBe(4.42);
    expect(row.sugars_100g).toBe(6.67);
    expect(row.salt_100g).toBe(0.13);
    expect(row.ingredients_text).not.toContain('_');
  });

  it('sanea datos sucios de crowd-sourcing (nova fuera de rango, proteínas >100, conflicto gluten/no-gluten y kJ->kcal)', () => {
    const raw = fixturePayload.products!.find(
      (p) => p.code === '0012345678905',
    )!;
    const row = normalizeOpenFoodFactsProduct(raw, '012345678905', FIXED_ISO);

    expect(row.ean).toBe('012345678905');
    expect(row.nutriscore_grade).toBeNull();
    expect(row.nova_group).toBeNull();
    expect(row.allergens).toEqual(['en:gluten', 'en:soybeans']);
    // en:gluten está en allergens -> bloquea en:gluten-free; en:non-vegan bloquea en:vegan; en:palm-oil bloquea palm-oil-free
    expect(row.diet_labels).toEqual(['en:lactose-free', 'en:organic']);
    // energy-kcal_100g = -10 inválido -> convierte 1255.2 kJ / 4.184 = 300 kcal
    expect(row.energy_kcal_100g).toBe(300);
    // proteins_100g = 180 (>100) -> null
    expect(row.proteins_100g).toBeNull();
    expect(row.sugars_100g).toBe(12.35);
    expect(row.salt_100g).toBe(1.25);
    expect(row.ingredients_text).toBe('Harina de trigo y soja ecológica.');
  });

  it('normaliza producto no alimentario sin nutriments ni Nutri-Score válido', () => {
    const raw = fixturePayload.products!.find(
      (p) => p.code === '8410436322980',
    )!;
    const row = normalizeOpenFoodFactsProduct(raw, '8410436322980', FIXED_ISO);

    expect(row).toEqual(buildEmptyNutritionRow('8410436322980', FIXED_ISO));
  });
});

describe('selectMissingEans y parseCliArgs', () => {
  it('excluye EANs ya existentes en product_nutrition y prioriza canonical_products', () => {
    const missing = selectMissingEans({
      canonicalEans: ['8414807514202', '8000139910289'],
      productEans: [
        { ean: '9999999999999', hasCanonical: false },
        { ean: '8410967002214', hasCanonical: true },
        { ean: '123', hasCanonical: true }, // inválido
      ],
      existingNutritionEans: new Set(['8000139910289']),
    });

    expect(missing).toEqual([
      '8410967002214',
      '8414807514202',
      '9999999999999',
    ]);
  });

  it('parsea argumentos CLI de límite, batch-size, ean, retry-empty y dry-run', () => {
    expect(
      parseCliArgs([
        '--limit=250',
        '--batch-size=40',
        '--ean=8000139910289,8414807514202',
        '--retry-empty',
        '--dry-run',
      ]),
    ).toEqual({
      limit: 250,
      batchSize: 40,
      dryRun: true,
      retryEmpty: true,
      explicitEans: ['8000139910289', '8414807514202'],
    });
  });
});

describe('enrichMissingNutrition (flujo completo determinista sin red)', () => {
  function createMockSupabase(params: {
    existingNutrition: string[];
    canonicalEans: string[];
    productEans: Array<{ ean_barcode: string; canonical_product_id: string | null }>;
  }) {
    const upsertedBatches: ProductNutritionInsert[][] = [];

    const supabase = {
      from: (table: string) => {
        if (table === 'product_nutrition') {
          return {
            select: () => ({
              range: async (from: number, to: number) => ({
                data: params.existingNutrition
                  .slice(from, to + 1)
                  .map((ean) => ({ ean })),
                error: null,
              }),
            }),
            upsert: async (rows: ProductNutritionInsert[]) => {
              upsertedBatches.push(rows);
              return { error: null };
            },
          };
        }
        if (table === 'canonical_products') {
          return {
            select: () => ({
              not: () => ({
                range: async (from: number, to: number) => ({
                  data: params.canonicalEans
                    .slice(from, to + 1)
                    .map((ean) => ({ ean })),
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'supermarket_products') {
          return {
            select: () => ({
              not: () => ({
                range: async (from: number, to: number) => ({
                  data: params.productEans.slice(from, to + 1),
                  error: null,
                }),
              }),
            }),
          };
        }
        throw new Error(`Tabla inesperada: ${table}`);
      },
    } as unknown as TypedSupabaseClient;

    return { supabase, upsertedBatches };
  }

  it('consulta solo EANs ausentes, empareja UPC-A 12 con EAN-13 y guarda caché negativa para ausentes en OFF', async () => {
    const { supabase, upsertedBatches } = createMockSupabase({
      existingNutrition: ['8414807514202'], // Ya en caché -> NO debe consultarse
      canonicalEans: ['8000139910289', '8414807514202', '012345678905'],
      productEans: [
        { ean_barcode: '8411090617306', canonical_product_id: null }, // Ausente en OFF -> caché negativa
      ],
    });

    const fetchFn = vi.fn(async () => {
      return new Response(JSON.stringify(fixturePayload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    const sleepFn = vi.fn(async () => undefined);

    const result = await enrichMissingNutrition({
      supabase,
      fetchFn: fetchFn as unknown as typeof fetch,
      sleepFn,
      now: FIXED_NOW,
      batchSize: 50,
      jitterMinMs: 0,
      jitterMaxMs: 0,
    });

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const calledUrl = String((fetchFn.mock.calls[0] as unknown[])[0]);
    expect(calledUrl).not.toContain('8414807514202');
    expect(calledUrl).toContain('8000139910289');
    expect(calledUrl).toContain('012345678905');
    expect(calledUrl).toContain('8411090617306');

    expect(result.pendingAttempted).toBe(3);
    expect(result.enrichedFound).toBe(2);
    expect(result.negativeCached).toBe(1);
    expect(result.rowsUpserted).toBe(3);
    expect(result.batchesFailed).toBe(0);

    const flatUpserted = upsertedBatches.flat();
    expect(flatUpserted.find((r) => r.ean === '8000139910289')?.proteins_100g).toBe(14);
    expect(flatUpserted.find((r) => r.ean === '012345678905')?.allergens).toEqual([
      'en:gluten',
      'en:soybeans',
    ]);
    expect(flatUpserted.find((r) => r.ean === '8411090617306')).toEqual(
      buildEmptyNutritionRow('8411090617306', FIXED_ISO),
    );
  });

  it('NO inserta caché negativa si Open Food Facts responde HTTP 503', async () => {
    const { supabase, upsertedBatches } = createMockSupabase({
      existingNutrition: [],
      canonicalEans: ['8000139910289'],
      productEans: [],
    });

    const fetchFn = vi.fn(async () => new Response('Unavailable', { status: 503 }));
    const sleepFn = vi.fn(async () => undefined);
    const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };

    const result = await enrichMissingNutrition({
      supabase,
      fetchFn: fetchFn as unknown as typeof fetch,
      sleepFn,
      logger,
      now: FIXED_NOW,
      jitterMinMs: 0,
      jitterMaxMs: 0,
    });

    expect(result.batchesAttempted).toBe(1);
    expect(result.batchesFailed).toBe(1);
    expect(result.rowsUpserted).toBe(0);
    expect(upsertedBatches).toHaveLength(0);
  });
});
