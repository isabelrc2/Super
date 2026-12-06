import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { TypedSupabaseClient } from '../src/lib/supabase';
import { normalizeRawProduct } from './lib/ingest';
import {
  buildTolCatalogPageUrl,
  type TolCatalogResponse,
  type TolMenuNode,
} from './lib/tol-connector';
import {
  BM_BASE_URL,
  extractBmCategories,
  extractBmZoneFromShippingAreas,
  parseBmCliArgs,
  resolveBmZone,
  runBmSync,
  toRawBmProduct,
  type BmShippingAreaGroup,
  type FetchLike,
} from './sync-bm';

type BmSampleFixture = {
  shippingArea: BmShippingAreaGroup[];
  menu: TolMenuNode[];
  catalogPage: TolCatalogResponse;
};

const sampleFixture = JSON.parse(
  readFileSync(resolve('workers/fixtures/bm-sample.json'), 'utf8'),
) as BmSampleFixture;

describe('parseBmCliArgs y resolución de zona TOL BM', () => {
  it('usa CP 28010 por defecto y parsea --cp, --postal-code, --zone, --limit-categories, --dry-run y --force-prices', () => {
    expect(parseBmCliArgs([])).toEqual({
      postalCode: '28010',
      limitCategories: undefined,
      dryRun: false,
      forcePrices: false,
    });

    expect(
      parseBmCliArgs([
        '--postal-code=48001',
        '--zone=14982',
        '--limit-categories=4',
        '--dry-run',
        '--force-prices',
      ]),
    ).toEqual({
      postalCode: '48001',
      zone: '14982',
      limitCategories: 4,
      dryRun: true,
      forcePrices: true,
    });
  });

  it('rechaza código postal, zona o flags inválidos', () => {
    expect(() => parseBmCliArgs(['--cp=2801'])).toThrow(/Código postal inválido/);
    expect(() => parseBmCliArgs(['--zone=abc'])).toThrow(/Valor inválido para --zone/);
    expect(() => parseBmCliArgs(['--limit-categories=0'])).toThrow(/Valor inválido/);
    expect(() => parseBmCliArgs(['--unknown'])).toThrow(/Flag no reconocido/);
  });

  it('resuelve zone=14957 (BM GALILEO) para CP 28010 desde el fixture real shippingArea', async () => {
    expect(extractBmZoneFromShippingAreas(sampleFixture.shippingArea, '28010')).toBe(
      '14957',
    );

    const fetchMock: FetchLike = vi.fn(async (input) => {
      const url = String(input);
      expect(url).toContain('/shipping/area?shippingMethod=D,X&showDisableStore=false&zipCode=28010');
      return new Response(JSON.stringify(sampleFixture.shippingArea), { status: 200 });
    });

    const zone = await resolveBmZone('28010', {
      fetchFn: fetchMock,
      sleepFn: async () => {},
      logger: { log: vi.fn(), warn: vi.fn() },
    });
    expect(zone).toBe('14957');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Override explícito evita llamada HTTP
    const overrideZone = await resolveBmZone('28010', {
      zone: '14959',
      fetchFn: fetchMock,
    });
    expect(overrideZone).toBe('14959');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('extractBmCategories (fixture real bm-sample.json)', () => {
  it('excluye la raíz 99999 (Hoy en oferta) y la subcategoría 1486 (Bazar bajo Cuidado del hogar)', () => {
    const categories = extractBmCategories(sampleFixture.menu);

    // 3 Frescos + 3 Alimentación + 4 Cuidado del hogar (sin 1486 Bazar) = 10
    expect(categories).toHaveLength(10);
    expect(categories.some((c) => c.id === 1486 || c.name === 'Bazar')).toBe(false);
    expect(categories.some((c) => c.rootName === 'Hoy en oferta')).toBe(false);
    expect(categories[0]).toEqual({
      id: 2148,
      name: 'Carnicería',
      rootName: 'Frescos',
      categoryPath: 'Frescos > Carnicería',
    });

    expect(extractBmCategories(sampleFixture.menu, 2)).toHaveLength(2);
    expect(buildTolCatalogPageUrl(BM_BASE_URL, 2055, 100, 100)).toBe(
      'https://www.online.bmsupermercados.es/api/rest/V1.0/catalog/product?limit=100&offset=100&categories=2055&showRecommendations=false',
    );
  });
});

describe('toRawBmProduct (fixture real bm-sample.json)', () => {
  it('mapea EANs limpios, prioriza OFFER_PRICE, detecta promos 2ª al 70%/50%, ajusta carnicería al peso y usa fallback sin unitPriceUnitType', () => {
    const products = sampleFixture.catalogPage.products ?? [];
    expect(products.length).toBeGreaterThanOrEqual(7);

    const mapped = products.map((p) =>
      toRawBmProduct(p, 'Alimentación > Lácteos y huevos', '28010'),
    );
    expect(mapped.every((p) => p !== null)).toBe(true);

    for (const item of mapped) {
      expect(item?.supermarketSlug).toBe('bm');
      expect(item?.ean).toMatch(/^\d{8,14}$/);
      expect(item?.price).toBeGreaterThan(0);

      const normalized = normalizeRawProduct(item!);
      expect(normalized).not.toBeNull();
      expect(normalized?.unit_price).toBeGreaterThan(0);
      expect(['kg', 'l', 'ud']).toContain(normalized?.unit_type);
    }

    // 1. OFFER_PRICE prioritario sobre PRICE + validUntil real
    const offerItem = mapped.find((p) => p?.externalId === '4975')!;
    expect(offerItem).toMatchObject({
      price: 1.75,
      referencePrice: 1.75,
      promoType: 'pack_discount',
      promoMinUnits: 1,
      validUntil: '2026-12-15T22:59:59.000Z',
    });

    // 2. Promo 2ª al 70% y 2ª al 50%
    const promo70 = mapped.find((p) => p?.externalId === '49991')!;
    expect(promo70).toMatchObject({
      promoType: '2nd_70_pct',
      promoMinUnits: 2,
    });
    const promo50 = mapped.find((p) => p?.externalId === '23492')!;
    expect(promo50).toMatchObject({
      promoType: '2nd_50_pct',
      promoMinUnits: 2,
    });

    // 3. Carnicería al peso (productType=2, 150 g aprox, intervalUnit=0.15):
    //    envase escalado a 3.03 € (20.20 * 0.15) manteniendo unit_price oficial 20.20 €/kg
    const beef = mapped.find((p) => p?.externalId === '30476')!;
    expect(beef.price).toBe(3.03);
    expect(beef.referencePrice).toBe(20.2);
    const beefNorm = normalizeRawProduct(beef)!;
    expect(beefNorm.net_quantity).toBe(0.15);
    expect(beefNorm.unit_type).toBe('kg');
    expect(beefNorm.unit_price).toBe(20.2);

    // 4. Fallback por nombre cuando unitPriceUnitType viene en blanco y centUnitAmount=0
    const chickpea = mapped.find((p) => p?.externalId === '2611')!;
    const chickpeaNorm = normalizeRawProduct(chickpea)!;
    expect(chickpeaNorm.net_quantity).toBe(1);
    expect(chickpeaNorm.unit_type).toBe('kg');
    expect(chickpeaNorm.unit_price).toBe(4.15);
  });

  it('detecta precios de fidelidad Cuenta BM / Tarjeta BM en ofertas TOL', () => {
    const clubItem = toRawBmProduct(
      {
        code: '91001',
        ean: '8410000910018',
        productType: 1,
        productData: {
          description: 'Aceite de Oliva Virgen Extra 1 l',
          brand: { name: 'BM' },
        },
        priceData: {
          prices: [
            {
              id: 'PRICE',
              value: { centAmount: 7.95, centUnitAmount: 7.95 },
            },
          ],
          unitPriceUnitType: 'LITRO',
        },
        offers: [
          {
            shortDescription: 'Precio exclusivo Cuenta BM',
            amount: 6.75,
            to: '2026-12-31T22:59:59.000Z',
          },
        ],
      },
      'Alimentación > Aceites',
      '28010',
    );

    expect(clubItem).toMatchObject({
      supermarketSlug: 'bm',
      price: 7.95,
      loyaltyPrice: 6.75,
      validUntil: '2026-12-31T22:59:59.000Z',
    });
  });
});

describe('runBmSync (flujo completo con fixture local y mocks)', () => {
  it('resuelve zona 14957, pagina con limit/offset, reintenta HTTP 429, deduplica y persiste vía ingest.ts', async () => {
    const allItems = sampleFixture.catalogPage.products ?? [];
    const page1 = allItems.slice(0, 4);
    const page2 = [allItems[0]!, ...allItems.slice(4, 7)];

    let offset2Attempts = 0;
    const fetchMock: FetchLike = vi.fn(async (input) => {
      const url = String(input);
      if (url.includes('/shipping/area')) {
        return new Response(JSON.stringify(sampleFixture.shippingArea), { status: 200 });
      }
      if (url.includes('/shopping/category/menu')) {
        return new Response(JSON.stringify(sampleFixture.menu), { status: 200 });
      }
      if (url.includes('offset=0')) {
        return new Response(
          JSON.stringify({
            totalCount: 7,
            hasMore: true,
            products: page1,
          }),
          { status: 200 },
        );
      }
      offset2Attempts += 1;
      if (offset2Attempts === 1) {
        return new Response('Too Many Requests', { status: 429 });
      }
      return new Response(
        JSON.stringify({
          totalCount: 7,
          hasMore: false,
          products: page2,
        }),
        { status: 200 },
      );
    });

    const sleepCalls: number[] = [];
    const syncRunUpdates: Array<{ status?: string; products_upserted?: number }> = [];

    const supabaseStub = {
      from: (table: string) => {
        if (table === 'sync_runs') {
          return {
            insert: () => ({
              select: () => ({
                single: async () => ({
                  data: { id: 'run-bm-1' },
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
                single: async () => ({ data: { id: 'sup-bm' }, error: null }),
              }),
            }),
          };
        }
        if (table === 'store_zones') {
          return {
            upsert: () => ({
              select: () => ({
                single: async () => ({
                  data: { id: 'zone-bm-28010' },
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

    const summary = await runBmSync(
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

    expect(summary.zone).toBe('14957');
    expect(offset2Attempts).toBe(2);
    expect(summary.categoriesRequested).toBe(1);
    expect(summary.pagesFetched).toBe(2);
    expect(summary.productsFetched).toBe(8);
    // 8 leídos con 1 repetido entre páginas -> 7 únicos
    expect(summary.productsMapped).toBe(7);
    expect(summary.ingest).toMatchObject({
      syncRunId: 'run-bm-1',
      status: 'ok',
      productsUpserted: 7,
      pricesInserted: 7,
    });
    expect(syncRunUpdates[0]).toMatchObject({
      status: 'ok',
      products_upserted: 7,
    });
    expect(sleepCalls[0]).toBeGreaterThanOrEqual(300);
    expect(sleepCalls[0]).toBeLessThanOrEqual(500);
    expect(sleepCalls[2]).toBeGreaterThanOrEqual(1000);
  });

  it('registra status error en sync_runs si falla la resolución inicial de zona (HTTP 403)', async () => {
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
                    data: { id: 'run-bm-403' },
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
      runBmSync(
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
      supermarket_slug: 'bm',
      status: 'error',
      error_message: expect.stringContaining('HTTP 403'),
    });
  });
});
