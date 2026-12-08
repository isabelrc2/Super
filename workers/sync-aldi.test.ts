import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { TypedSupabaseClient } from '../src/lib/supabase';
import {
  ALDI_ORIGIN,
  AldiAntiBotError,
  extractAldiCategoryPaths,
  extractAldiOffersHits,
  mapAldiHitToRawProduct,
  parseAldiCliArgs,
  parseAldiNextData,
  resolveAldiRegion,
  syncAldi,
  type FetchLike,
} from './sync-aldi';

const FIXTURES_DIR = resolve(__dirname, 'fixtures');
const CATEGORIES_HTML = readFileSync(
  resolve(FIXTURES_DIR, 'aldi-categories.html'),
  'utf8',
);
const CATEGORY_PAGE_HTML = readFileSync(
  resolve(FIXTURES_DIR, 'aldi-category-page.html'),
  'utf8',
);
const OFFERS_HTML = readFileSync(
  resolve(FIXTURES_DIR, 'aldi-offers.html'),
  'utf8',
);

const NOW = new Date('2026-12-08T12:00:00.000Z');

function makeHtmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}

function createAldiSupabaseMock() {
  const productUpserts: unknown[] = [];
  const priceInserts: unknown[] = [];
  const syncRunInserts: unknown[] = [];
  const syncRunUpdates: unknown[] = [];

  const client = {
    from: (table: string) => {
      if (table === 'sync_runs') {
        return {
          insert: (row: unknown) => {
            syncRunInserts.push(row);
            return {
              select: () => ({
                single: async () => ({
                  data: { id: 'run-aldi-1' },
                  error: null,
                }),
              }),
            };
          },
          update: (patch: unknown) => ({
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
              single: async () => ({ data: { id: 'sup-aldi' }, error: null }),
            }),
          }),
        };
      }
      if (table === 'store_zones') {
        return {
          upsert: () => ({
            select: () => ({
              single: async () => ({
                data: { id: 'zone-aldi-28010' },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === 'supermarket_products') {
        return {
          upsert: (rows: Array<{ external_sku: string }>) => {
            productUpserts.push(...rows);
            return {
              select: async () => ({
                data: rows.map((r) => ({
                  id: `prod-${r.external_sku}`,
                  external_sku: r.external_sku,
                })),
                error: null,
              }),
            };
          },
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
          insert: async (rows: unknown[]) => {
            priceInserts.push(...rows);
            return { error: null };
          },
        };
      }
      throw new Error(`Tabla inesperada en mock: ${table}`);
    },
  } as unknown as TypedSupabaseClient;

  return {
    client,
    productUpserts,
    priceInserts,
    syncRunInserts,
    syncRunUpdates,
  };
}

describe('workers/sync-aldi', () => {
  it('parsea argumentos CLI y resuelve la región por CP', () => {
    expect(parseAldiCliArgs([])).toEqual({
      postalCode: '28010',
      limitCategories: undefined,
      skipOffers: false,
      onlyOffers: false,
      dryRun: false,
      forcePrices: false,
    });

    expect(
      parseAldiCliArgs([
        '--cp=07001',
        '--limit-categories=3',
        '--skip-offers',
        '--dry-run',
      ]),
    ).toEqual({
      postalCode: '07001',
      limitCategories: 3,
      skipOffers: true,
      onlyOffers: false,
      dryRun: true,
      forcePrices: false,
    });

    expect(resolveAldiRegion('28010')).toBe('pen');
    expect(resolveAldiRegion('07001')).toBe('bal');
    expect(resolveAldiRegion('35001')).toBe('can');
    expect(resolveAldiRegion('38001')).toBe('can');
    expect(() => parseAldiCliArgs(['--cp=123'])).toThrow(/inválido/i);
  });

  it('extrae categorías de supermercado excluyendo juguetes, bazar, marcas y verano', () => {
    const parsed = parseAldiNextData(CATEGORIES_HTML);
    const paths = extractAldiCategoryPaths(parsed);
    expect(paths).toEqual([
      '/productos/lacteos-y-huevos',
      '/productos/despensa',
    ]);
  });

  it('mapea productos de catálogo fijo (web_catalog) con validUntil=null y descarta no disponibles/recall', () => {
    const parsed = parseAldiNextData(CATEGORY_PAGE_HTML);
    const mapped = parsed.algoliaHits
      .map((hit) =>
        mapAldiHitToRawProduct(hit, {
          postalCode: '28010',
          mode: 'web_catalog',
          now: NOW,
        }),
      )
      .filter((item): item is NonNullable<typeof item> => item !== null);

    expect(mapped).toHaveLength(3);
    expect(mapped[0]).toMatchObject({
      supermarketSlug: 'aldi',
      externalId: '872200',
      name: 'Leche entera sin lactosa MILSANI',
      brand: 'MILSANI',
      price: 1.03,
      packSizeText: '1 l unidad',
      validUntil: null,
      dataOrigin: 'web_catalog',
      productUrl: `${ALDI_ORIGIN}/producto/leche-entera-sin-lactosa-872200.html`,
    });
    expect(mapped[2]).toMatchObject({
      externalId: '81800',
      brand: 'BARISSIMO',
      referencePrice: 0.32,
      referenceFormat: '100-ml',
      dataOrigin: 'web_catalog',
    });
  });

  it('mapea ofertas semanales vigentes (weekly_offer) y descarta bazar, futuras y caducadas', () => {
    const parsed = parseAldiNextData(OFFERS_HTML);
    const hits = extractAldiOffersHits(parsed);
    const mapped = hits
      .map((hit) =>
        mapAldiHitToRawProduct(hit, {
          postalCode: '28010',
          mode: 'weekly_offer',
          now: NOW,
        }),
      )
      .filter((item): item is NonNullable<typeof item> => item !== null);

    // 3 activas (81600, 116901, 872200); excluye 500001 (caducada), 500002 (futura) y 700001 (bazar UP2FASHION)
    expect(mapped.map((m) => m.externalId)).toEqual([
      '81600',
      '116901',
      '872200',
    ]);
    expect(mapped[1]).toMatchObject({
      externalId: '116901',
      name: 'Café soluble natural NESCAFÉ',
      brand: 'NESCAFÉ',
      price: 12.99,
      referencePrice: 32.48,
      referenceFormat: 'kg',
      packSizeText: 'pack de 2 x 200 g',
      promoType: 'pack_discount',
      dataOrigin: 'weekly_offer',
    });
    expect(mapped[1]?.validUntil).toBe('2026-12-15T22:59:59.000Z');
  });

  it('fusiona catálogo fijo y ofertas semanales prevaleciendo la oferta activa y persiste vía ingestProducts', async () => {
    const mockDb = createAldiSupabaseMock();
    const fetchMock: FetchLike = async (input) => {
      const url = String(input);
      if (url.endsWith('/productos.html')) {
        return makeHtmlResponse(CATEGORIES_HTML);
      }
      if (url.endsWith('/productos/lacteos-y-huevos.html')) {
        return makeHtmlResponse(CATEGORY_PAGE_HTML);
      }
      if (url.endsWith('/ofertas.html')) {
        return makeHtmlResponse(OFFERS_HTML);
      }
      return makeHtmlResponse('not found', 404);
    };

    const summary = await syncAldi(
      {
        postalCode: '28010',
        limitCategories: 1,
        skipOffers: false,
        onlyOffers: false,
        dryRun: false,
        forcePrices: false,
      },
      {
        supabase: mockDb.client,
        fetchFn: fetchMock,
        sleepFn: async () => {},
        logger: { log: vi.fn(), warn: vi.fn() },
        now: NOW,
      },
    );

    expect(summary.externalStoreId).toBe('aldi:pen');
    expect(summary.catalogProductsFetched).toBe(3);
    expect(summary.offerProductsFetched).toBe(3);
    // 872200 aparece en catálogo (1.03) y en oferta activa (0.89) -> 5 únicos en total
    expect(summary.productsDeduplicated).toBe(5);
    expect(summary.ingest?.status).toBe('ok');
    expect(summary.ingest?.productsUpserted).toBe(5);
    expect(summary.ingest?.pricesInserted).toBe(5);

    const lecheRecord = (
      mockDb.priceInserts as Array<{
        supermarket_product_id: string;
        price: number;
        data_origin: string;
        valid_until?: string;
      }>
    ).find((r) => r.supermarket_product_id === 'prod-872200');
    expect(lecheRecord).toMatchObject({
      price: 0.89,
      data_origin: 'weekly_offer',
      valid_until: '2026-12-13T22:59:59.000Z',
    });

    const myvayRecord = (
      mockDb.priceInserts as Array<{
        supermarket_product_id: string;
        price: number;
        data_origin: string;
        valid_until?: string | null;
      }>
    ).find((r) => r.supermarket_product_id === 'prod-970000');
    expect(myvayRecord).toMatchObject({
      price: 1.05,
      data_origin: 'web_catalog',
    });
    expect(myvayRecord?.valid_until).toBeUndefined();
  });

  it('aborta limpiamente ante reto anti-bot/CAPTCHA y registra el fallo en sync_runs', async () => {
    const mockDb = createAldiSupabaseMock();
    const fetchMock: FetchLike = async () =>
      makeHtmlResponse(
        '<html><body><div class="cf-turnstile">Verify you are human</div></body></html>',
        200,
      );

    await expect(
      syncAldi(
        {
          postalCode: '28010',
          skipOffers: false,
          onlyOffers: false,
          dryRun: false,
          forcePrices: false,
        },
        {
          supabase: mockDb.client,
          fetchFn: fetchMock,
          sleepFn: async () => {},
          logger: { log: vi.fn(), warn: vi.fn() },
          now: NOW,
        },
      ),
    ).rejects.toThrow(AldiAntiBotError);

    expect(mockDb.syncRunInserts).toHaveLength(1);
    expect(mockDb.syncRunInserts[0]).toMatchObject({
      supermarket_slug: 'aldi',
      postal_code: '28010',
      status: 'error',
    });
  });
});
