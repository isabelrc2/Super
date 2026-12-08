import { describe, expect, it, vi } from 'vitest';
import type { TypedSupabaseClient } from '../src/lib/supabase';
import {
  mapOpenPricesRecords,
  parseOpenPricesCliArgs,
  resolveOpenPricesSupermarketSlug,
  runOpenPricesSync,
  scoreOpenPricesLocationRelevance,
  type CatalogEanIndex,
  type OpenPricesRecord,
} from './sync-open-prices';

const FIXED_NOW = new Date('2026-12-08T12:00:00Z');

function createIngestSupabaseStub() {
  const insertedSyncRuns: Array<Record<string, unknown>> = [];
  const updatedSyncRuns: Array<{ id: string; patch: Record<string, unknown> }> =
    [];
  const insertedPriceBatches: Array<Array<Record<string, unknown>>> = [];
  let runSeq = 0;

  const supabase = {
    from: (table: string) => {
      if (table === 'sync_runs') {
        return {
          insert: (row: Record<string, unknown>) => {
            runSeq += 1;
            const id = `op-run-${runSeq}`;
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
              single: async () => ({ data: { id: `sup-${slug}` }, error: null }),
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
                  order: async () => ({ data: [], error: null }),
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
      throw new Error(`Tabla inesperada en mock: ${table}`);
    },
  } as unknown as TypedSupabaseClient;

  return {
    supabase,
    insertedSyncRuns,
    updatedSyncRuns,
    insertedPriceBatches,
  };
}

describe('parseOpenPricesCliArgs', () => {
  it('soporta valores por defecto, --cp, --max-age-days, --supermarket y --fixture', () => {
    expect(parseOpenPricesCliArgs([])).toEqual({
      postalCode: '28010',
      maxAgeDays: 90,
      maxPages: 10,
      dryRun: false,
      forcePrices: false,
    });

    expect(
      parseOpenPricesCliArgs([
        '--cp=08001',
        '--max-age-days=30',
        '--max-pages=3',
        '--supermarket=hipercor',
        '--fixture=workers/fixtures/open-prices-sample.json',
        '--dry-run',
      ]),
    ).toEqual({
      postalCode: '08001',
      maxAgeDays: 30,
      maxPages: 3,
      dryRun: true,
      forcePrices: false,
      supermarket: 'eci',
      fixture: 'workers/fixtures/open-prices-sample.json',
    });

    expect(() => parseOpenPricesCliArgs(['--supermarket=mercadona'])).toThrow(
      /no soportado/i,
    );
    expect(() => parseOpenPricesCliArgs(['--max-age-days=0'])).toThrow(
      /inválido/i,
    );
  });
});

describe('resolveOpenPricesSupermarketSlug & scoreOpenPricesLocationRelevance', () => {
  it('identifica tiendas OSM en España y tiendas ONLINE .es, descartando otros países y cadenas directas', () => {
    expect(
      resolveOpenPricesSupermarketSlug({
        id: 1,
        type: 'OSM',
        osm_name: 'Carrefour Express',
        osm_address_country_code: 'ES',
      }),
    ).toBe('carrefour');
    expect(
      resolveOpenPricesSupermarketSlug({
        id: 2,
        type: 'OSM',
        osm_name: 'Mi Alcampo',
        osm_address_country_code: 'ES',
      }),
    ).toBe('alcampo');
    expect(
      resolveOpenPricesSupermarketSlug({
        id: 3,
        type: 'ONLINE',
        website_url: 'https://www.elcorteingles.es',
      }),
    ).toBe('eci');
    expect(
      resolveOpenPricesSupermarketSlug({
        id: 4,
        type: 'OSM',
        osm_name: 'Lidl',
        osm_address_country_code: 'ES',
      }),
    ).toBe('lidl');
    expect(
      resolveOpenPricesSupermarketSlug({
        id: 5,
        type: 'OSM',
        osm_name: 'ALDI',
        osm_address_country_code: 'ES',
      }),
    ).toBe('aldi');
    expect(
      resolveOpenPricesSupermarketSlug({
        id: 6,
        type: 'ONLINE',
        website_url: 'https://www.carrefour.fr',
      }),
    ).toBeNull();
    expect(
      resolveOpenPricesSupermarketSlug({
        id: 7,
        type: 'OSM',
        osm_name: 'Mercadona',
        osm_address_country_code: 'ES',
      }),
    ).toBeNull();
  });

  it('prioriza CP exacto (3) sobre provincia/Madrid (2) y resto de España (1)', () => {
    expect(
      scoreOpenPricesLocationRelevance(
        { id: 1, osm_address_postcode: '28010' },
        '28010',
      ),
    ).toBe(3);
    expect(
      scoreOpenPricesLocationRelevance(
        { id: 2, osm_address_postcode: '28944' },
        '28010',
      ),
    ).toBe(2);
    expect(
      scoreOpenPricesLocationRelevance(
        { id: 3, osm_address_postcode: '08001' },
        '28010',
      ),
    ).toBe(1);
  });
});

describe('mapOpenPricesRecords', () => {
  it('prioriza CP 28010, enriquece por EAN del catálogo, reutiliza SKU existente y mapea LOYALTY_PROGRAM', () => {
    const records: OpenPricesRecord[] = [
      {
        id: 1,
        product_code: '8410100001012',
        price: 1.29,
        currency: 'EUR',
        date: '2026-12-06',
        location: {
          id: 6181,
          type: 'OSM',
          osm_name: 'Carrefour',
          osm_address_postcode: '17800',
          osm_address_country_code: 'ES',
        },
        product: { product_name: 'Leche entera', quantity: '1 L' },
      },
      {
        id: 2,
        product_code: '8410100001012',
        price: 1.15,
        currency: 'EUR',
        date: '2026-12-05',
        location: {
          id: 5300,
          type: 'OSM',
          osm_name: 'Carrefour Market',
          osm_address_postcode: '28010',
          osm_address_country_code: 'ES',
        },
        product: { product_name: 'Leche entera', quantity: '1 L' },
      },
      {
        id: 3,
        product_code: '8480017255488',
        price: 6.45,
        price_is_discounted: true,
        price_without_discount: 7.95,
        discount_type: 'LOYALTY_PROGRAM',
        currency: 'EUR',
        date: '2026-12-04',
        location: {
          id: 5300,
          type: 'OSM',
          osm_name: 'Carrefour Market',
          osm_address_postcode: '28010',
          osm_address_country_code: 'ES',
        },
        product: {
          product_name: 'Aceite de oliva virgen extra',
          brands: 'Carrefour',
          product_quantity: 1,
          product_quantity_unit: 'l',
        },
      },
    ];

    const catalogIndex: CatalogEanIndex = {
      byEan: new Map([
        [
          '8410100001012',
          {
            name: 'Leche entera Central Lechera Asturiana 1 L',
            brand: 'Central Lechera Asturiana',
            packSizeText: '1 L',
            categoryName: 'Lácteos',
            imageUrl: 'https://cdn.example/leche.jpg',
            fromSupermarketProduct: true,
          },
        ],
      ]),
      existingSkuBySlugAndEan: new Map([
        ['carrefour:8410100001012', 'CRF-EXISTENTE-01'],
      ]),
    };

    const mapped = mapOpenPricesRecords(records, {
      postalCode: '28010',
      maxAgeDays: 90,
      catalogIndex,
      now: FIXED_NOW,
    });

    expect(mapped.rawProductsBySlug.carrefour).toHaveLength(2);
    expect(mapped.matchedCatalogEanCount).toBe(1);

    const leche = mapped.rawProductsBySlug.carrefour.find(
      (p) => p.ean === '8410100001012',
    );
    expect(leche).toMatchObject({
      externalId: 'CRF-EXISTENTE-01',
      price: 1.15, // CP 28010 gana a Girona 17800 dentro del tier <=30d
      name: 'Leche entera Central Lechera Asturiana 1 L',
      brand: 'Central Lechera Asturiana',
      dataOrigin: 'open_prices',
    });

    const aceite = mapped.rawProductsBySlug.carrefour.find(
      (p) => p.ean === '8480017255488',
    );
    expect(aceite).toMatchObject({
      externalId: 'openprices:8480017255488',
      price: 7.95,
      loyaltyPrice: 6.45,
      dataOrigin: 'open_prices',
    });
  });
});

describe('runOpenPricesSync', () => {
  it('persiste con data_origin=open_prices desde fixture y omite cadenas sin registros sin crear error en sync_runs', async () => {
    const stub = createIngestSupabaseStub();
    const logger = { log: vi.fn(), warn: vi.fn() };

    const summary = await runOpenPricesSync(
      {
        postalCode: '28010',
        maxAgeDays: 90,
        maxPages: 2,
        dryRun: false,
        forcePrices: false,
        fixture: 'workers/fixtures/open-prices-sample.json',
      },
      {
        supabase: stub.supabase,
        catalogIndex: {
          byEan: new Map(),
          existingSkuBySlugAndEan: new Map(),
        },
        logger,
        now: FIXED_NOW,
      },
    );

    expect(summary.source).toBe('fixture');
    expect(summary.skippedEmptySlugs).toEqual([]);
    expect(summary.persistence).toHaveLength(5);
    expect(summary.persistence?.every((r) => r.status === 'ok')).toBe(true);

    const allInsertedPrices = stub.insertedPriceBatches.flat();
    expect(allInsertedPrices.length).toBe(6);
    expect(
      allInsertedPrices.every((row) => row.data_origin === 'open_prices'),
    ).toBe(true);
  });

  it('omite sin escribir sync_runs con error cuando una cadena tiene 0 precios recientes', async () => {
    const stub = createIngestSupabaseStub();
    const logger = { log: vi.fn(), warn: vi.fn() };

    const summary = await runOpenPricesSync(
      {
        postalCode: '28010',
        maxAgeDays: 5, // en el fixture solo hay precios <=5d para carrefour y lidl
        maxPages: 1,
        dryRun: false,
        forcePrices: false,
        fixture: 'workers/fixtures/open-prices-sample.json',
      },
      {
        supabase: stub.supabase,
        catalogIndex: {
          byEan: new Map(),
          existingSkuBySlugAndEan: new Map(),
        },
        logger,
        now: FIXED_NOW,
      },
    );

    expect(summary.skippedEmptySlugs).toEqual(['alcampo', 'eci', 'aldi']);
    expect(summary.persistence).toHaveLength(2);
    expect(stub.insertedSyncRuns).toHaveLength(2);
    expect(
      stub.updatedSyncRuns.every((u) => u.patch.status === 'ok'),
    ).toBe(true);
  });
});
