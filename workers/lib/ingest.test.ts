import { describe, expect, it } from 'vitest';
import type { TypedSupabaseClient } from '../../src/lib/supabase';
import { ingestProducts, normalizeRawProduct } from './ingest';
import type { RawSupermarketProduct } from './types';

type MockPriceRow = {
  supermarket_product_id: string;
  price: number;
  unit_price?: number | null;
  base_quantity?: number | null;
  loyalty_price?: number | null;
  promo_type?: string | null;
  recorded_at: string;
};

type SyncRunMutation = {
  id?: string;
  status?: string;
  products_fetched?: number;
  products_upserted?: number;
  prices_inserted?: number;
  error_message?: string | null;
  finished_at?: string | null;
};

function createSupabaseMock(config: {
  existingPrices?: MockPriceRow[];
  filterRecentByCutoff?: boolean;
  failOnProductUpsert?: boolean;
} = {}) {
  const syncRunInserts: SyncRunMutation[] = [];
  const syncRunUpdates: Array<{ id: string; patch: SyncRunMutation }> = [];
  const storeZoneUpserts: Array<Record<string, unknown>> = [];
  const productUpserts: unknown[][] = [];
  const priceInserts: unknown[][] = [];
  let priceSelectCutoffIso: string | null = null;

  const client = {
    from: (table: string) => {
      if (table === 'sync_runs') {
        return {
          insert: (row: SyncRunMutation) => {
            syncRunInserts.push(row);
            return {
              select: () => ({
                single: async () => ({
                  data: { id: 'run-001' },
                  error: null,
                }),
              }),
            };
          },
          update: (patch: SyncRunMutation) => ({
            eq: async (_col: string, id: string) => {
              syncRunUpdates.push({ id, patch });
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
          upsert: (payload: Record<string, unknown>) => {
            storeZoneUpserts.push(payload);
            return {
              select: () => ({
                single: async () => ({
                  data: { id: 'zone-28010' },
                  error: null,
                }),
              }),
            };
          },
        };
      }

      if (table === 'supermarket_products') {
        return {
          upsert: (rows: Array<{ external_sku: string }>) => {
            productUpserts.push(rows);
            return {
              select: async () => {
                if (config.failOnProductUpsert) {
                  return {
                    data: null,
                    error: { message: 'db upsert failed' },
                  };
                }
                return {
                  data: rows.map((r) => ({
                    id: `prod-${r.external_sku}`,
                    external_sku: r.external_sku,
                  })),
                  error: null,
                };
              },
            };
          },
        };
      }

      if (table === 'price_records') {
        return {
          select: () => ({
            eq: () => ({
              in: () => ({
                gte: (_col: string, cutoffIso: string) => {
                  priceSelectCutoffIso = cutoffIso;
                  return {
                    order: async () => {
                      const allRows = config.existingPrices ?? [];
                      const filtered = config.filterRecentByCutoff
                        ? allRows.filter((r) => r.recorded_at >= cutoffIso)
                        : allRows;
                      return { data: filtered, error: null };
                    },
                  };
                },
              }),
            }),
          }),
          insert: async (rows: unknown[]) => {
            priceInserts.push(rows);
            return { error: null };
          },
        };
      }

      throw new Error(`Tabla no esperada en mock: ${table}`);
    },
  } as unknown as TypedSupabaseClient;

  return {
    client,
    syncRunInserts,
    syncRunUpdates,
    storeZoneUpserts,
    productUpserts,
    priceInserts,
    getPriceSelectCutoffIso: () => priceSelectCutoffIso,
  };
}

const SAMPLE_PRODUCT: RawSupermarketProduct = {
  supermarketSlug: 'mercadona',
  externalId: '4241',
  ean: '8480000042410',
  name: 'Leche entera Hacendado 1 L',
  brand: 'Hacendado',
  price: 0.95,
  referencePrice: 0.95,
  referenceFormat: 'L',
  packSizeText: '1 l',
  categoryPath: 'Huevos, leche y mantequilla > Leche',
  imageUrl: 'https://img.example/4241.jpg',
  productUrl: 'https://tienda.mercadona.es/product/4241',
  postalCode: '28010',
};

describe('normalizeRawProduct', () => {
  it('normaliza EAN, marca, packSizeText y formatos de referencia 100 g / 100 ml / dc', () => {
    const normalized = normalizeRawProduct({
      ...SAMPLE_PRODUCT,
      name: 'Orégano Hacendado',
      price: 1.0,
      referencePrice: 4.0,
      referenceFormat: '100 g',
      packSizeText: '0.025 kg',
    });

    expect(normalized).toEqual({
      external_sku: '4241',
      ean_barcode: '8480000042410',
      brand: 'Hacendado',
      raw_name: 'Orégano Hacendado',
      normalized_search_text: 'oregano',
      category_name: 'Huevos, leche y mantequilla > Leche',
      image_url: 'https://img.example/4241.jpg',
      product_url: 'https://tienda.mercadona.es/product/4241',
      net_quantity: 0.025,
      unit_type: 'kg',
      price: 1,
      unit_price: 40,
      source_updated_at: null,
    });
  });

  it('descarta productos con precio inválido o nombre vacío', () => {
    expect(
      normalizeRawProduct({ ...SAMPLE_PRODUCT, price: 0 }),
    ).toBeNull();
    expect(
      normalizeRawProduct({ ...SAMPLE_PRODUCT, name: '   ' }),
    ).toBeNull();
  });

  it('convierte referenceFormat dz y 100 ud a ud, y deja lv/m como no reconocidos', () => {
    const docena = normalizeRawProduct({
      ...SAMPLE_PRODUCT,
      name: 'Huevos camperos',
      price: 2.4,
      referencePrice: 2.4,
      referenceFormat: 'dz',
      packSizeText: '12 ud',
    });
    expect(docena?.unit_type).toBe('ud');
    expect(docena?.unit_price).toBe(0.2);

    const cienUd = normalizeRawProduct({
      ...SAMPLE_PRODUCT,
      name: 'Palillos madera',
      price: 1.5,
      referencePrice: 0.5,
      referenceFormat: '100 ud',
      packSizeText: '300 ud',
    });
    expect(cienUd?.unit_type).toBe('ud');
    expect(cienUd?.unit_price).toBe(0.005);

    const aluminio = normalizeRawProduct({
      ...SAMPLE_PRODUCT,
      name: 'Papel de aluminio Bosque Verde',
      price: 2.25,
      referencePrice: 0.075,
      referenceFormat: 'm',
      packSizeText: '30 m',
    });
    expect(aluminio?.unit_type).toBeNull();
    expect(aluminio?.unit_price).toBeNull();
    expect(aluminio?.unrecognizedReferenceFormat).toBe('m');

    const diaGr = normalizeRawProduct({
      ...SAMPLE_PRODUCT,
      supermarketSlug: 'dia',
      name: 'Percarbonato blanqueante Dia Super Paco 750 g',
      price: 1.65,
      referencePrice: 0.22,
      referenceFormat: '100 GR.',
      packSizeText: null,
    });
    expect(diaGr?.unit_type).toBe('kg');
    expect(diaGr?.unit_price).toBe(2.2);

    const diaMl = normalizeRawProduct({
      ...SAMPLE_PRODUCT,
      supermarketSlug: 'dia',
      name: 'Mascarilla Elvive 310 ml',
      price: 4.95,
      referencePrice: 1.6,
      referenceFormat: '100 ML.',
      packSizeText: null,
    });
    expect(diaMl?.unit_type).toBe('l');
    expect(diaMl?.unit_price).toBe(16);

    const diaLavado = normalizeRawProduct({
      ...SAMPLE_PRODUCT,
      supermarketSlug: 'dia',
      name: 'Detergente líquido marsella Dia Super Paco 61 lavados',
      price: 5.45,
      referencePrice: 0.09,
      referenceFormat: 'LAVADO',
      packSizeText: null,
    });
    expect(diaLavado?.unit_type).toBeNull();
    expect(diaLavado?.unit_price).toBeNull();
    expect(diaLavado?.unrecognizedReferenceFormat).toBe('LAVADO');

    const consumUnit = normalizeRawProduct({
      ...SAMPLE_PRODUCT,
      supermarketSlug: 'consum',
      name: 'Rabanito Bolsa 250 Gr',
      price: 1.3,
      referencePrice: 5.2,
      referenceFormat: '1 Kg',
      packSizeText: null,
    });
    expect(consumUnit?.unit_type).toBe('kg');
    expect(consumUnit?.unit_price).toBe(5.2);

    const consumLv = normalizeRawProduct({
      ...SAMPLE_PRODUCT,
      supermarketSlug: 'consum',
      name: 'Detergente líquido 45 lavados',
      price: 4.5,
      referencePrice: 0.1,
      referenceFormat: '1 Lv',
      packSizeText: null,
    });
    expect(consumLv?.unit_type).toBeNull();
    expect(consumLv?.unit_price).toBeNull();
    expect(consumLv?.unrecognizedReferenceFormat).toBe('1 Lv');

    const aldi100Ml = normalizeRawProduct({
      ...SAMPLE_PRODUCT,
      supermarketSlug: 'aldi',
      name: 'Gel facial Lacura 150 ml',
      price: 2.49,
      referencePrice: 1.66,
      referenceFormat: '100-ml',
      packSizeText: '150 ml unidad',
    });
    expect(aldi100Ml?.unit_type).toBe('l');
    expect(aldi100Ml?.unit_price).toBe(16.6);

    const aldiCaps = normalizeRawProduct({
      ...SAMPLE_PRODUCT,
      supermarketSlug: 'aldi',
      name: 'Café cápsulas Barissimo 16 uds',
      price: 3.2,
      referencePrice: 0.2,
      referenceFormat: 'capsula',
      packSizeText: '16 cápsulas',
    });
    expect(aldiCaps?.unit_type).toBe('ud');
    expect(aldiCaps?.unit_price).toBe(0.2);
  });
});

describe('ingestProducts (escritura diferencial 24 h y circuit breaker)', () => {
  const NOW = new Date('2026-12-05T12:00:00.000Z');

  it('NO inserta en price_records si el precio no cambia en menos de 24 h', async () => {
    const twoHoursAgo = new Date(NOW.getTime() - 2 * 60 * 60 * 1000).toISOString();
    const mock = createSupabaseMock({
      existingPrices: [
        {
          supermarket_product_id: 'prod-4241',
          price: 0.95,
          unit_price: 0.95,
          recorded_at: twoHoursAgo,
        },
      ],
      filterRecentByCutoff: true,
    });

    const result = await ingestProducts(mock.client, [SAMPLE_PRODUCT], {
      supermarketSlug: 'mercadona',
      postalCode: '28010',
      externalStoreId: 'mad1',
      now: NOW,
    });

    expect(result.status).toBe('ok');
    expect(result.circuitBreakerTriggered).toBe(false);
    expect(result.productsUpserted).toBe(1);
    expect(result.pricesInserted).toBe(0);
    expect(result.pricesSkippedUnchanged).toBe(1);
    expect(mock.priceInserts).toHaveLength(0);
    expect(mock.syncRunUpdates).toHaveLength(1);
    expect(mock.syncRunUpdates[0]?.patch).toMatchObject({
      status: 'ok',
      products_upserted: 1,
      prices_inserted: 0,
    });
  });

  it('SÍ inserta en price_records si el precio cambia dentro de las últimas 24 h', async () => {
    const twoHoursAgo = new Date(NOW.getTime() - 2 * 60 * 60 * 1000).toISOString();
    const mock = createSupabaseMock({
      existingPrices: [
        {
          supermarket_product_id: 'prod-4241',
          price: 0.95,
          unit_price: 0.95,
          recorded_at: twoHoursAgo,
        },
      ],
      filterRecentByCutoff: true,
    });

    const updatedProduct: RawSupermarketProduct = {
      ...SAMPLE_PRODUCT,
      price: 1.05,
      referencePrice: 1.05,
    };

    const result = await ingestProducts(mock.client, [updatedProduct], {
      supermarketSlug: 'mercadona',
      postalCode: '28010',
      externalStoreId: 'mad1',
      now: NOW,
    });

    expect(result.status).toBe('ok');
    expect(result.pricesInserted).toBe(1);
    expect(result.pricesSkippedUnchanged).toBe(0);
    expect(mock.priceInserts).toHaveLength(1);
    expect(mock.syncRunUpdates[0]?.patch).toMatchObject({
      status: 'ok',
      prices_inserted: 1,
    });
  });

  it('SÍ inserta en price_records si pasaron más de 24 h aunque el precio sea idéntico', async () => {
    const twentyFiveHoursAgo = new Date(
      NOW.getTime() - 25 * 60 * 60 * 1000,
    ).toISOString();

    // Incluso si un mock/consulta devolviera filas con >24 h, el pipeline verifica la ventana en memoria.
    const mock = createSupabaseMock({
      existingPrices: [
        {
          supermarket_product_id: 'prod-4241',
          price: 0.95,
          unit_price: 0.95,
          recorded_at: twentyFiveHoursAgo,
        },
      ],
      filterRecentByCutoff: false,
    });

    const result = await ingestProducts(mock.client, [SAMPLE_PRODUCT], {
      supermarketSlug: 'mercadona',
      postalCode: '28010',
      externalStoreId: 'mad1',
      now: NOW,
    });

    expect(mock.getPriceSelectCutoffIso()).toBe(
      new Date(NOW.getTime() - 24 * 60 * 60 * 1000).toISOString(),
    );
    expect(result.status).toBe('ok');
    expect(result.pricesInserted).toBe(1);
    expect(result.pricesSkippedUnchanged).toBe(0);
    expect(mock.priceInserts).toHaveLength(1);
  });

  it('activa circuit breaker si products.length === 0: no modifica datos previos y marca sync_runs=error', async () => {
    const mock = createSupabaseMock();

    const result = await ingestProducts(mock.client, [], {
      supermarketSlug: 'mercadona',
      postalCode: '28010',
      externalStoreId: 'mad1',
      now: NOW,
    });

    expect(result.status).toBe('error');
    expect(result.circuitBreakerTriggered).toBe(true);
    expect(result.productsUpserted).toBe(0);
    expect(result.pricesInserted).toBe(0);
    expect(result.errorMessage).toMatch(/Circuit breaker/i);
    expect(mock.productUpserts).toHaveLength(0);
    expect(mock.priceInserts).toHaveLength(0);
    expect(mock.syncRunInserts).toHaveLength(1);
    expect(mock.syncRunUpdates).toHaveLength(1);
    expect(mock.syncRunUpdates[0]?.patch).toMatchObject({
      status: 'error',
      products_upserted: 0,
      prices_inserted: 0,
    });
  });

  it('marca sync_runs como error y relanza si falla el upsert en Supabase', async () => {
    const mock = createSupabaseMock({ failOnProductUpsert: true });

    await expect(
      ingestProducts(mock.client, [SAMPLE_PRODUCT], {
        supermarketSlug: 'mercadona',
        postalCode: '28010',
        now: NOW,
      }),
    ).rejects.toThrow(/db upsert failed/);

    expect(mock.syncRunUpdates).toHaveLength(1);
    expect(mock.syncRunUpdates[0]?.patch).toMatchObject({
      status: 'error',
      error_message: expect.stringContaining('db upsert failed'),
    });
  });

  it('persiste base_quantity y campos opcionales de promo/club en price_records', async () => {
    const mock = createSupabaseMock();

    const promoProduct: RawSupermarketProduct = {
      ...SAMPLE_PRODUCT,
      loyaltyPrice: 0.85,
      promoType: '2nd_50_pct',
      promoMinUnits: 2,
      validUntil: '2026-12-31T23:59:59.000Z',
    };

    const result = await ingestProducts(mock.client, [promoProduct], {
      supermarketSlug: 'mercadona',
      postalCode: '28010',
      externalStoreId: 'mad1',
      now: NOW,
    });

    expect(result.status).toBe('ok');
    expect(result.pricesInserted).toBe(1);
    expect(mock.priceInserts[0]?.[0]).toMatchObject({
      supermarket_product_id: 'prod-4241',
      price: 0.95,
      unit_price: 0.95,
      base_quantity: 1,
      loyalty_price: 0.85,
      promo_type: '2nd_50_pct',
      promo_min_units: 2,
      valid_until: '2026-12-31T23:59:59.000Z',
    });
  });

  it('inserta nuevo price_record dentro de 24 h si baja base_quantity aunque el precio de envase sea idéntico (reduflación)', async () => {
    const twoHoursAgo = new Date(
      NOW.getTime() - 2 * 60 * 60 * 1000,
    ).toISOString();
    const mock = createSupabaseMock({
      existingPrices: [
        {
          supermarket_product_id: 'prod-4241',
          price: 1.5,
          unit_price: 3.0,
          base_quantity: 0.5,
          recorded_at: twoHoursAgo,
        },
      ],
      filterRecentByCutoff: true,
    });

    const shrunkProduct: RawSupermarketProduct = {
      ...SAMPLE_PRODUCT,
      name: 'Galletas María 450 g',
      price: 1.5,
      referencePrice: 3.0,
      referenceFormat: 'kg',
      packSizeText: '450 g',
    };

    const result = await ingestProducts(mock.client, [shrunkProduct], {
      supermarketSlug: 'mercadona',
      postalCode: '28010',
      now: NOW,
    });

    expect(result.pricesInserted).toBe(1);
    expect(result.pricesSkippedUnchanged).toBe(0);
    expect(mock.priceInserts[0]?.[0]).toMatchObject({
      price: 1.5,
      base_quantity: 0.45,
      data_origin: 'ecommerce_api',
    });
  });

  it('propaga data_origin desde el producto o defaultDataOrigin en price_records', async () => {
    const mock = createSupabaseMock();
    const openPricesItem: RawSupermarketProduct = {
      ...SAMPLE_PRODUCT,
      externalId: 'op-1',
      dataOrigin: 'open_prices',
    };
    const fallbackItem: RawSupermarketProduct = {
      ...SAMPLE_PRODUCT,
      externalId: 'op-2',
    };

    const result = await ingestProducts(
      mock.client,
      [openPricesItem, fallbackItem],
      {
        supermarketSlug: 'carrefour',
        postalCode: '28010',
        defaultDataOrigin: 'aggregator_apify',
        now: NOW,
      },
    );

    expect(result.status).toBe('ok');
    expect(result.pricesInserted).toBe(2);
    expect(mock.priceInserts[0]?.[0]).toMatchObject({
      supermarket_product_id: 'prod-op-1',
      data_origin: 'open_prices',
    });
    expect(mock.priceInserts[0]?.[1]).toMatchObject({
      supermarket_product_id: 'prod-op-2',
      data_origin: 'aggregator_apify',
    });
  });

  it('inserta nuevo price_record dentro de 24 h si cambia valid_until (transición oferta semanal ↔ catálogo fijo)', async () => {
    const twoHoursAgo = new Date(
      NOW.getTime() - 2 * 60 * 60 * 1000,
    ).toISOString();
    const mock = createSupabaseMock({
      existingPrices: [
        {
          supermarket_product_id: 'prod-4241',
          price: 0.95,
          unit_price: 0.95,
          base_quantity: 1,
          valid_until: '2026-12-06T22:59:59.000Z',
          recorded_at: twoHoursAgo,
        } as unknown as {
          supermarket_product_id: string;
          price: number;
          unit_price: number | null;
          recorded_at: string;
        },
      ],
      filterRecentByCutoff: true,
    });

    const permanentProduct: RawSupermarketProduct = {
      ...SAMPLE_PRODUCT,
      dataOrigin: 'web_catalog',
      validUntil: null,
    };

    const result = await ingestProducts(mock.client, [permanentProduct], {
      supermarketSlug: 'aldi',
      postalCode: '28010',
      now: NOW,
    });

    expect(result.pricesInserted).toBe(1);
    expect(result.pricesSkippedUnchanged).toBe(0);
    expect(mock.priceInserts[0]?.[0]).toMatchObject({
      supermarket_product_id: 'prod-4241',
      data_origin: 'web_catalog',
    });
  });

  it('omite inserción duplicada en 24 h cuando valid_until coincide en instante aunque PostgreSQL use +00:00 y JS use .000Z', async () => {
    const twoHoursAgo = new Date(
      NOW.getTime() - 2 * 60 * 60 * 1000,
    ).toISOString();
    const mock = createSupabaseMock({
      existingPrices: [
        {
          supermarket_product_id: 'prod-4241',
          price: 0.95,
          unit_price: 0.95,
          base_quantity: 1,
          valid_until: '2026-12-13T22:59:59+00:00',
          recorded_at: twoHoursAgo,
        } as unknown as {
          supermarket_product_id: string;
          price: number;
          unit_price: number | null;
          recorded_at: string;
        },
      ],
      filterRecentByCutoff: true,
    });

    const weeklyOffer: RawSupermarketProduct = {
      ...SAMPLE_PRODUCT,
      dataOrigin: 'weekly_offer',
      validUntil: '2026-12-13T22:59:59.000Z',
    };

    const result = await ingestProducts(mock.client, [weeklyOffer], {
      supermarketSlug: 'lidl',
      postalCode: '28010',
      now: NOW,
    });

    expect(result.pricesInserted).toBe(0);
    expect(result.pricesSkippedUnchanged).toBe(1);
  });

  it('omite external_store_id en store_zones.upsert cuando options.externalStoreId es undefined para no sobrescribir tiendas existentes', async () => {
    const mock = createSupabaseMock();

    await ingestProducts(mock.client, [SAMPLE_PRODUCT], {
      supermarketSlug: 'mercadona',
      postalCode: '28010',
      now: NOW,
    });

    expect(mock.storeZoneUpserts).toHaveLength(1);
    expect(mock.storeZoneUpserts[0]).toEqual({
      supermarket_id: 'sup-mercadona',
      postal_code: '28010',
    });
    expect('external_store_id' in (mock.storeZoneUpserts[0] ?? {})).toBe(false);
  });
});
