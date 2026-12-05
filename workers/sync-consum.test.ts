import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { TypedSupabaseClient } from '../src/lib/supabase';
import { normalizeRawProduct } from './lib/ingest';
import {
  buildTolCatalogPageUrl,
  randomTolDelayMs,
  type TolCatalogResponse,
  type TolMenuNode,
} from './lib/tol-connector';
import {
  extractConsumCategories,
  parseConsumCliArgs,
  runConsumSync,
  toRawConsumProduct,
  type FetchLike,
} from './sync-consum';

type ConsumSampleFixture = {
  menu: TolMenuNode[];
  catalogPage: TolCatalogResponse;
};

const sampleFixture = JSON.parse(
  readFileSync(resolve('workers/fixtures/consum-sample.json'), 'utf8'),
) as ConsumSampleFixture;

describe('parseConsumCliArgs y randomTolDelayMs', () => {
  it('usa CP 28010 por defecto y parsea --cp, --limit-categories, --dry-run y --force-prices', () => {
    expect(parseConsumCliArgs([])).toEqual({
      postalCode: '28010',
      limitCategories: undefined,
      dryRun: false,
      forcePrices: false,
    });

    expect(
      parseConsumCliArgs([
        '--cp=46001',
        '--limit-categories=3',
        '--dry-run',
        '--force-prices',
      ]),
    ).toEqual({
      postalCode: '46001',
      limitCategories: 3,
      dryRun: true,
      forcePrices: true,
    });
  });

  it('rechaza código postal o flags inválidos', () => {
    expect(() => parseConsumCliArgs(['--cp=123'])).toThrow(/Código postal inválido/);
    expect(() => parseConsumCliArgs(['--limit-categories=-1'])).toThrow(/Valor inválido/);
    expect(() => parseConsumCliArgs(['--unknown'])).toThrow(/Flag no reconocido/);
  });

  it('acota el jitter TOL en [300, 500] ms', () => {
    expect(randomTolDelayMs(300, 500, () => 0)).toBe(300);
    expect(randomTolDelayMs(300, 500, () => 0.9999)).toBe(500);
  });
});

describe('extractConsumCategories (fixture real consum-sample.json)', () => {
  it('excluye 1486 (Bazar) y 99999 (Ahora más barato) y extrae subcategorías de nivel 2', () => {
    const categories = extractConsumCategories(sampleFixture.menu);

    expect(categories).toHaveLength(6);
    expect(categories.some((c) => c.rootName === 'Bazar')).toBe(false);
    expect(categories.some((c) => c.rootName === 'Ahora más barato')).toBe(false);
    expect(categories[0]).toEqual({
      id: 5298,
      name: 'Turrones y Dulces',
      rootName: 'Despensa',
      categoryPath: 'Despensa > Turrones y Dulces',
    });

    expect(extractConsumCategories(sampleFixture.menu, 2)).toHaveLength(2);
    expect(
      buildTolCatalogPageUrl(
        'https://tienda.consum.es/api/rest/V1.0',
        5298,
        100,
        100,
      ),
    ).toBe(
      'https://tienda.consum.es/api/rest/V1.0/catalog/product?limit=100&offset=100&categories=5298&showRecommendations=false',
    );
  });
});

describe('toRawConsumProduct (fixture real consum-sample.json)', () => {
  it('mapea productos reales con EAN limpio de 13 dígitos, prioriza OFFER_PRICE sobre PRICE y normaliza unidades', () => {
    const products = sampleFixture.catalogPage.products ?? [];
    expect(products.length).toBeGreaterThanOrEqual(6);

    const mapped = products.map((p) =>
      toRawConsumProduct(p, 'Despensa > Turrones y Dulces', '28010'),
    );
    expect(mapped.every((p) => p !== null)).toBe(true);

    // Todos los productos del fixture real de Consum traen EAN numérico válido (8-14 dígitos)
    for (const item of mapped) {
      expect(item?.supermarketSlug).toBe('consum');
      expect(item?.ean).toMatch(/^\d{8,14}$/);
      expect(item?.price).toBeGreaterThan(0);

      const normalized = normalizeRawProduct(item!);
      expect(normalized).not.toBeNull();
      expect(normalized?.unit_price).toBeGreaterThan(0);
      expect(['kg', 'l', 'ud']).toContain(normalized?.unit_type);
    }

    // Verificar prioridad de OFFER_PRICE sobre PRICE
    const offerSource = products.find((p) =>
      (p.priceData?.prices ?? []).some((pr) => pr.id === 'OFFER_PRICE'),
    );
    expect(offerSource).toBeDefined();
    const offerPriceEntry = offerSource!.priceData!.prices!.find(
      (pr) => pr.id === 'OFFER_PRICE',
    )!;
    const mappedOffer = toRawConsumProduct(
      offerSource!,
      'Despensa > Ofertas',
      '28010',
    )!;
    expect(mappedOffer.price).toBe(Number(offerPriceEntry.value!.centAmount));
    expect(mappedOffer.referencePrice).toBe(
      Number(offerPriceEntry.value!.centUnitAmount),
    );
    expect(mappedOffer.promoType).toBe('pack_discount');
    expect(mappedOffer.promoMinUnits).toBe(1);
    expect(mappedOffer.validUntil).toBe('2026-12-16T22:59:00.000Z');
  });

  it('detecta promociones multi-unidad (3x2) y precios fidelidad Mundo Consum en ofertas TOL', () => {
    const promoItem = toRawConsumProduct(
      {
        code: '90001',
        ean: '8410000900011',
        productData: {
          description: 'Leche Semidesnatada 1 L',
          brand: { name: 'Consum' },
        },
        priceData: {
          prices: [
            {
              id: 'PRICE',
              value: { centAmount: 0.95, centUnitAmount: 0.95 },
            },
          ],
          unitPriceUnitType: '1 L',
        },
        offers: [
          {
            shortDescription: 'Promoción 3x2',
            to: '2026-12-31T22:59:00.000Z',
          },
        ],
      },
      'Lácteos',
      '28010',
    );
    expect(promoItem).toMatchObject({
      price: 0.95,
      promoType: '3x2',
      promoMinUnits: 3,
      validUntil: '2026-12-31T22:59:00.000Z',
    });

    const clubItem = toRawConsumProduct(
      {
        code: '90002',
        ean: '8410000900028',
        productData: {
          description: 'Aceite de Oliva 1 L',
          brand: { name: 'Consum' },
        },
        priceData: {
          prices: [
            {
              id: 'PRICE',
              value: { centAmount: 7.5, centUnitAmount: 7.5 },
            },
          ],
          unitPriceUnitType: '1 L',
        },
        offers: [
          {
            shortDescription: 'Precio Mundo Consum socios',
            amount: 6.45,
          },
        ],
      },
      'Aceites',
      '28010',
    );
    expect(clubItem).toMatchObject({
      price: 7.5,
      loyaltyPrice: 6.45,
    });
  });
});

describe('runConsumSync (flujo completo con fixture local y mocks)', () => {
  it('pagina con limit/offset, reintenta HTTP 429, deduplica por externalId y persiste vía ingest.ts', async () => {
    const allItems = sampleFixture.catalogPage.products ?? [];
    const page1 = allItems.slice(0, 3);
    const page2 = [allItems[0]!, ...allItems.slice(3, 5)];

    let offset2Attempts = 0;
    const fetchMock: FetchLike = vi.fn(async (input) => {
      const url = String(input);
      if (url.includes('/shopping/category/menu')) {
        return new Response(JSON.stringify(sampleFixture.menu), { status: 200 });
      }
      if (url.includes('offset=0')) {
        return new Response(
          JSON.stringify({
            totalCount: 5,
            hasMore: true,
            products: page1,
          }),
          { status: 200 },
        );
      }
      offset2Attempts += 1;
      if (offset2Attempts === 1) {
        return new Response('rate limit', { status: 429 });
      }
      return new Response(
        JSON.stringify({
          totalCount: 5,
          hasMore: false,
          products: page2,
        }),
        { status: 200 },
      );
    });

    const sleepCalls: number[] = [];
    const syncRunUpdates: Array<{ status?: string; products_upserted?: number }> =
      [];

    const supabaseStub = {
      from: (table: string) => {
        if (table === 'sync_runs') {
          return {
            insert: () => ({
              select: () => ({
                single: async () => ({
                  data: { id: 'run-consum-1' },
                  error: null,
                }),
              }),
            }),
            update: (patch: { status?: string; products_upserted?: number }) => ({
              eq: async () => {
                syncRunUpdates.push(patch);
                return { error: null };
              },
            }),
          };
        }
        if (table === 'supermarkets') {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({ data: { id: 'sup-consum' }, error: null }),
              }),
            }),
          };
        }
        if (table === 'store_zones') {
          return {
            upsert: () => ({
              select: () => ({
                single: async () => ({
                  data: { id: 'zone-consum-28010' },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'supermarket_products') {
          return {
            upsert: (rows: Array<{ external_sku: string }>) => ({
              select: async () => ({
                data: rows.map((r) => ({
                  id: `prod-${r.external_sku}`,
                  external_sku: r.external_sku,
                })),
                error: null,
              }),
            }),
          };
        }
        if (table === 'price_records') {
          return {
            select: () => ({
              eq: () => ({
                in: () => ({
                  gte: () => ({
                    order: async () => ({ data: [], error: null }),
                  }),
                }),
              }),
            }),
            insert: async () => ({ error: null }),
          };
        }
        throw new Error(`Tabla no esperada: ${table}`);
      },
    } as unknown as TypedSupabaseClient;

    const summary = await runConsumSync(
      {
        postalCode: '28010',
        limitCategories: 1,
        dryRun: false,
        forcePrices: false,
      },
      {
        fetchFn: fetchMock,
        sleepFn: async (ms) => {
          sleepCalls.push(ms);
        },
        supabase: supabaseStub,
        logger: { log: vi.fn(), warn: vi.fn() },
        randomFn: () => 0.5,
      },
    );

    expect(offset2Attempts).toBe(2);
    expect(summary.categoriesRequested).toBe(1);
    expect(summary.pagesFetched).toBe(2);
    expect(summary.productsFetched).toBe(6);
    // 6 leídos con 1 repetido entre páginas -> 5 únicos
    expect(summary.productsMapped).toBe(5);
    expect(summary.rawProducts).toHaveLength(5);
    expect(summary.ingest).toMatchObject({
      syncRunId: 'run-consum-1',
      status: 'ok',
      productsUpserted: 5,
      pricesInserted: 5,
    });
    expect(syncRunUpdates[0]).toMatchObject({
      status: 'ok',
      products_upserted: 5,
    });
    expect(sleepCalls[0]).toBeGreaterThanOrEqual(300);
    expect(sleepCalls[0]).toBeLessThanOrEqual(500);
    expect(sleepCalls[1]).toBeGreaterThanOrEqual(300);
    expect(sleepCalls[1]).toBeLessThanOrEqual(500);
    expect(sleepCalls[2]).toBeGreaterThanOrEqual(1000);
  });

  it('registra status error en sync_runs si falla la descarga inicial del menú TOL (HTTP 403)', async () => {
    const fetchMock: FetchLike = vi.fn(async () => {
      return new Response('Forbidden', { status: 403 });
    });

    const failedInserts: Array<{
      supermarket_slug?: string;
      status?: string;
      error_message?: string | null;
    }> = [];

    const supabaseStub = {
      from: (table: string) => {
        if (table === 'sync_runs') {
          return {
            insert: (row: {
              supermarket_slug?: string;
              status?: string;
              error_message?: string | null;
            }) => {
              failedInserts.push(row);
              return {
                select: () => ({
                  single: async () => ({
                    data: { id: 'run-consum-403' },
                    error: null,
                  }),
                }),
              };
            },
          };
        }
        throw new Error(`Tabla no esperada: ${table}`);
      },
    } as unknown as TypedSupabaseClient;

    await expect(
      runConsumSync(
        {
          postalCode: '28010',
          limitCategories: 1,
          dryRun: false,
          forcePrices: false,
        },
        {
          fetchFn: fetchMock,
          sleepFn: async () => {},
          supabase: supabaseStub,
          logger: { log: vi.fn(), warn: vi.fn() },
          randomFn: () => 0,
        },
      ),
    ).rejects.toThrow(/HTTP 403/);

    expect(failedInserts).toHaveLength(1);
    expect(failedInserts[0]).toMatchObject({
      supermarket_slug: 'consum',
      status: 'error',
      error_message: expect.stringContaining('HTTP 403'),
    });
  });
});
