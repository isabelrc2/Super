import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/auth', () => ({
  getOptionalUser: vi.fn(),
}));

import { GET as eanGet } from '@/app/api/products/ean/[ean]/route';
import { POST as reportPricePost } from '@/app/api/products/ean/[ean]/report-price/route';
import { getOptionalUser } from '@/lib/auth';
import {
  buildEanLookupCandidates,
  computeAisleSummary,
  EanScannerServiceError,
  isValidEanCode,
  lookupProductByEan,
  normalizeEanCode,
  reportAislePriceForEan,
  type EanStoreOffer,
} from '@/lib/ean-scanner-service';
import type { ProductPriceTrendRow, TypedSupabaseClient } from '@/lib/supabase';

type QueryFilter =
  | { type: 'eq'; column: string; value: unknown }
  | { type: 'in'; column: string; values: unknown[] }
  | { type: 'gte'; column: string; value: string };

type MockDb = {
  supermarkets: Array<Record<string, unknown>>;
  store_zones: Array<Record<string, unknown>>;
  supermarket_products: Array<Record<string, unknown>>;
  canonical_products: Array<Record<string, unknown>>;
  price_records: Array<Record<string, unknown>>;
  trends: ProductPriceTrendRow[];
};

function createMockSupabase(db: MockDb): TypedSupabaseClient {
  const makeBuilder = (table: keyof Omit<MockDb, 'trends'>) => {
    const filters: QueryFilter[] = [];
    let orderBy: { column: string; ascending: boolean } | null = null;
    let limitCount: number | null = null;

    const execute = async () => {
      let rows = [...db[table]];
      for (const f of filters) {
        if (f.type === 'eq') {
          rows = rows.filter((row) => row[f.column] === f.value);
        } else if (f.type === 'in') {
          const allowed = new Set(f.values);
          rows = rows.filter((row) => allowed.has(row[f.column]));
        } else if (f.type === 'gte') {
          rows = rows.filter((row) => {
            const val = row[f.column];
            return typeof val === 'string' && val >= f.value;
          });
        }
      }
      if (orderBy) {
        const { column, ascending } = orderBy;
        rows.sort((a, b) => {
          const av = String(a[column] ?? '');
          const bv = String(b[column] ?? '');
          return ascending ? av.localeCompare(bv) : bv.localeCompare(av);
        });
      }
      if (limitCount !== null) {
        rows = rows.slice(0, limitCount);
      }
      return { data: rows, error: null };
    };

    const builder = {
      select: () => builder,
      eq: (column: string, value: unknown) => {
        filters.push({ type: 'eq', column, value });
        return builder;
      },
      in: (column: string, values: unknown[]) => {
        filters.push({ type: 'in', column, values });
        return builder;
      },
      or: () => builder,
      gte: (column: string, value: string) => {
        filters.push({ type: 'gte', column, value });
        return builder;
      },
      order: (column: string, opts?: { ascending?: boolean }) => {
        orderBy = { column, ascending: opts?.ascending ?? true };
        return builder;
      },
      limit: (count: number) => {
        limitCount = count;
        return builder;
      },
      then: (
        resolve: (value: { data: unknown[]; error: null }) => unknown,
        reject?: (reason: unknown) => unknown,
      ) => execute().then(resolve, reject),
    };

    return builder;
  };

  return {
    from: (table: keyof Omit<MockDb, 'trends'>) => makeBuilder(table),
    rpc: vi.fn(async (_fn: string, args?: { product_ids?: string[] | null }) => {
      const ids = args?.product_ids ? new Set(args.product_ids) : null;
      const rows = ids
        ? db.trends.filter((t) => ids.has(t.supermarket_product_id))
        : db.trends;
      return { data: rows, error: null };
    }),
  } as unknown as TypedSupabaseClient;
}

describe('normalizeEanCode, isValidEanCode y buildEanLookupCandidates', () => {
  it('normaliza espacios/guiones y acepta EAN-8, UPC-A (12), EAN-13 y GTIN-14', () => {
    expect(normalizeEanCode(' 8411-0906 17306 ')).toBe('8411090617306');
    expect(isValidEanCode('8411090617306')).toBe(true);
    expect(isValidEanCode('12345678')).toBe(true);
    expect(isValidEanCode('0123456789012')).toBe(true);
    expect(isValidEanCode('1234567')).toBe(false);
    expect(isValidEanCode('841109061730A')).toBe(false);
  });

  it('expande variantes UPC-A 12 ↔ EAN-13 con cero inicial y rechaza EAN inválidos', () => {
    expect(buildEanLookupCandidates('123456789012')).toEqual([
      '123456789012',
      '0123456789012',
    ]);
    expect(buildEanLookupCandidates('0123456789012')).toEqual([
      '0123456789012',
      '123456789012',
    ]);
    expect(buildEanLookupCandidates('8411090617306')).toEqual([
      '8411090617306',
    ]);
    expect(() => buildEanLookupCandidates('abc')).toThrowError(
      EanScannerServiceError,
    );
  });
});

describe('lookupProductByEan', () => {
  const NOW = new Date('2026-12-05T12:00:00.000Z');

  const baseDb = (): MockDb => ({
    supermarkets: [
      {
        id: 'sup-consum',
        slug: 'consum',
        name: 'Consum',
        data_source: 'direct_internal_api',
      },
      {
        id: 'sup-mercadona',
        slug: 'mercadona',
        name: 'Mercadona',
        data_source: 'direct_internal_api',
      },
    ],
    store_zones: [
      {
        id: 'zone-consum',
        supermarket_id: 'sup-consum',
        postal_code: '28010',
        external_store_id: '100',
      },
      {
        id: 'zone-mercadona',
        supermarket_id: 'sup-mercadona',
        postal_code: '28010',
        external_store_id: 'mad1',
      },
    ],
    canonical_products: [
      {
        id: 'canon-aguila',
        canonical_key: 'cerveza-el-aguila-limon-33cl',
        canonical_name: 'Cerveza sin filtrar limón El Águila',
        brand: 'El Águila',
        category: 'Cervezas',
        base_unit: 'l',
        ean: '8411090617306',
      },
      {
        id: 'canon-only-ean',
        canonical_key: 'cafe-molido-natural-250g',
        canonical_name: 'Café molido natural 250 g',
        brand: 'Marcilla',
        category: 'Café',
        base_unit: 'kg',
        ean: '8410000111222',
      },
    ],
    supermarket_products: [
      {
        id: 'prod-consum',
        supermarket_id: 'sup-consum',
        external_sku: 'c-1',
        ean_barcode: '8411090617306',
        brand: 'El Águila',
        canonical_product_id: 'canon-aguila',
        raw_name: 'Cerveza sin Filtrar Limón Lata 0,33 L',
        category_name: 'Cervezas',
        image_url: 'https://img.example/consum.jpg',
        product_url: 'https://tienda.consum.es/p/1',
        net_quantity: 0.33,
        unit_type: 'l',
      },
      {
        id: 'prod-mercadona',
        supermarket_id: 'sup-mercadona',
        external_sku: 'm-1',
        ean_barcode: null, // Mercadona no expone EAN: hereda vía canonical_product_id
        brand: 'El Águila',
        canonical_product_id: 'canon-aguila',
        raw_name: 'Cerveza sin filtrar con limón El Águila 33 cl',
        category_name: 'Cervezas',
        image_url: 'https://img.example/mercadona.jpg',
        product_url: 'https://tienda.mercadona.es/p/1',
        net_quantity: 0.33,
        unit_type: 'l',
      },
      {
        id: 'prod-canon-only',
        supermarket_id: 'sup-mercadona',
        external_sku: 'm-2',
        ean_barcode: null,
        brand: 'Marcilla',
        canonical_product_id: 'canon-only-ean',
        raw_name: 'Café molido natural Marcilla 250 g',
        category_name: 'Café',
        image_url: null,
        product_url: null,
        net_quantity: 0.25,
        unit_type: 'kg',
      },
    ],
    price_records: [
      {
        id: 'pr-consum-expired',
        supermarket_product_id: 'prod-consum',
        store_zone_id: 'zone-consum',
        price: 0.5,
        unit_price: 1.5152,
        base_quantity: 0.33,
        loyalty_price: null,
        promo_type: 'none',
        promo_min_units: 1,
        valid_until: '2026-12-01T00:00:00.000Z', // Expirado: debe ignorarse
        source_updated_at: '2026-12-01T00:00:00.000Z',
        recorded_at: '2026-12-05T08:00:00.000Z',
      },
      {
        id: 'pr-consum-active',
        supermarket_product_id: 'prod-consum',
        store_zone_id: 'zone-consum',
        price: 1.05,
        unit_price: 3.1818,
        base_quantity: 0.33,
        loyalty_price: 0.99,
        promo_type: 'none',
        promo_min_units: 1,
        valid_until: null,
        source_updated_at: '2026-12-05T03:00:00.000Z',
        recorded_at: '2026-12-05T03:00:00.000Z',
      },
      {
        id: 'pr-mercadona-old',
        supermarket_product_id: 'prod-mercadona',
        store_zone_id: 'zone-mercadona',
        price: 0.95,
        unit_price: 2.8788,
        base_quantity: 0.33,
        loyalty_price: null,
        promo_type: 'none',
        promo_min_units: 1,
        valid_until: null,
        source_updated_at: '2026-11-25T03:00:00.000Z',
        recorded_at: '2026-11-25T03:00:00.000Z',
      },
      {
        id: 'pr-mercadona-active',
        supermarket_product_id: 'prod-mercadona',
        store_zone_id: 'zone-mercadona',
        price: 0.85,
        unit_price: 2.5758,
        base_quantity: 0.33,
        loyalty_price: null,
        promo_type: 'none',
        promo_min_units: 1,
        valid_until: null,
        source_updated_at: '2026-12-05T03:00:00.000Z',
        recorded_at: '2026-12-05T03:00:00.000Z',
      },
      {
        id: 'pr-cafe-active',
        supermarket_product_id: 'prod-canon-only',
        store_zone_id: 'zone-mercadona',
        price: 2.9,
        unit_price: 11.6,
        base_quantity: 0.25,
        loyalty_price: null,
        promo_type: 'none',
        promo_min_units: 1,
        valid_until: null,
        source_updated_at: '2026-12-05T03:00:00.000Z',
        recorded_at: '2026-12-05T03:00:00.000Z',
      },
    ],
    trends: [
      {
        supermarket_product_id: 'prod-mercadona',
        store_zone_id: 'zone-mercadona',
        current_price: 0.85,
        current_unit_price: 2.5758,
        current_base_quantity: 0.33,
        loyalty_price: null,
        promo_type: 'none',
        promo_min_units: 1,
        valid_until: null,
        last_updated_at: '2026-12-05T03:00:00.000Z',
        previous_price: 0.95,
        previous_unit_price: 2.8788,
        previous_base_quantity: 0.33,
        delta_prev_pct: -10.53,
        delta_30d_avg_pct: -5.5,
        avg_unit_price_30d: 2.73,
        min_unit_price_30d: 2.5758,
        is_recent_drop: true,
        is_30d_low: true,
        is_shrinkflation: false,
        quantity_delta_pct: 0,
      },
    ],
  });

  it('resuelve EAN directo + oferta hermana sin EAN vía canonical_products, filtra expirados y calcula ahorro', async () => {
    const supabase = createMockSupabase(baseDb());
    const result = await lookupProductByEan(
      { ean: '8411090617306', postalCode: '28010' },
      { supabase, now: NOW },
    );

    expect(result.found).toBe(true);
    if (!result.found) return;

    expect(result.matchedBy).toBe('both');
    expect(result.title).toBe('Cerveza sin filtrar limón El Águila');
    expect(result.offers).toHaveLength(2);
    // Mercadona (2.5758 €/L) gana frente a Consum (3.1818 €/L; el registro expirado de 0.50 € fue ignorado)
    expect(result.offers[0]?.supermarket.slug).toBe('mercadona');
    expect(result.offers[0]?.isExactEanMatch).toBe(false);
    expect(result.offers[0]?.is30dLow).toBe(true);
    expect(result.offers[0]?.history30d).toHaveLength(2);

    expect(result.offers[1]?.supermarket.slug).toBe('consum');
    expect(result.offers[1]?.isExactEanMatch).toBe(true);
    expect(result.offers[1]?.price).toBe(1.05);
    expect(result.offers[1]?.loyaltyPrice).toBe(0.99);

    expect(result.aisleSummary.supermarketCount).toBe(2);
    expect(result.aisleSummary.maxSavingsPercentage).toBe(19);
    expect(result.aisleSummary.any30dLow).toBe(true);
    expect(result.aisleSummary.verdict).toMatch(/Más barato en Mercadona/);
    expect(result.aisleSummary.verdict).toMatch(/mínimo de los últimos 30 días/);
  });

  it('resuelve cuando el EAN solo existe en canonical_products.ean (matchedBy: canonical_ean)', async () => {
    const supabase = createMockSupabase(baseDb());
    const result = await lookupProductByEan(
      { ean: '8410000111222', postalCode: '28010' },
      { supabase, now: NOW },
    );

    expect(result.found).toBe(true);
    if (!result.found) return;

    expect(result.matchedBy).toBe('canonical_ean');
    expect(result.offers).toHaveLength(1);
    expect(result.offers[0]?.productId).toBe('prod-canon-only');
  });

  it('devuelve found: false cuando el EAN no existe en el catálogo', async () => {
    const supabase = createMockSupabase(baseDb());
    const result = await lookupProductByEan(
      { ean: '8499999999999', postalCode: '28010' },
      { supabase, now: NOW },
    );

    expect(result.found).toBe(false);
    expect(result.ean).toBe('8499999999999');
  });

  it('computeAisleSummary maneja lista vacía sin fallar', () => {
    const summary = computeAisleSummary([] as EanStoreOffer[]);
    expect(summary.supermarketCount).toBe(0);
    expect(summary.cheapestOffer).toBeNull();
    expect(summary.verdict).toMatch(/sin precios activos/);
  });
});

describe('GET /api/products/ean/[ean]', () => {
  it('devuelve HTTP 400 con Cache-Control: no-store ante EAN o CP inválidos', async () => {
    const badEanRes = await eanGet(
      new Request('http://localhost:3000/api/products/ean/abc?cp=28010'),
      { params: Promise.resolve({ ean: 'abc' }) },
    );
    expect(badEanRes.status).toBe(400);
    expect(badEanRes.headers.get('cache-control')).toBe('no-store');
    const badEanBody = (await badEanRes.json()) as { error: string };
    expect(badEanBody.error).toMatch(/Código EAN inválido/);

    const badCpRes = await eanGet(
      new Request(
        'http://localhost:3000/api/products/ean/8411090617306?cp=bad',
      ),
      { params: Promise.resolve({ ean: '8411090617306' }) },
    );
    expect(badCpRes.status).toBe(400);
    expect(badCpRes.headers.get('cache-control')).toBe('no-store');
    const badCpBody = (await badCpRes.json()) as { error: string };
    expect(badCpBody.error).toMatch(/Código postal inválido/);
  });
});

function createMutableMockSupabase(db: MockDb) {
  const syncRuns: Array<Record<string, unknown>> = [];
  const canonicalAssignments: unknown[] = [];

  const makeBuilder = (table: string) => {
    const filters: QueryFilter[] = [];
    let orderBy: { column: string; ascending: boolean } | null = null;
    let limitCount: number | null = null;

    const getTableRows = (): Array<Record<string, unknown>> => {
      if (table === 'sync_runs') return syncRuns;
      return (db as unknown as Record<string, Array<Record<string, unknown>>>)[
        table
      ]!;
    };

    const executeSelect = async () => {
      let rows = [...getTableRows()];
      for (const f of filters) {
        if (f.type === 'eq') {
          rows = rows.filter((row) => row[f.column] === f.value);
        } else if (f.type === 'in') {
          const allowed = new Set(f.values);
          rows = rows.filter((row) => allowed.has(row[f.column]));
        } else if (f.type === 'gte') {
          rows = rows.filter((row) => {
            const val = row[f.column];
            return typeof val === 'string' && val >= f.value;
          });
        }
      }
      if (orderBy) {
        const { column, ascending } = orderBy;
        rows.sort((a, b) => {
          const av = String(a[column] ?? '');
          const bv = String(b[column] ?? '');
          return ascending ? av.localeCompare(bv) : bv.localeCompare(av);
        });
      }
      if (limitCount !== null) {
        rows = rows.slice(0, limitCount);
      }
      return { data: rows, error: null };
    };

    const builder = {
      select: () => builder,
      eq: (column: string, value: unknown) => {
        filters.push({ type: 'eq', column, value });
        return builder;
      },
      in: (column: string, values: unknown[]) => {
        filters.push({ type: 'in', column, values });
        return builder;
      },
      or: () => builder,
      gte: (column: string, value: string) => {
        filters.push({ type: 'gte', column, value });
        return builder;
      },
      order: (column: string, opts?: { ascending?: boolean }) => {
        orderBy = { column, ascending: opts?.ascending ?? true };
        return builder;
      },
      limit: (count: number) => {
        limitCount = count;
        return builder;
      },
      single: async () => {
        const res = await executeSelect();
        return { data: res.data[0] ?? null, error: null };
      },
      insert: (payload: Record<string, unknown> | Array<Record<string, unknown>>) => {
        const rows = Array.isArray(payload) ? payload : [payload];
        const inserted = rows.map((row, idx) => {
          const id =
            typeof row.id === 'string'
              ? row.id
              : `${table}-${getTableRows().length + idx + 1}`;
          const full = { id, ...row };
          getTableRows().push(full);
          return full;
        });
        return {
          select: () => ({
            single: async () => ({ data: inserted[0] ?? null, error: null }),
          }),
          then: (
            resolve: (value: { data: unknown[]; error: null }) => unknown,
            reject?: (reason: unknown) => unknown,
          ) => Promise.resolve({ data: inserted, error: null }).then(resolve, reject),
        };
      },
      update: (patch: Record<string, unknown>) => ({
        eq: async (column: string, value: unknown) => {
          for (const row of getTableRows()) {
            if (row[column] === value) {
              Object.assign(row, patch);
            }
          }
          return { error: null };
        },
      }),
      upsert: (payload: Record<string, unknown> | Array<Record<string, unknown>>) => {
        const rows = Array.isArray(payload) ? payload : [payload];
        const upserted: Array<Record<string, unknown>> = [];
        const target = getTableRows();
        for (const row of rows) {
          let existing: Record<string, unknown> | undefined;
          if (table === 'store_zones') {
            existing = target.find(
              (r) =>
                r.supermarket_id === row.supermarket_id &&
                r.postal_code === row.postal_code,
            );
          } else if (table === 'supermarket_products') {
            existing = target.find(
              (r) =>
                r.supermarket_id === row.supermarket_id &&
                r.external_sku === row.external_sku,
            );
          }
          if (existing) {
            Object.assign(existing, row);
            upserted.push(existing);
          } else {
            const created = {
              id: `${table}-${target.length + 1}`,
              canonical_product_id: null,
              ...row,
            };
            target.push(created);
            upserted.push(created);
          }
        }
        return {
          select: () => ({
            single: async () => ({ data: upserted[0] ?? null, error: null }),
            then: (
              resolve: (value: { data: unknown[]; error: null }) => unknown,
              reject?: (reason: unknown) => unknown,
            ) => Promise.resolve({ data: upserted, error: null }).then(resolve, reject),
          }),
        };
      },
      then: (
        resolve: (value: { data: unknown[]; error: null }) => unknown,
        reject?: (reason: unknown) => unknown,
      ) => executeSelect().then(resolve, reject),
    };

    return builder;
  };

  const client = {
    from: (table: string) => makeBuilder(table),
    rpc: vi.fn(async (fn: string, args?: Record<string, unknown>) => {
      if (fn === 'bulk_assign_canonical_products') {
        const assignments = (args?.assignments ?? []) as Array<{
          product_id: string;
          canonical_product_id: string;
        }>;
        canonicalAssignments.push(...assignments);
        for (const a of assignments) {
          const prod = db.supermarket_products.find((p) => p.id === a.product_id);
          if (prod) {
            prod.canonical_product_id = a.canonical_product_id;
          }
        }
        return { data: assignments.length, error: null };
      }
      return { data: db.trends, error: null };
    }),
  } as unknown as TypedSupabaseClient;

  return { client, syncRuns, canonicalAssignments };
}

describe('reportAislePriceForEan y POST /api/products/ean/[ean]/report-price', () => {
  const NOW = new Date('2026-12-08T16:00:00.000Z');

  beforeEach(() => {
    vi.clearAllMocks();
  });

  const makeLiveLikeDb = (): MockDb => ({
    supermarkets: [
      {
        id: 'sup-consum',
        slug: 'consum',
        name: 'Consum',
        data_source: 'direct_internal_api',
      },
      {
        id: 'sup-carrefour',
        slug: 'carrefour',
        name: 'Carrefour',
        data_source: 'third_party_aggregator',
      },
    ],
    store_zones: [
      {
        id: 'zone-consum',
        supermarket_id: 'sup-consum',
        postal_code: '28010',
        external_store_id: '100',
      },
    ],
    canonical_products: [
      {
        id: 'canon-aguila',
        canonical_key: 'ean:8411090617306',
        canonical_name: 'Cerveza sin filtrar limón El Águila',
        brand: 'El Águila',
        category: 'Cervezas',
        base_unit: 'l',
        ean: '8411090617306',
      },
    ],
    supermarket_products: [
      {
        id: 'prod-consum',
        supermarket_id: 'sup-consum',
        external_sku: 'c-1',
        ean_barcode: '8411090617306',
        brand: 'El Águila',
        canonical_product_id: 'canon-aguila',
        raw_name: 'Cerveza sin Filtrar Limón Lata 0,33 L',
        category_name: 'Cervezas',
        image_url: 'https://img.example/consum.jpg',
        product_url: null,
        net_quantity: 0.33,
        unit_type: 'l',
      },
    ],
    price_records: [
      {
        id: 'pr-consum-1',
        supermarket_product_id: 'prod-consum',
        store_zone_id: 'zone-consum',
        price: 1.05,
        unit_price: 3.1818,
        base_quantity: 0.33,
        loyalty_price: null,
        promo_type: 'none',
        promo_min_units: 1,
        valid_until: null,
        data_origin: 'ecommerce_api',
        source_updated_at: '2026-12-08T03:00:00.000Z',
        recorded_at: '2026-12-08T03:00:00.000Z',
      },
    ],
    trends: [],
  });

  it('persiste precio visto en tienda vía ingestProducts con data_origin=aisle_scanner, vincula canónico y refresca la comparativa', async () => {
    const db = makeLiveLikeDb();
    const mock = createMutableMockSupabase(db);

    const res = await reportAislePriceForEan(
      {
        ean: '8411090617306',
        supermarketSlug: 'carrefour',
        postalCode: '28010',
        price: '0,89',
        loyaltyPrice: '0,79',
      },
      { adminSupabase: mock.client, now: NOW },
    );

    expect(res.saved).toBe(true);
    expect(res.ingest.status).toBe('ok');
    expect(res.ingest.pricesInserted).toBe(1);
    expect(mock.canonicalAssignments).toHaveLength(1);
    expect(db.price_records[db.price_records.length - 1]).toMatchObject({
      price: 0.89,
      loyalty_price: 0.79,
      data_origin: 'aisle_scanner',
    });

    expect(res.comparison.found).toBe(true);
    if (!res.comparison.found) return;
    expect(res.comparison.offers).toHaveLength(2);
    expect(res.comparison.offers[0]?.supermarket.slug).toBe('carrefour');
    expect(res.comparison.offers[0]?.price).toBe(0.89);
    expect(res.comparison.offers[0]?.dataOrigin).toBe('aisle_scanner');
  });

  it('rechaza outliers (>4x mediana) con HTTP 422 PRICE_OUTLIER y permite confirmar explícitamente', async () => {
    const db = makeLiveLikeDb();
    const mock = createMutableMockSupabase(db);

    await expect(
      reportAislePriceForEan(
        {
          ean: '8411090617306',
          supermarketSlug: 'carrefour',
          postalCode: '28010',
          price: 89, // ~85x la mediana 1,05 €
        },
        { adminSupabase: mock.client, now: NOW },
      ),
    ).rejects.toMatchObject({
      statusCode: 422,
      code: 'PRICE_OUTLIER',
    });

    const confirmed = await reportAislePriceForEan(
      {
        ean: '8411090617306',
        supermarketSlug: 'carrefour',
        postalCode: '28010',
        price: 89,
        confirmOutlier: true,
      },
      { adminSupabase: mock.client, now: NOW },
    );
    expect(confirmed.saved).toBe(true);
  });

  it('POST /api/products/ean/[ean]/report-price devuelve 401 si no hay sesión', async () => {
    vi.mocked(getOptionalUser).mockResolvedValueOnce(null);

    const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const prevAnon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const prevService = process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-test';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-test';

    try {
      const response = await reportPricePost(
        new Request(
          'http://localhost:3000/api/products/ean/8411090617306/report-price',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              supermarketSlug: 'carrefour',
              postalCode: '28010',
              price: 0.89,
            }),
          },
        ),
        { params: Promise.resolve({ ean: '8411090617306' }) },
      );

      expect(response.status).toBe(401);
      expect(response.headers.get('cache-control')).toBe('no-store');
    } finally {
      if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
      if (prevAnon === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
      else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevAnon;
      if (prevService === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      else process.env.SUPABASE_SERVICE_ROLE_KEY = prevService;
    }
  });
});
