import { describe, expect, it, vi } from 'vitest';
import type { TypedSupabaseClient } from '../src/lib/supabase';
import {
  auditAndMapAggregatorProducts,
  fetchAggregatorPayloads,
  parseAggregatorCliArgs,
  runAggregatorSync,
  type ExternalProductPayload,
  type FetchLike,
} from './sync-aggregator';

const FIXED_NOW = new Date('2026-12-04T23:00:00Z');

describe('parseAggregatorCliArgs', () => {
  it('usa los valores por defecto cuando no hay flags', () => {
    expect(parseAggregatorCliArgs([])).toEqual({
      postalCode: '28010',
      mock: false,
      mockFile: 'workers/mock-aggregator-sample.json',
      dryRun: false,
      forcePrices: false,
      discardStale: false,
    });
  });

  it('parsea --mock, --mock-file, --postal-code, --dry-run, --force-prices y --discard-stale', () => {
    expect(
      parseAggregatorCliArgs([
        '--postal-code=46001',
        '--mock-file=workers/custom.json',
        '--dry-run',
        '--force-prices',
        '--discard-stale',
      ]),
    ).toEqual({
      postalCode: '46001',
      mock: true,
      mockFile: 'workers/custom.json',
      dryRun: true,
      forcePrices: true,
      discardStale: true,
    });

    expect(parseAggregatorCliArgs(['--mock']).mock).toBe(true);
  });

  it('lanza error en código postal o flags inválidos', () => {
    expect(() => parseAggregatorCliArgs(['--postal-code=2801'])).toThrow(
      /Código postal inválido/,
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
  it('lanza error claro en modo API cuando faltan AGGREGATOR_API_BASE_URL o AGGREGATOR_API_KEY', async () => {
    await expect(
      fetchAggregatorPayloads(
        {
          postalCode: '28010',
          mock: false,
          mockFile: 'workers/mock-aggregator-sample.json',
        },
        { env: {} },
      ),
    ).rejects.toThrow(/AGGREGATOR_API_BASE_URL/);
  });

  it('consulta la API con cabeceras de autenticación y soporta envoltorio { products }', async () => {
    const fetchMock: FetchLike = vi.fn(async (input, init) => {
      expect(String(input)).toBe(
        'https://aggregator.example/v1/products?postal_code=28010',
      );
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer secret-key');
      expect(headers['X-API-Key']).toBe('secret-key');

      return new Response(
        JSON.stringify({
          products: [
            {
              external_sku: 'crf-1',
              supermarket_slug: 'carrefour',
              raw_name: 'Sal Carrefour 1 kg',
              price: 0.49,
            },
          ],
        }),
        { status: 200 },
      );
    });

    const payloads = await fetchAggregatorPayloads(
      {
        postalCode: '28010',
        mock: false,
        mockFile: 'workers/mock-aggregator-sample.json',
      },
      {
        env: {
          AGGREGATOR_API_BASE_URL: 'https://aggregator.example/v1/',
          AGGREGATOR_API_KEY: 'secret-key',
        },
        fetchFn: fetchMock,
      },
    );

    expect(payloads).toHaveLength(1);
    expect(payloads[0]?.external_sku).toBe('crf-1');
  });
});

describe('auditAndMapAggregatorProducts', () => {
  const samplePayloads: ExternalProductPayload[] = [
    {
      external_sku: 'crf-1',
      supermarket_slug: 'carrefour',
      ean: '8410100010014',
      raw_name: 'Aceite de oliva virgen extra Carrefour 1 L',
      price: 4.15,
      unit_price: 4.15,
      last_updated: '2026-12-04T08:00:00Z',
    },
    {
      external_sku: 'dia-pack',
      supermarket_slug: 'dia',
      ean: '8480017070081',
      raw_name: 'Esponjas baño Dia pack 4 x 2 uds',
      price: 1.6,
      last_updated: '2026-12-03T12:00:00Z',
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
      last_updated: '2026-12-04T08:00:00Z',
    },
  ];

  it('audita recibidos, descartados por price == null, desactualizados > 7d y normaliza packs con uds', () => {
    const result = auditAndMapAggregatorProducts(samplePayloads, {
      now: FIXED_NOW,
    });

    expect(result.totalReceived).toBe(4);
    expect(result.discardedNullPrice).toBe(1);
    expect(result.staleOver7Days).toBe(1);
    expect(result.discardedStale).toBe(0);
    expect(result.staleSkus).toEqual(['carrefour:crf-stale']);
    expect(result.mappedProducts).toHaveLength(3);

    const aceite = result.mappedProducts.find(
      (p) => p.external_sku === 'crf-1',
    );
    expect(aceite).toMatchObject({
      supermarket_slug: 'carrefour',
      ean_barcode: '8410100010014',
      normalized_search_text: 'aceite de oliva virgen extra 1 l',
      net_quantity: 1,
      unit_type: 'l',
      price: 4.15,
      unit_price: 4.15,
      isStale: false,
    });

    const esponjas = result.mappedProducts.find(
      (p) => p.external_sku === 'dia-pack',
    );
    expect(esponjas).toMatchObject({
      supermarket_slug: 'dia',
      normalized_search_text: 'esponjas bano pack 4 x 2 uds',
      net_quantity: 8,
      unit_type: 'ud',
      price: 1.6,
      unit_price: 0.2,
    });

    const pimienta = result.mappedProducts.find(
      (p) => p.external_sku === 'crf-stale',
    );
    expect(pimienta).toMatchObject({
      net_quantity: 0.05,
      unit_type: 'kg',
      unit_price: 25,
      isStale: true,
      source_updated_at: '2026-11-20T09:00:00.000Z',
    });
  });

  it('descarta desactualizados cuando discardStale=true', () => {
    const result = auditAndMapAggregatorProducts(samplePayloads, {
      now: FIXED_NOW,
      discardStale: true,
    });

    expect(result.staleOver7Days).toBe(1);
    expect(result.discardedStale).toBe(1);
    expect(result.mappedProducts).toHaveLength(2);
  });
});

describe('workers/mock-aggregator-sample.json y runAggregatorSync', () => {
  it('carga los 15 productos del mock real con métricas exactas y persiste por supermercado evitando duplicados recientes', async () => {
    const insertedBatches: unknown[][] = [];

    const supabaseStub = {
      from: (table: string) => {
        if (table === 'supermarkets') {
          return {
            select: () => ({
              in: async () => ({
                data: [
                  { id: 'sup-carrefour', slug: 'carrefour' },
                  { id: 'sup-dia', slug: 'dia' },
                ],
                error: null,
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
                in: () => ({
                  gte: () => ({
                    order: async () => ({
                      data: [
                        {
                          supermarket_product_id: 'prod-crf-aove-1l',
                          price: 4.15,
                          unit_price: 4.15,
                          recorded_at: FIXED_NOW.toISOString(),
                        },
                      ],
                      error: null,
                    }),
                  }),
                }),
              }),
            }),
            insert: async (rows: unknown[]) => {
              insertedBatches.push(rows);
              return { error: null };
            },
          };
        }
        throw new Error(`Tabla no esperada: ${table}`);
      },
    } as unknown as TypedSupabaseClient;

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
        supabase: supabaseStub,
        logger: { log: vi.fn(), warn: vi.fn() },
        now: FIXED_NOW,
      },
    );

    expect(summary.source).toBe('mock');
    expect(summary.audit.totalReceived).toBe(15);
    expect(summary.audit.discardedNullPrice).toBe(1);
    expect(summary.audit.staleOver7Days).toBe(1);
    expect(summary.audit.mappedProducts).toHaveLength(14);
    expect(summary.persistence).toEqual([
      {
        supermarketSlug: 'carrefour',
        storeZoneId: 'zone-sup-carrefour',
        productsUpserted: 7,
        priceRecordsInserted: 6,
        priceRecordsSkippedRecent: 1,
      },
      {
        supermarketSlug: 'dia',
        storeZoneId: 'zone-sup-dia',
        productsUpserted: 7,
        priceRecordsInserted: 7,
        priceRecordsSkippedRecent: 0,
      },
    ]);
    expect(insertedBatches.flat()).toHaveLength(13);
  });
});
