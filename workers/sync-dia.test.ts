import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { TypedSupabaseClient } from '../src/lib/supabase';
import { normalizeRawProduct } from './lib/ingest';
import {
  buildDiaCategoryPageUrl,
  extractDiaEan,
  extractDiaLeafCategories,
  parseDiaCliArgs,
  randomDiaDelayMs,
  runDiaSync,
  toRawDiaProduct,
  type DiaMenuResponse,
  type DiaPlpResponse,
  type FetchLike,
} from './sync-dia';

const categoriesFixture = JSON.parse(
  readFileSync(resolve('workers/fixtures/dia-categories.json'), 'utf8'),
) as DiaMenuResponse;

const productsFixture = JSON.parse(
  readFileSync(resolve('workers/fixtures/dia-products.json'), 'utf8'),
) as DiaPlpResponse;

describe('parseDiaCliArgs y randomDiaDelayMs', () => {
  it('usa CP 28010 por defecto y parsea --cp, --limit-categories, --dry-run y --force-prices', () => {
    expect(parseDiaCliArgs([])).toEqual({
      postalCode: '28010',
      limitCategories: undefined,
      dryRun: false,
      forcePrices: false,
    });

    expect(
      parseDiaCliArgs([
        '--cp=08001',
        '--limit-categories=2',
        '--dry-run',
        '--force-prices',
      ]),
    ).toEqual({
      postalCode: '08001',
      limitCategories: 2,
      dryRun: true,
      forcePrices: true,
    });
  });

  it('rechaza códigos postales o flags inválidos', () => {
    expect(() => parseDiaCliArgs(['--cp=2801'])).toThrow(/Código postal inválido/);
    expect(() => parseDiaCliArgs(['--limit-categories=0'])).toThrow(/Valor inválido/);
    expect(() => parseDiaCliArgs(['--unknown'])).toThrow(/Flag no reconocido/);
  });

  it('acota el jitter en [400, 700] ms', () => {
    expect(randomDiaDelayMs(400, 700, () => 0)).toBe(400);
    expect(randomDiaDelayMs(400, 700, () => 0.9999)).toBe(700);
  });
});

describe('extractDiaLeafCategories (fixture real dia-categories.json)', () => {
  it('excluye L124 (Navidad), L128 (Novedades) y los hijos autorreferenciales "Todo ..."', () => {
    const leaves = extractDiaLeafCategories(categoriesFixture);

    expect(leaves).toHaveLength(247);
    expect(leaves.some((c) => c.id === 'L124' || c.id === 'L128')).toBe(false);
    expect(leaves.some((c) => c.link.startsWith('/navidad/'))).toBe(false);
    expect(
      leaves.some((c) => c.link.startsWith('/novedades-y-recomendados/')),
    ).toBe(false);
    // Ningún "Todo frutas" (L105) ni "Todo quesos" (L101) debe aparecer como hoja
    expect(leaves.some((c) => c.name.toLowerCase().startsWith('todo '))).toBe(
      false,
    );
    expect(leaves.every((c) => c.id.startsWith('L2'))).toBe(true);
    expect(leaves[0]).toEqual({
      id: 'L2040',
      name: 'Frutas de temporada',
      parentName: 'Frutas',
      link: '/frutas/frutas-de-temporada/c/L2040',
      categoryPath: 'Frutas > Frutas de temporada',
    });
  });

  it('respeta --limit-categories y construye la URL paginada de plp-back/reduced', () => {
    const limited = extractDiaLeafCategories(categoriesFixture, 3);
    expect(limited).toHaveLength(3);
    expect(buildDiaCategoryPageUrl(limited[0]!, 2)).toBe(
      'https://www.dia.es/api/v1/plp-back/reduced/frutas/frutas-de-temporada/c/L2040?filters=categories:L2040:es&locale=es&navigation=L2040&page=2&seo=',
    );
  });
});

describe('toRawDiaProduct y extractDiaEan (fixture real dia-products.json)', () => {
  it('parsea y normaliza los 20 productos reales de plp_items con precios, marcas e imágenes absolutas', () => {
    const items = productsFixture.plp_items ?? [];
    expect(items).toHaveLength(20);

    const rawProducts = items.map((item) =>
      toRawDiaProduct(
        item,
        'Arroz, pastas y legumbres > Macarrones, espaguetis y pastas',
        '28010',
      ),
    );
    expect(rawProducts.every((p) => p !== null)).toBe(true);

    const first = rawProducts[0]!;
    expect(first).toEqual({
      supermarketSlug: 'dia',
      externalId: '50973',
      ean: null,
      name: 'Macarrones Dia Al Diante 1 Kg',
      brand: 'Dia Al Diante',
      price: 1.2,
      referencePrice: 1.2,
      referenceFormat: 'KILO',
      packSizeText: null,
      categoryPath:
        'Arroz, pastas y legumbres > Macarrones, espaguetis y pastas',
      imageUrl: 'https://www.dia.es/product_images/50973/50973_ISO_0_ES.jpg',
      productUrl:
        'https://www.dia.es/arroz-pastas-y-legumbres/macarrones-espaguetis-y-pastas-secas/p/50973',
      postalCode: '28010',
    });

    const normalizedFirst = normalizeRawProduct(first);
    expect(normalizedFirst).toMatchObject({
      external_sku: '50973',
      brand: 'Dia Al Diante',
      net_quantity: 1,
      unit_type: 'kg',
      price: 1.2,
      unit_price: 1.2,
    });

    // Producto promocional Club Dia (Barilla 500 g -> PVP regular 1.64 € / 3.28 €/kg, Club Dia 1.31 €)
    const barilla = rawProducts.find((p) => p?.externalId === '16567')!;
    expect(barilla.brand).toBe('Barilla');
    expect(barilla.price).toBe(1.64);
    expect(barilla.referencePrice).toBe(3.28);
    expect(barilla.loyaltyPrice).toBe(1.31);
    const normalizedBarilla = normalizeRawProduct(barilla);
    expect(normalizedBarilla).toMatchObject({
      net_quantity: 0.5,
      unit_type: 'kg',
      price: 1.64,
      unit_price: 3.28,
      loyalty_price: 1.31,
    });
  });

  it('mapea promociones multi-unidad (3x2, 2ª al 50%, 2ª al 70%) y descuento directo en Dia', () => {
    const promo3x2 = toRawDiaProduct(
      {
        sku_id: 'p-3x2',
        display_name: 'Galletas María Dia 800 g',
        prices: {
          price: 1.5,
          price_per_unit: 1.88,
          measure_unit: 'KILO',
          is_promo_price: true,
          is_club_price: false,
          strikethrough_price: 1.5,
        },
        promotions: [
          {
            description: 'LLEVA 3 PAGA 2 (3x2) EN GALLETAS',
            only_club_dia: false,
          },
        ],
      },
      'Desayuno',
      '28010',
    );
    expect(promo3x2).toMatchObject({
      price: 1.5,
      promoType: '3x2',
      promoMinUnits: 3,
    });

    const promo2nd50 = toRawDiaProduct(
      {
        sku_id: 'p-2nd50',
        display_name: 'Café molido 250 g',
        prices: {
          price: 3.2,
          price_per_unit: 12.8,
          measure_unit: 'KILO',
          is_promo_price: true,
          is_club_price: false,
        },
        promotions: [
          {
            description: '2ª unidad al 50% de descuento',
            only_club_dia: false,
          },
        ],
      },
      'Desayuno',
      '28010',
    );
    expect(promo2nd50).toMatchObject({
      promoType: '2nd_50_pct',
      promoMinUnits: 2,
    });

    const promo2nd70 = toRawDiaProduct(
      {
        sku_id: 'p-2nd70',
        display_name: 'Detergente líquido 2 L',
        prices: {
          price: 5.0,
          price_per_unit: 2.5,
          measure_unit: 'LITRO',
          is_promo_price: true,
          is_club_price: false,
        },
        promotions: [
          {
            short_description: '-70% en la 2ª unidad',
            only_club_dia: false,
          },
        ],
      },
      'Limpieza',
      '28010',
    );
    expect(promo2nd70).toMatchObject({
      promoType: '2nd_70_pct',
      promoMinUnits: 2,
    });

    const directPromo = toRawDiaProduct(
      {
        sku_id: 'p-direct',
        display_name: 'Aceite de oliva 1 L',
        prices: {
          price: 6.95,
          price_per_unit: 6.95,
          measure_unit: 'LITRO',
          is_promo_price: true,
          is_club_price: false,
          strikethrough_price: 7.95,
        },
      },
      'Aceites',
      '28010',
    );
    expect(directPromo).toMatchObject({
      price: 6.95,
      promoType: 'pack_discount',
      promoMinUnits: 1,
    });
    expect(directPromo?.loyaltyPrice).toBeUndefined();
  });

  it('extrae EAN de 8-14 dígitos si existe y devuelve null para SKUs cortos', () => {
    expect(extractDiaEan('8480017070081')).toBe('8480017070081');
    expect(
      extractDiaEan(null, '/product_images/8410000123456/foto.jpg'),
    ).toBe('8410000123456');
    expect(extractDiaEan('50973', '/product_images/50973/50973_ISO_0_ES.jpg')).toBeNull();
  });
});

describe('runDiaSync (flujo completo contra fixtures locales y mocks)', () => {
  it('pagina hasta total_pages, aplica jitter 400-700 ms, reintenta 429, deduplica y persiste vía ingest.ts', async () => {
    const page1Items = (productsFixture.plp_items ?? []).slice(0, 2);
    const page2Items = [
      // Repetido de página 1 para validar deduplicación
      page1Items[0]!,
      // Nuevo producto en página 2
      (productsFixture.plp_items ?? [])[2]!,
    ];

    let page2Attempts = 0;
    const fetchMock: FetchLike = vi.fn(async (input) => {
      const url = String(input);
      if (url.includes('/common-aggregator/menu-data')) {
        return new Response(JSON.stringify(categoriesFixture), { status: 200 });
      }
      if (url.includes('page=1')) {
        return new Response(
          JSON.stringify({
            pagination: { page_number: 1, page_size: 2, total_pages: 2 },
            plp_items: page1Items,
            total_items: 3,
          }),
          { status: 200 },
        );
      }
      page2Attempts += 1;
      if (page2Attempts === 1) {
        return new Response('too many requests', { status: 429 });
      }
      return new Response(
        JSON.stringify({
          pagination: { page_number: 2, page_size: 2, total_pages: 2 },
          plp_items: page2Items,
          total_items: 3,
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
                single: async () => ({ data: { id: 'run-dia-1' }, error: null }),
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
                single: async () => ({ data: { id: 'sup-dia' }, error: null }),
              }),
            }),
          };
        }
        if (table === 'store_zones') {
          return {
            upsert: () => ({
              select: () => ({
                single: async () => ({ data: { id: 'zone-dia-28010' }, error: null }),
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

    const summary = await runDiaSync(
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

    expect(page2Attempts).toBe(2);
    expect(summary.categoriesRequested).toBe(1);
    expect(summary.pagesFetched).toBe(2);
    expect(summary.productsFetched).toBe(4);
    // 4 leídos con 1 repetido entre páginas -> 3 únicos
    expect(summary.productsMapped).toBe(3);
    expect(summary.rawProducts).toHaveLength(3);
    expect(summary.ingest).toMatchObject({
      syncRunId: 'run-dia-1',
      status: 'ok',
      productsUpserted: 3,
      pricesInserted: 3,
    });
    expect(syncRunUpdates[0]).toMatchObject({
      status: 'ok',
      products_upserted: 3,
    });
    // 2 pausas jitter (550 ms en [400, 700]) + 1 backoff por 429 (1125 ms)
    expect(sleepCalls[0]).toBeGreaterThanOrEqual(400);
    expect(sleepCalls[0]).toBeLessThanOrEqual(700);
    expect(sleepCalls[1]).toBeGreaterThanOrEqual(400);
    expect(sleepCalls[1]).toBeLessThanOrEqual(700);
    expect(sleepCalls[2]).toBeGreaterThanOrEqual(1000);
  });

  it('registra status error en sync_runs si falla la descarga inicial de menu-data (HTTP 403)', async () => {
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
                    data: { id: 'run-dia-403' },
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
      runDiaSync(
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
      supermarket_slug: 'dia',
      status: 'error',
      error_message: expect.stringContaining('HTTP 403'),
    });
  });
});
