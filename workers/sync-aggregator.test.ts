import { describe, expect, it, vi } from 'vitest';
import type { TypedSupabaseClient } from '../src/lib/supabase';
import {
  AggregatorConfigError,
  auditAndMapAggregatorProducts,
  fetchAggregatorPayloads,
  mapApifyItemToExternalPayload,
  normalizeAggregatorSlug,
  parseAggregatorCliArgs,
  parseApifySourceSpec,
  runAggregatorSync,
  type ExternalProductPayload,
  type FetchLike,
} from './sync-aggregator';

const FIXED_NOW = new Date('2026-12-08T10:00:00Z');

function createIngestSupabaseStub(options?: {
  recentPricesByProductId?: Record<
    string,
    {
      price: number;
      unit_price: number | null;
      base_quantity?: number | null;
      loyalty_price?: number | null;
      promo_type?: string | null;
      recorded_at: string;
    }
  >;
}) {
  const insertedSyncRuns: Array<Record<string, unknown>> = [];
  const updatedSyncRuns: Array<{ id: string; patch: Record<string, unknown> }> =
    [];
  const insertedPriceBatches: Array<Array<Record<string, unknown>>> = [];
  let syncRunCounter = 0;

  const recentMap = options?.recentPricesByProductId ?? {};

  const supabase = {
    from: (table: string) => {
      if (table === 'sync_runs') {
        return {
          insert: (row: Record<string, unknown>) => {
            syncRunCounter += 1;
            const id = `run-${syncRunCounter}`;
            insertedSyncRuns.push({ id, ...row });
            return {
              select: () => ({
                single: async () => ({ data: { id }, error: null }),
              }),
            };
          },
          update: (patch: Record<string, unknown>) => ({
            eq: async (_col: string, id: string) => {
              updatedSyncRuns.push({ id, patch });
              return { error: null };
            },
          }),
        };
      }

      if (table === 'supermarkets') {
        return {
          select: () => ({
            eq: (_col: string, slug: string) => ({
              single: async () => ({
                data: { id: `sup-${slug}` },
                error: null,
              }),
            }),
          }),
        };
      }

      if (table === 'store_zones') {
        return {
          upsert: (row: { supermarket_id: string }) => ({
            select: () => ({
              single: async () => ({
                data: { id: `zone-${row.supermarket_id}` },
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
              in: (_col: string, ids: string[]) => ({
                gte: () => ({
                  order: async () => ({
                    data: ids
                      .filter((id) => Boolean(recentMap[id]))
                      .map((id) => ({
                        supermarket_product_id: id,
                        ...recentMap[id],
                      })),
                    error: null,
                  }),
                }),
              }),
            }),
          }),
          insert: async (rows: Array<Record<string, unknown>>) => {
            insertedPriceBatches.push(rows);
            return { error: null };
          },
        };
      }

      throw new Error(`Tabla no esperada: ${table}`);
    },
  } as unknown as TypedSupabaseClient;

  return {
    supabase,
    insertedSyncRuns,
    updatedSyncRuns,
    insertedPriceBatches,
  };
}

describe('normalizeAggregatorSlug y parseAggregatorCliArgs', () => {
  it('normaliza alias habituales de Carrefour, El Corte Inglés / Hipercor y Alcampo / Auchan', () => {
    expect(normalizeAggregatorSlug('carrefour')).toBe('carrefour');
    expect(normalizeAggregatorSlug('eci')).toBe('eci');
    expect(normalizeAggregatorSlug('El Corte Inglés')).toBe('eci');
    expect(normalizeAggregatorSlug('el-corte-ingles')).toBe('eci');
    expect(normalizeAggregatorSlug('hipercor')).toBe('eci');
    expect(normalizeAggregatorSlug('alcampo')).toBe('alcampo');
    expect(normalizeAggregatorSlug('Auchan')).toBe('alcampo');
    expect(normalizeAggregatorSlug('dia')).toBeNull();
    expect(normalizeAggregatorSlug('mercadona')).toBeNull();
  });

  it('usa los valores por defecto cuando no hay flags', () => {
    expect(parseAggregatorCliArgs([])).toEqual({
      postalCode: '28010',
      provider: 'generic',
      mock: false,
      mockFile: 'workers/mock-aggregator-sample.json',
      dryRun: false,
      forcePrices: false,
      discardStale: false,
    });
  });

  it('acepta --cp, --postal-code, --supermarket (con alias), --provider=apify, --max-items y el resto de flags CLI', () => {
    expect(
      parseAggregatorCliArgs([
        '--cp=28010',
        '--supermarket=hipercor',
        '--mock-file=workers/custom.json',
        '--dry-run',
        '--force-prices',
        '--discard-stale',
      ]),
    ).toEqual({
      postalCode: '28010',
      provider: 'generic',
      supermarket: 'eci',
      mock: true,
      mockFile: 'workers/custom.json',
      dryRun: true,
      forcePrices: true,
      discardStale: true,
    });

    expect(parseAggregatorCliArgs(['--provider=apify'])).toMatchObject({
      provider: 'apify',
      maxItems: 400,
    });
    expect(
      parseAggregatorCliArgs(['--provider=apify', '--max-items=150']),
    ).toMatchObject({
      provider: 'apify',
      maxItems: 150,
    });
    expect(() => parseAggregatorCliArgs(['--provider=otro'])).toThrow(
      /Proveedor no soportado/,
    );
    expect(() => parseAggregatorCliArgs(['--max-items=0'])).toThrow(
      /--max-items inválido/,
    );

    expect(parseAggregatorCliArgs(['--postal-code=46001']).postalCode).toBe(
      '46001',
    );
    expect(parseAggregatorCliArgs(['--mock']).mock).toBe(true);
  });

  it('lanza error en código postal, supermercado o flags inválidos', () => {
    expect(() => parseAggregatorCliArgs(['--cp=2801'])).toThrow(
      /Código postal inválido/,
    );
    expect(() => parseAggregatorCliArgs(['--postal-code=abcde'])).toThrow(
      /Código postal inválido/,
    );
    expect(() => parseAggregatorCliArgs(['--supermarket=dia'])).toThrow(
      /Supermercado no soportado/,
    );
    expect(() => parseAggregatorCliArgs(['--mock-file='])).toThrow(
      /Ruta vacía/,
    );
    expect(() => parseAggregatorCliArgs(['--unknown'])).toThrow(
      /Flag no reconocido/,
    );
  });
});

describe('fetchAggregatorPayloads', () => {
  it('lanza AggregatorConfigError en modo API cuando faltan AGGREGATOR_API_BASE_URL o AGGREGATOR_API_KEY', async () => {
    await expect(
      fetchAggregatorPayloads(
        {
          postalCode: '28010',
          mock: false,
          mockFile: 'workers/mock-aggregator-sample.json',
        },
        { env: {} },
      ),
    ).rejects.toBeInstanceOf(AggregatorConfigError);
  });

  it('consulta la API con cabeceras de autenticación, reintenta HTTP 503 y soporta { products }', async () => {
    let attempts = 0;
    const fetchMock: FetchLike = vi.fn(async (input, init) => {
      attempts += 1;
      expect(String(input)).toBe(
        'https://aggregator.example/v1/products?postal_code=28010&supermarket=alcampo',
      );
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer secret-key');
      expect(headers['X-API-Key']).toBe('secret-key');
      expect(headers['Accept-Language']).toContain('es-ES');

      if (attempts === 1) {
        return new Response('Temporarily unavailable', { status: 503 });
      }

      return new Response(
        JSON.stringify({
          products: [
            {
              external_sku: 'alc-1',
              supermarket_slug: 'alcampo',
              raw_name: 'Sal Alcampo 1 kg',
              price: 0.45,
            },
          ],
        }),
        { status: 200 },
      );
    });

    const payloads = await fetchAggregatorPayloads(
      {
        postalCode: '28010',
        supermarket: 'alcampo',
        mock: false,
        mockFile: 'workers/mock-aggregator-sample.json',
      },
      {
        env: {
          AGGREGATOR_API_BASE_URL: 'https://aggregator.example/v1/',
          AGGREGATOR_API_KEY: 'secret-key',
        },
        fetchFn: fetchMock,
        sleepFn: async () => {},
        logger: { warn: vi.fn() },
      },
    );

    expect(attempts).toBe(2);
    expect(payloads).toHaveLength(1);
    expect(payloads[0]?.external_sku).toBe('alc-1');
  });
});

describe('auditAndMapAggregatorProducts', () => {
  const samplePayloads: ExternalProductPayload[] = [
    {
      external_sku: 'crf-1',
      supermarket_slug: 'carrefour',
      ean: '8410100010014',
      brand: 'Carrefour',
      raw_name: 'Aceite de oliva virgen extra Carrefour 1 L',
      price: 6.45,
      unit_price: 6.45,
      loyalty_price: 5.95,
      promo_text: '3x2 en aceites',
      last_updated: '2026-12-08T08:00:00Z',
    },
    {
      external_sku: 'eci-pack',
      supermarket_slug: 'hipercor',
      ean: '8433329070089',
      brand: 'El Corte Inglés',
      raw_name: 'Esponjas baño El Corte Inglés pack 4 x 2 uds',
      price: 1.84,
      last_updated: '2026-12-07T12:00:00Z',
    },
    {
      external_sku: 'alc-1',
      supermarket_slug: 'auchan',
      ean: '8411414050068',
      brand: 'Auchan',
      raw_name: 'Leche entera Auchan pack 6 x 1 L',
      price: 5.34,
      last_updated: '2026-12-08T07:00:00Z',
    },
    {
      external_sku: 'crf-stale',
      supermarket_slug: 'carrefour',
      raw_name: 'Pimienta negra Carrefour 50 g',
      price: 1.25,
      last_updated: '2026-11-20T09:00:00Z',
    },
    {
      external_sku: 'crf-null',
      supermarket_slug: 'carrefour',
      raw_name: 'Azafrán Carrefour 1 g',
      price: null,
      last_updated: '2026-12-08T08:00:00Z',
    },
    {
      external_sku: 'dia-legacy',
      supermarket_slug: 'dia',
      raw_name: 'Sal fina Dia 1 kg',
      price: 0.44,
      last_updated: '2026-12-08T08:00:00Z',
    },
  ];

  it('audita Oleada 3 (carrefour, eci, alcampo), descarta dia/price==null y genera RawSupermarketProduct[]', () => {
    const result = auditAndMapAggregatorProducts(samplePayloads, {
      postalCode: '28010',
      now: FIXED_NOW,
    });

    expect(result.totalReceived).toBe(6);
    expect(result.discardedNullPrice).toBe(1);
    expect(result.discardedInvalid).toBe(1); // dia ya no pertenece al agregador
    expect(result.staleOver7Days).toBe(1);
    expect(result.discardedStale).toBe(0);
    expect(result.staleSkus).toEqual(['carrefour:crf-stale']);
    expect(result.mappedProducts).toHaveLength(4);
    expect(result.rawProducts).toHaveLength(4);
    expect(result.receivedBySlug).toEqual({
      carrefour: 3,
      eci: 1,
      alcampo: 1,
    });

    const aceiteRaw = result.rawProducts.find((p) => p.externalId === 'crf-1');
    expect(aceiteRaw).toMatchObject({
      supermarketSlug: 'carrefour',
      ean: '8410100010014',
      brand: 'Carrefour',
      price: 6.45,
      referencePrice: 6.45,
      loyaltyPrice: 5.95,
      promoType: '3x2',
      promoMinUnits: 3,
      postalCode: '28010',
    });

    const eciPack = result.mappedProducts.find(
      (p) => p.external_sku === 'eci-pack',
    );
    expect(eciPack).toMatchObject({
      supermarket_slug: 'eci',
      net_quantity: 8,
      unit_type: 'ud',
      price: 1.84,
      unit_price: 0.23,
    });

    const auchanMilk = result.mappedProducts.find(
      (p) => p.external_sku === 'alc-1',
    );
    expect(auchanMilk).toMatchObject({
      supermarket_slug: 'alcampo',
      net_quantity: 6,
      unit_type: 'l',
      price: 5.34,
      unit_price: 0.89,
    });
  });

  it('descarta desactualizados cuando discardStale=true', () => {
    const result = auditAndMapAggregatorProducts(samplePayloads, {
      now: FIXED_NOW,
      discardStale: true,
    });

    expect(result.staleOver7Days).toBe(1);
    expect(result.discardedStale).toBe(1);
    expect(result.rawProducts).toHaveLength(3);
  });
});

describe('workers/mock-aggregator-sample.json y runAggregatorSync (contrato ingest.ts)', () => {
  it('ingesta Carrefour, ECI y Alcampo exclusivamente por ingestProducts con sync_runs y ventana diferencial 24 h', async () => {
    const stub = createIngestSupabaseStub({
      recentPricesByProductId: {
        'prod-crf-aove-1l': {
          price: 6.45,
          unit_price: 6.45,
          base_quantity: 1,
          loyalty_price: 5.95,
          promo_type: 'none',
          recorded_at: FIXED_NOW.toISOString(),
        },
      },
    });

    const summary = await runAggregatorSync(
      {
        postalCode: '28010',
        mock: true,
        mockFile: 'workers/mock-aggregator-sample.json',
        dryRun: false,
        forcePrices: false,
        discardStale: false,
      },
      {
        supabase: stub.supabase,
        logger: { log: vi.fn(), warn: vi.fn() },
        now: FIXED_NOW,
      },
    );

    expect(summary.source).toBe('mock');
    expect(summary.targetSupermarkets).toEqual(['carrefour', 'eci', 'alcampo']);
    expect(summary.audit.totalReceived).toBe(15);
    expect(summary.audit.discardedNullPrice).toBe(1);
    expect(summary.audit.staleOver7Days).toBe(1);
    expect(summary.audit.rawProducts).toHaveLength(14);
    expect(summary.persistence).toHaveLength(3);

    const carrefour = summary.persistence?.find(
      (p) => p.supermarketSlug === 'carrefour',
    );
    const eci = summary.persistence?.find((p) => p.supermarketSlug === 'eci');
    const alcampo = summary.persistence?.find(
      (p) => p.supermarketSlug === 'alcampo',
    );

    expect(carrefour).toMatchObject({
      status: 'ok',
      productsFetched: 6,
      productsUpserted: 5,
      pricesInserted: 4,
      pricesSkippedUnchanged: 1,
      circuitBreakerTriggered: false,
    });
    expect(eci).toMatchObject({
      status: 'ok',
      productsFetched: 4,
      productsUpserted: 4,
      pricesInserted: 4,
      pricesSkippedUnchanged: 0,
      circuitBreakerTriggered: false,
    });
    expect(alcampo).toMatchObject({
      status: 'ok',
      productsFetched: 5,
      productsUpserted: 5,
      pricesInserted: 5,
      pricesSkippedUnchanged: 0,
      circuitBreakerTriggered: false,
    });

    // 3 sync_runs creados ('running') y actualizados a 'ok'
    expect(stub.insertedSyncRuns).toHaveLength(3);
    expect(stub.updatedSyncRuns.every((u) => u.patch.status === 'ok')).toBe(
      true,
    );
    expect(stub.insertedPriceBatches.flat()).toHaveLength(13);
  });

  it('activa el circuit breaker de ingest.ts si una cadena objetivo recibe 0 productos válidos', async () => {
    const stub = createIngestSupabaseStub();

    const summary = await runAggregatorSync(
      {
        postalCode: '28010',
        supermarket: 'eci',
        mock: false,
        mockFile: 'workers/mock-aggregator-sample.json',
        dryRun: false,
        forcePrices: false,
        discardStale: false,
      },
      {
        env: {
          AGGREGATOR_API_BASE_URL: 'https://aggregator.example/v1',
          AGGREGATOR_API_KEY: 'secret-key',
        },
        fetchFn: vi.fn(
          async () => new Response(JSON.stringify({ products: [] }), { status: 200 }),
        ),
        supabase: stub.supabase,
        logger: { log: vi.fn(), warn: vi.fn() },
        now: FIXED_NOW,
      },
    );

    expect(summary.persistence).toHaveLength(1);
    expect(summary.persistence?.[0]).toMatchObject({
      supermarketSlug: 'eci',
      status: 'error',
      productsUpserted: 0,
      pricesInserted: 0,
      circuitBreakerTriggered: true,
    });
    expect(stub.insertedPriceBatches).toHaveLength(0);
  });

  it('registra fallos HTTP previos en sync_runs mediante recordFailedSyncRun para las cadenas objetivo', async () => {
    const stub = createIngestSupabaseStub();

    await expect(
      runAggregatorSync(
        {
          postalCode: '28010',
          mock: false,
          mockFile: 'workers/mock-aggregator-sample.json',
          dryRun: false,
          forcePrices: false,
          discardStale: false,
        },
        {
          env: {
            AGGREGATOR_API_BASE_URL: 'https://aggregator.example/v1',
            AGGREGATOR_API_KEY: 'secret-key',
          },
          fetchFn: vi.fn(async () => new Response('Forbidden', { status: 403 })),
          supabase: stub.supabase,
          logger: { log: vi.fn(), warn: vi.fn() },
          now: FIXED_NOW,
        },
      ),
    ).rejects.toThrow(/HTTP 403/);

    expect(stub.insertedSyncRuns).toHaveLength(3);
    expect(stub.insertedSyncRuns.map((r) => r.supermarket_slug)).toEqual([
      'carrefour',
      'eci',
      'alcampo',
    ]);
    expect(stub.insertedSyncRuns.every((r) => r.status === 'error')).toBe(true);
  });

  it('no escribe en sync_runs cuando faltan credenciales del agregador (AggregatorConfigError)', async () => {
    const stub = createIngestSupabaseStub();

    await expect(
      runAggregatorSync(
        {
          postalCode: '28010',
          mock: false,
          mockFile: 'workers/mock-aggregator-sample.json',
          dryRun: false,
          forcePrices: false,
          discardStale: false,
        },
        {
          env: {},
          supabase: stub.supabase,
          logger: { log: vi.fn(), warn: vi.fn() },
          now: FIXED_NOW,
        },
      ),
    ).rejects.toBeInstanceOf(AggregatorConfigError);

    expect(stub.insertedSyncRuns).toHaveLength(0);
  });
});

describe('Modo Apify Free Tier (--provider=apify)', () => {
  it('parsea fuentes dataset: y task: y mapea ítems heterogéneos con precios en español', () => {
    expect(parseApifySourceSpec('dataset:Wkzb123')).toEqual({
      kind: 'dataset',
      id: 'Wkzb123',
    });
    expect(parseApifySourceSpec('task:user~carrefour-basicos')).toEqual({
      kind: 'task',
      id: 'user~carrefour-basicos',
    });
    expect(parseApifySourceSpec('user~alcampo-task')).toEqual({
      kind: 'task',
      id: 'user~alcampo-task',
    });

    const mapped = mapApifyItemToExternalPayload({
      productId: 'CRF-APIFY-1001',
      title: 'Leche entera Carrefour 1 L',
      brand: { name: 'Carrefour' },
      price: '0,95 €',
      pricePerUnit: '0,95 €/L',
      gtin13: '8431876210019',
      breadcrumbs: ['Alimentación', 'Lácteos'],
      productUrl: 'https://www.carrefour.es/supermercado/leche/p',
      clubPrice: '0,89 €',
      promotion: '2ª unidad al 50%',
    });

    expect(mapped).toMatchObject({
      supermarket_slug: 'carrefour',
      external_sku: 'CRF-APIFY-1001',
      ean: '8431876210019',
      brand: 'Carrefour',
      price: 0.95,
      unit_price: 0.95,
      reference_format: 'L',
      category_name: 'Alimentación > Lácteos',
      loyalty_price: 0.89,
      promo_text: '2ª unidad al 50%',
    });
  });

  it('invoca dataset (GET) y task (POST) con Authorization Bearer sin token en URL y persiste data_origin=aggregator_apify', async () => {
    const stub = createIngestSupabaseStub();
    const calls: Array<{ url: string; method?: string; auth?: string | null }> =
      [];

    const fetchFn: FetchLike = async (input, init) => {
      const url = String(input);
      const headers = init?.headers as Record<string, string> | undefined;
      calls.push({
        url,
        method: init?.method,
        auth: headers?.Authorization ?? null,
      });

      if (url.includes('/datasets/ds-crf/items')) {
        return new Response(
          JSON.stringify([
            {
              productId: 'CRF-1',
              title: 'Leche entera Carrefour 1 L',
              price: '0,95 €',
              pricePerUnit: '0,95 €/L',
              ean: '8431876000011',
            },
            {
              productId: 'CRF-2',
              title: 'Arroz redondo Carrefour 1 kg',
              price: '1,25 €',
              pricePerUnit: '1,25 €/kg',
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.includes('/actor-tasks/user~eci-basicos/run-sync-get-dataset-items')) {
        return new Response(
          JSON.stringify([
            {
              id: 'ECI-1',
              name: 'Macarrones El Corte Inglés 500 g',
              offers: { price: '1,15' },
              referencePrice: '0,23 €/100 g',
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response('Not Found', { status: 404 });
    };

    const summary = await runAggregatorSync(
      {
        postalCode: '28010',
        provider: 'apify',
        maxItems: 1, // tope estricto: solo 1 ítem por cadena
        mock: false,
        mockFile: 'workers/mock-aggregator-sample.json',
        dryRun: false,
        forcePrices: false,
        discardStale: false,
      },
      {
        env: {
          APIFY_API_TOKEN: 'apify-secret-token',
          APIFY_CARREFOUR_SOURCE: 'dataset:ds-crf',
          APIFY_ECI_SOURCE: 'task:user~eci-basicos',
          // APIFY_ALCAMPO_SOURCE omitido a propósito: no debe crear error en sync_runs
        },
        fetchFn,
        supabase: stub.supabase,
        logger: { log: vi.fn(), warn: vi.fn() },
        now: FIXED_NOW,
      },
    );

    expect(calls).toHaveLength(2);
    expect(calls[0]?.method).toBe('GET');
    expect(calls[0]?.url).toContain('limit=1');
    expect(calls[0]?.url).not.toContain('apify-secret-token');
    expect(calls[0]?.auth).toBe('Bearer apify-secret-token');
    expect(calls[1]?.method).toBe('POST');
    expect(calls[1]?.url).toContain('limit=1');
    expect(calls[1]?.auth).toBe('Bearer apify-secret-token');

    expect(summary.targetSupermarkets).toEqual(['carrefour', 'eci']);
    expect(summary.persistence).toHaveLength(2);
    expect(summary.persistence?.every((r) => r.status === 'ok')).toBe(true);

    const allPrices = stub.insertedPriceBatches.flat();
    expect(allPrices).toHaveLength(2);
    expect(allPrices.every((p) => p.data_origin === 'aggregator_apify')).toBe(
      true,
    );
  });
});
