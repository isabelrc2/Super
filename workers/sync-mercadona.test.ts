import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getSupabaseAdminClient,
  isSupabaseAdminConfigured,
  resetSupabaseClients,
  type TypedSupabaseClient,
} from '../src/lib/supabase';
import {
  extractCategoryProducts,
  extractLeafCategories,
  mapMercadonaProduct,
  parseMercadonaCliArgs,
  randomDelayMs,
  resolveMercadonaWarehouse,
  runMercadonaSync,
  toRawMercadonaProduct,
  type FetchLike,
} from './sync-mercadona';

describe('parseMercadonaCliArgs', () => {
  it('usa los valores por defecto cuando no hay flags', () => {
    expect(parseMercadonaCliArgs([])).toEqual({
      postalCode: '28010',
      limitCategories: undefined,
      dryRun: false,
      forcePrices: false,
    });
  });

  it('parsea --postal-code, --limit-categories, --dry-run y --force-prices', () => {
    expect(
      parseMercadonaCliArgs([
        '--postal-code=08001',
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

    expect(parseMercadonaCliArgs(['--limit-categories=3']).limitCategories).toBe(
      3,
    );
    expect(parseMercadonaCliArgs(['--cp=08001']).postalCode).toBe('08001');
    expect(parseMercadonaCliArgs(['--warehouse=VLC1']).warehouse).toBe('vlc1');
  });

  it('rechaza código postal o límite de categorías inválidos', () => {
    expect(() => parseMercadonaCliArgs(['--postal-code=2801'])).toThrow(
      /Código postal inválido/,
    );
    expect(() => parseMercadonaCliArgs(['--limit-categories=0'])).toThrow(
      /Valor inválido/,
    );
    expect(() => parseMercadonaCliArgs(['--limit-categories=abc'])).toThrow(
      /Valor inválido/,
    );
    expect(() => parseMercadonaCliArgs(['--unknown'])).toThrow(
      /Flag no reconocido/,
    );
  });
});

describe('randomDelayMs', () => {
  it('devuelve un valor acotado en [1000, 2000]', () => {
    expect(randomDelayMs(1000, 2000, () => 0)).toBe(1000);
    expect(randomDelayMs(1000, 2000, () => 0.9999)).toBe(2000);
  });
});

describe('resolveMercadonaWarehouse', () => {
  it('extrae el warehouse del cuerpo JSON cuando el PUT responde 200', async () => {
    const fetchMock: FetchLike = vi.fn(async () =>
      new Response(JSON.stringify({ warehouse: 'bcn1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const result = await resolveMercadonaWarehouse('08001', fetchMock);
    expect(result).toEqual({
      warehouse: 'bcn1',
      source: 'api_body',
      status: 200,
    });
  });

  it('extrae el warehouse de la cookie __mo_da codificada en URL', async () => {
    const encoded = encodeURIComponent(
      JSON.stringify({ warehouse: 'vlc1', postal_code: '46001' }),
    );
    const fetchMock: FetchLike = vi.fn(async () =>
      new Response(null, {
        status: 204,
        headers: { 'set-cookie': `__mo_da=${encoded}; Path=/` },
      }),
    );

    const result = await resolveMercadonaWarehouse('46001', fetchMock);
    expect(result).toEqual({
      warehouse: 'vlc1',
      source: 'api_cookie',
      status: 204,
    });
  });

  it('aplica fallback mad1 ante 401 o fallo de red', async () => {
    const unauthorizedFetch: FetchLike = vi.fn(
      async () =>
        new Response(JSON.stringify({ errors: [{ code: 'not_authenticated' }] }), {
          status: 401,
        }),
    );
    expect(await resolveMercadonaWarehouse('28010', unauthorizedFetch)).toEqual({
      warehouse: 'mad1',
      source: 'fallback',
      status: 401,
    });

    const failingFetch: FetchLike = vi.fn(async () => {
      throw new Error('network down');
    });
    expect(await resolveMercadonaWarehouse('28010', failingFetch)).toEqual({
      warehouse: 'mad1',
      source: 'fallback',
    });
    expect(await resolveMercadonaWarehouse('08001', unauthorizedFetch)).toEqual({
      warehouse: 'bcn1',
      source: 'fallback',
      status: 401,
    });
    expect(await resolveMercadonaWarehouse('46001', unauthorizedFetch)).toEqual({
      warehouse: 'vlc1',
      source: 'fallback',
      status: 401,
    });
  });
});

describe('extractLeafCategories y extractCategoryProducts', () => {
  it('extrae categorías hoja publicadas y respeta el límite', () => {
    const leaves = extractLeafCategories(
      {
        results: [
          {
            id: 12,
            name: 'Aceite, especias y salsas',
            categories: [
              { id: 112, name: 'Aceite, vinagre y sal', published: true },
              { id: 113, name: 'Oculta', published: false },
              { id: 115, name: 'Especias', published: true },
            ],
          },
          {
            id: 1,
            name: 'Agua y refrescos',
            categories: [{ id: 27, name: 'Agua', published: true }],
          },
        ],
      },
      2,
    );

    expect(leaves).toEqual([
      {
        id: 112,
        name: 'Aceite, vinagre y sal',
        parentName: 'Aceite, especias y salsas',
      },
      {
        id: 115,
        name: 'Especias',
        parentName: 'Aceite, especias y salsas',
      },
    ]);
  });

  it('extrae productos recursivamente y deduplica por SKU', () => {
    const entries = extractCategoryProducts({
      id: 112,
      name: 'Aceite, vinagre y sal',
      categories: [
        {
          id: 420,
          name: 'Aceite de oliva',
          products: [
            { id: '4241', display_name: 'Aceite de oliva 0,4º Hacendado' },
            { id: '4241', display_name: 'Aceite duplicado' },
          ],
        },
        {
          id: 421,
          name: 'Sal',
          products: [{ id: '4300', display_name: 'Sal fina Hacendado' }],
        },
      ],
    });

    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      categoryName: 'Aceite, vinagre y sal > Aceite de oliva',
      product: { id: '4241' },
    });
    expect(entries[1]).toMatchObject({
      categoryName: 'Aceite, vinagre y sal > Sal',
      product: { id: '4300' },
    });
  });
});

describe('mapMercadonaProduct', () => {
  it('mapea un producto estándar en L usando unit_size cuando el nombre no incluye volumen', () => {
    const mapped = mapMercadonaProduct(
      {
        id: '4241',
        display_name: 'Aceite de oliva 0,4º Hacendado',
        thumbnail: 'https://img.example/4241.jpg',
        share_url: 'https://tienda.mercadona.es/product/4241',
        price_instructions: {
          unit_price: '16.25',
          reference_price: '3.250',
          reference_format: 'L',
          unit_size: 5,
          size_format: 'l',
        },
      },
      'Aceite, vinagre y sal > Aceite de oliva',
    );

    expect(mapped).toEqual({
      external_sku: '4241',
      ean_barcode: null,
      raw_name: 'Aceite de oliva 0,4º Hacendado',
      normalized_search_text: 'aceite de oliva 0,4',
      category_name: 'Aceite, vinagre y sal > Aceite de oliva',
      image_url: 'https://img.example/4241.jpg',
      product_url: 'https://tienda.mercadona.es/product/4241',
      net_quantity: 5,
      unit_type: 'l',
      price: 16.25,
      unit_price: 3.25,
    });
  });

  it('convierte reference_format 100 g, 100 ml y dc a unidades base kg, l y ud', () => {
    const oregano = mapMercadonaProduct({
      id: '5598',
      display_name: 'Orégano Hacendado',
      price_instructions: {
        unit_price: '1.00',
        reference_price: '4.000',
        reference_format: '100 g',
        unit_size: 0.025,
        size_format: 'kg',
      },
    });
    expect(oregano?.unit_type).toBe('kg');
    expect(oregano?.unit_price).toBe(40);
    expect(oregano?.net_quantity).toBe(0.025);

    const perfume = mapMercadonaProduct({
      id: '9001',
      display_name: 'Colonia Deliplus 200 ml',
      price_instructions: {
        unit_price: '3.50',
        reference_price: '1.750',
        reference_format: '100 ml',
      },
    });
    expect(perfume?.unit_type).toBe('l');
    expect(perfume?.unit_price).toBe(17.5);
    expect(perfume?.net_quantity).toBe(0.2);

    const huevos = mapMercadonaProduct({
      id: '31504',
      display_name: 'Huevos grandes L',
      price_instructions: {
        unit_price: '2.40',
        reference_price: '2.400',
        reference_format: 'dc',
        total_units: 12,
      },
    });
    expect(huevos?.unit_type).toBe('ud');
    expect(huevos?.unit_price).toBe(0.2);
    expect(huevos?.net_quantity).toBe(12);
  });

  it('descarta productos sin precio válido', () => {
    expect(
      mapMercadonaProduct({
        id: '100',
        display_name: 'Producto sin precio',
        price_instructions: { unit_price: '0', bulk_price: null },
      }),
    ).toBeNull();
  });

  it('toRawMercadonaProduct produce RawSupermarketProduct con marca inferida y packSizeText', () => {
    expect(
      toRawMercadonaProduct(
        {
          id: '4241',
          display_name: 'Aceite de oliva 0,4º Hacendado',
          ean: '8480000042410',
          thumbnail: 'https://img.example/4241.jpg',
          share_url: 'https://tienda.mercadona.es/product/4241',
          price_instructions: {
            unit_price: '16.25',
            reference_price: '3.250',
            reference_format: 'L',
            unit_size: 5,
            size_format: 'l',
          },
        },
        'Aceite > Oliva',
        '28010',
      ),
    ).toEqual({
      supermarketSlug: 'mercadona',
      externalId: '4241',
      ean: '8480000042410',
      name: 'Aceite de oliva 0,4º Hacendado',
      brand: 'Hacendado',
      price: 16.25,
      referencePrice: 3.25,
      referenceFormat: 'L',
      packSizeText: '5 l',
      categoryPath: 'Aceite > Oliva',
      imageUrl: 'https://img.example/4241.jpg',
      productUrl: 'https://tienda.mercadona.es/product/4241',
      postalCode: '28010',
    });
  });
});

describe('getSupabaseAdminClient (seguridad workers)', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    resetSupabaseClients();
  });

  it('lanza error explícito si falta SUPABASE_SERVICE_ROLE_KEY aunque exista anon key', () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key-present';
    process.env.SUPABASE_SERVICE_ROLE_KEY = '';
    resetSupabaseClients();

    expect(isSupabaseAdminConfigured()).toBe(false);
    expect(() => getSupabaseAdminClient()).toThrow(/SUPABASE_SERVICE_ROLE_KEY/);
  });

  it('instancia el cliente admin cuando SUPABASE_SERVICE_ROLE_KEY está definido', () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-secret-test';
    resetSupabaseClients();

    expect(isSupabaseAdminConfigured()).toBe(true);
    expect(() => getSupabaseAdminClient()).not.toThrow();
  });
});

describe('runMercadonaSync (flujo completo con mocks)', () => {
  it('respeta delays entre requests, persiste y evita duplicados recientes en price_records', async () => {
    const fetchMock: FetchLike = vi.fn(async (input) => {
      const url = String(input);
      if (url.endsWith('/customers/postal-code/')) {
        return new Response(JSON.stringify({ warehouse: 'mad1' }), {
          status: 200,
        });
      }
      if (url.includes('/categories/?lang=es&wh=mad1')) {
        return new Response(
          JSON.stringify({
            results: [
              {
                id: 12,
                name: 'Aceite y especias',
                categories: [
                  { id: 112, name: 'Aceite', published: true },
                  { id: 115, name: 'Especias', published: true },
                ],
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/categories/112/')) {
        return new Response(
          JSON.stringify({
            id: 112,
            name: 'Aceite',
            products: [
              {
                id: '4241',
                display_name: 'Aceite Hacendado 1 L',
                price_instructions: {
                  unit_price: '5.50',
                  reference_price: '5.500',
                  reference_format: 'L',
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          id: 115,
          name: 'Especias',
          products: [
            {
              id: '5598',
              display_name: 'Orégano Hacendado',
              price_instructions: {
                unit_price: '1.00',
                reference_price: '4.000',
                reference_format: '100 g',
                unit_size: 0.025,
                size_format: 'kg',
              },
            },
          ],
        }),
        { status: 200 },
      );
    });

    const sleepCalls: number[] = [];
    const sleepMock = vi.fn(async (ms: number) => {
      sleepCalls.push(ms);
    });

    const insertedPriceBatches: unknown[] = [];
    const syncRunUpdates: Array<{ status?: string; prices_inserted?: number }> =
      [];

    const supabaseStub = {
      from: (table: string) => {
        if (table === 'sync_runs') {
          return {
            insert: () => ({
              select: () => ({
                single: async () => ({
                  data: { id: 'sync-run-mercadona-1' },
                  error: null,
                }),
              }),
            }),
            update: (patch: { status?: string; prices_inserted?: number }) => ({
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
                single: async () => ({
                  data: { id: 'sup-mercadona' },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'store_zones') {
          return {
            upsert: () => ({
              select: () => ({
                single: async () => ({
                  data: { id: 'zone-28010' },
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
                    order: async () => ({
                      data: [
                        {
                          supermarket_product_id: 'prod-4241',
                          price: 5.5,
                          unit_price: 5.5,
                          recorded_at: new Date().toISOString(),
                        },
                      ],
                      error: null,
                    }),
                  }),
                }),
              }),
            }),
            insert: async (rows: unknown[]) => {
              insertedPriceBatches.push(rows);
              return { error: null };
            },
          };
        }
        throw new Error(`Tabla no esperada: ${table}`);
      },
    } as unknown as TypedSupabaseClient;

    const summary = await runMercadonaSync(
      {
        postalCode: '28010',
        limitCategories: 2,
        dryRun: false,
        forcePrices: false,
      },
      {
        fetchFn: fetchMock,
        sleepFn: sleepMock,
        supabase: supabaseStub,
        logger: { log: vi.fn(), warn: vi.fn() },
        randomFn: () => 0.5,
      },
    );

    expect(summary.warehouse).toBe('mad1');
    expect(summary.categoriesRequested).toBe(2);
    expect(summary.productsMapped).toBe(2);
    expect(summary.productsDiscarded).toBe(0);
    // 1 pausa tras postal-code + 2 pausas antes de cada categoría hoja = 3
    expect(sleepCalls).toHaveLength(3);
    expect(sleepCalls.every((ms) => ms >= 300 && ms <= 600)).toBe(true);
    expect(summary.persistence).toEqual({
      storeZoneId: 'zone-28010',
      productsUpserted: 2,
      priceRecordsInserted: 1,
      priceRecordsSkippedRecent: 1,
    });
    expect(summary.rawProducts).toHaveLength(2);
    expect(summary.ingest).toMatchObject({
      syncRunId: 'sync-run-mercadona-1',
      status: 'ok',
      productsUpserted: 2,
      pricesInserted: 1,
      pricesSkippedUnchanged: 1,
      circuitBreakerTriggered: false,
    });
    expect(syncRunUpdates).toHaveLength(1);
    expect(syncRunUpdates[0]).toMatchObject({
      status: 'ok',
      prices_inserted: 1,
    });
    expect(insertedPriceBatches).toHaveLength(1);
  });

  it('reintenta con backoff exponencial (máx. 3 intentos) ante HTTP 429 y 503', async () => {
    let cat112Attempts = 0;
    const fetchMock: FetchLike = vi.fn(async (input) => {
      const url = String(input);
      if (url.endsWith('/customers/postal-code/')) {
        return new Response(JSON.stringify({ warehouse: 'mad1' }), {
          status: 200,
        });
      }
      if (url.includes('/categories/?lang=es&wh=mad1')) {
        return new Response(
          JSON.stringify({
            results: [
              {
                id: 12,
                name: 'Aceite',
                categories: [{ id: 112, name: 'Aceite', published: true }],
              },
            ],
          }),
          { status: 200 },
        );
      }
      cat112Attempts += 1;
      if (cat112Attempts === 1) {
        return new Response('rate limited', { status: 429 });
      }
      if (cat112Attempts === 2) {
        return new Response('service unavailable', { status: 503 });
      }
      return new Response(
        JSON.stringify({
          id: 112,
          name: 'Aceite',
          products: [
            {
              id: '4241',
              display_name: 'Aceite Hacendado 1 L',
              price_instructions: {
                unit_price: '5.50',
                reference_price: '5.500',
                reference_format: 'L',
              },
            },
          ],
        }),
        { status: 200 },
      );
    });

    const sleepCalls: number[] = [];
    const summary = await runMercadonaSync(
      {
        postalCode: '28010',
        limitCategories: 1,
        dryRun: true,
        forcePrices: false,
      },
      {
        fetchFn: fetchMock,
        sleepFn: async (ms) => {
          sleepCalls.push(ms);
        },
        logger: { log: vi.fn(), warn: vi.fn() },
        randomFn: () => 0,
      },
    );

    expect(cat112Attempts).toBe(3);
    expect(summary.categoriesFailed).toBe(0);
    expect(summary.productsMapped).toBe(1);
    // 2 pausas jitter (300 ms) + 2 backoff exponenciales (1000 ms, 2000 ms)
    expect(sleepCalls).toEqual([300, 300, 1000, 2000]);
  });

  it('marca sync_runs como error parcial cuando fallan más del 10 % de las categorías', async () => {
    const fetchMock: FetchLike = vi.fn(async (input) => {
      const url = String(input);
      if (url.endsWith('/customers/postal-code/')) {
        return new Response(JSON.stringify({ warehouse: 'mad1' }), {
          status: 200,
        });
      }
      if (url.includes('/categories/?lang=es&wh=mad1')) {
        return new Response(
          JSON.stringify({
            results: [
              {
                id: 12,
                name: 'Aceite y especias',
                categories: [
                  { id: 112, name: 'Aceite', published: true },
                  { id: 115, name: 'Especias', published: true },
                ],
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/categories/112/')) {
        return new Response(
          JSON.stringify({
            id: 112,
            name: 'Aceite',
            products: [
              {
                id: '4241',
                display_name: 'Aceite Hacendado 1 L',
                price_instructions: {
                  unit_price: '5.50',
                  reference_price: '5.500',
                  reference_format: 'L',
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response('server error', { status: 500 });
    });

    const syncRunUpdates: Array<{ status?: string; error_message?: string | null }> =
      [];
    const supabaseStub = {
      from: (table: string) => {
        if (table === 'sync_runs') {
          return {
            insert: () => ({
              select: () => ({
                single: async () => ({ data: { id: 'run-partial' }, error: null }),
              }),
            }),
            update: (patch: { status?: string; error_message?: string | null }) => ({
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
                single: async () => ({ data: { id: 'sup-mercadona' }, error: null }),
              }),
            }),
          };
        }
        if (table === 'store_zones') {
          return {
            upsert: () => ({
              select: () => ({
                single: async () => ({ data: { id: 'zone-28010' }, error: null }),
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

    const summary = await runMercadonaSync(
      {
        postalCode: '28010',
        limitCategories: 2,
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
    );

    expect(summary.categoriesFailed).toBe(1);
    expect(summary.categoryFailureRate).toBe(0.5);
    expect(summary.productsMapped).toBe(1);
    expect(summary.ingest?.status).toBe('error');
    expect(summary.ingest?.errorMessage).toMatch(/Error parcial: fallaron 1\/2/);
    expect(syncRunUpdates[0]).toMatchObject({
      status: 'error',
      error_message: expect.stringContaining('115:HTTP 500'),
    });
  });

  it('registra status error en sync_runs si falla la descarga inicial del menú de categorías (HTTP 403)', async () => {
    const fetchMock: FetchLike = vi.fn(async (input) => {
      const url = String(input);
      if (url.endsWith('/customers/postal-code/')) {
        return new Response(JSON.stringify({ warehouse: 'mad1' }), {
          status: 200,
        });
      }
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
                    data: { id: 'run-mercadona-403' },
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
      runMercadonaSync(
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
      supermarket_slug: 'mercadona',
      status: 'error',
      error_message: expect.stringContaining('HTTP 403'),
    });
  });
});
