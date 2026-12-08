import { describe, expect, it } from 'vitest';
import { GET as healthGet } from '@/app/api/health/route';
import { GET as searchGet } from '@/app/api/search/route';
import type { ProductNutritionSummary } from '@/lib/nutrition-service';
import {
  buildSearchTokens,
  executeProductSearch,
  formatDataOriginLabel,
  formatLoyaltyCardLabel,
  formatNetQuantity,
  groupSearchItemsByCanonical,
  isEanQuery,
  isOlderThanSevenDays,
  isPriceRecordValid,
  isValidPostalCode,
  resolveFreshnessFromSyncRuns,
  selectLatestPriceRecords,
  sortSearchItems,
  type CanonicalMeta,
  type SearchProductItem,
} from '@/lib/search-service';
import type { TypedSupabaseClient } from '@/lib/supabase';

describe('formatNetQuantity', () => {
  it('formatea pesos < 1 kg en gramos y >= 1 kg en kilogramos', () => {
    expect(formatNetQuantity(0.025, 'kg')).toBe('25 g');
    expect(formatNetQuantity(0.0004, 'kg')).toBe('0,4 g');
    expect(formatNetQuantity(0.5, 'kg')).toBe('500 g');
    expect(formatNetQuantity(1, 'kg')).toBe('1 kg');
    expect(formatNetQuantity(1.5, 'kg')).toBe('1,5 kg');
  });

  it('formatea volúmenes < 1 l en mililitros y >= 1 l en litros', () => {
    expect(formatNetQuantity(0.33, 'l')).toBe('330 ml');
    expect(formatNetQuantity(0.75, 'l')).toBe('750 ml');
    expect(formatNetQuantity(1, 'l')).toBe('1 L');
    expect(formatNetQuantity(3.96, 'l')).toBe('3,96 L');
  });

  it('formatea unidades y valores vacíos', () => {
    expect(formatNetQuantity(8, 'ud')).toBe('8 ud');
    expect(formatNetQuantity(null, 'kg')).toBe('—');
    expect(formatNetQuantity(1, null)).toBe('—');
  });
});

describe('validación de CP, EAN y tokens de búsqueda', () => {
  it('valida códigos postales de 5 dígitos', () => {
    expect(isValidPostalCode('28010')).toBe(true);
    expect(isValidPostalCode('08001')).toBe(true);
    expect(isValidPostalCode('2801')).toBe(false);
    expect(isValidPostalCode('abcde')).toBe(false);
  });

  it('detecta consultas por código de barras EAN (8-14 dígitos)', () => {
    expect(isEanQuery('8480017070081')).toBe(true);
    expect(isEanQuery('12345678')).toBe(true);
    expect(isEanQuery('28010')).toBe(false);
    expect(isEanQuery('aceite 1 l')).toBe(false);
  });

  it('normaliza tildes y marcas blancas en búsqueda textual y usa fallback si solo se escribe una marca', () => {
    expect(buildSearchTokens('Orégano Hacendado')).toEqual({
      mode: 'text',
      normalizedQuery: 'oregano',
      tokens: ['oregano'],
    });
    expect(buildSearchTokens('Aceite de oliva')).toEqual({
      mode: 'text',
      normalizedQuery: 'aceite de oliva',
      tokens: ['aceite', 'de', 'oliva'],
    });
    expect(buildSearchTokens('8480017070081')).toEqual({
      mode: 'ean',
      normalizedQuery: '8480017070081',
      tokens: ['8480017070081'],
    });
    expect(buildSearchTokens('Carrefour')).toEqual({
      mode: 'raw_name',
      normalizedQuery: 'carrefour',
      tokens: ['carrefour'],
    });
    expect(buildSearchTokens('   ')).toEqual({
      mode: 'empty',
      normalizedQuery: '',
      tokens: [],
    });
  });
});

describe('selectLatestPriceRecords, sortSearchItems e isOlderThanSevenDays', () => {
  it('conserva solo el price_record más reciente por producto y zona', () => {
    const latest = selectLatestPriceRecords([
      {
        supermarket_product_id: 'p1',
        store_zone_id: 'z1',
        recorded_at: '2026-12-01T10:00:00Z',
        price: 4.5,
      },
      {
        supermarket_product_id: 'p1',
        store_zone_id: 'z1',
        recorded_at: '2026-12-04T10:00:00Z',
        price: 3.95,
      },
      {
        supermarket_product_id: 'p2',
        store_zone_id: 'z1',
        recorded_at: '2026-12-03T10:00:00Z',
        price: 1.0,
      },
    ]);

    expect(latest.size).toBe(2);
    expect(latest.get('p1:z1')?.price).toBe(3.95);
    expect(latest.get('p2:z1')?.price).toBe(1.0);
  });

  it('ordena resultados por unitPrice ASC con nulls al final', () => {
    const baseItem = (
      id: string,
      unitPrice: number | null,
      price: number,
    ): SearchProductItem => ({
      id,
      externalSku: id,
      eanBarcode: null,
      rawName: `Producto ${id}`,
      categoryName: null,
      imageUrl: null,
      productUrl: null,
      netQuantity: 1,
      unitType: 'kg',
      formattedFormat: '1 kg',
      price,
      unitPrice,
      recordedAt: '2026-12-04T10:00:00Z',
      sourceUpdatedAt: '2026-12-04T10:00:00Z',
      effectiveUpdatedAt: '2026-12-04T10:00:00Z',
      isStale: false,
      supermarket: {
        slug: 'mercadona',
        name: 'Mercadona',
        dataSource: 'direct_internal_api',
      },
    });

    const sorted = sortSearchItems([
      baseItem('null-unit', null, 1.0),
      baseItem('expensive', 40, 1.0),
      baseItem('cheapest', 35.6, 0.89),
      baseItem('mid', 38, 0.95),
    ]);

    expect(sorted.map((s) => s.id)).toEqual([
      'cheapest',
      'mid',
      'expensive',
      'null-unit',
    ]);
  });

  it('detecta correctamente antigüedad > 7 días', () => {
    const now = new Date('2026-12-04T23:00:00Z');
    expect(isOlderThanSevenDays('2026-11-20T09:00:00Z', now)).toBe(true);
    expect(isOlderThanSevenDays('2026-12-03T10:00:00Z', now)).toBe(false);
    expect(isOlderThanSevenDays(null, now)).toBe(false);
  });

  it('filtra precios promocionales caducados según valid_until (Sprint 12)', () => {
    const now = new Date('2026-12-05T12:00:00Z');
    expect(isPriceRecordValid(null, now)).toBe(true);
    expect(isPriceRecordValid('2026-12-06T00:00:00Z', now)).toBe(true);
    expect(isPriceRecordValid('2026-12-05T11:59:59Z', now)).toBe(false);

    const latest = selectLatestPriceRecords(
      [
        {
          supermarket_product_id: 'p1',
          store_zone_id: 'z1',
          recorded_at: '2026-12-05T10:00:00Z',
          valid_until: '2026-12-05T11:00:00Z',
          price: 2.5,
        },
        {
          supermarket_product_id: 'p1',
          store_zone_id: 'z1',
          recorded_at: '2026-12-04T10:00:00Z',
          valid_until: null,
          price: 3.1,
        },
        {
          supermarket_product_id: 'p2',
          store_zone_id: 'z1',
          recorded_at: '2026-12-05T10:00:00Z',
          valid_until: '2026-12-04T23:59:59Z',
          price: 1.2,
        },
      ],
      now,
    );

    expect(latest.size).toBe(1);
    expect(latest.get('p1:z1')?.price).toBe(3.1);
    expect(latest.has('p2:z1')).toBe(false);
  });
});

describe('GET /api/search Route Handler', () => {
  it('devuelve HTTP 400 cuando el código postal es inválido', async () => {
    const response = await searchGet(
      new Request('http://localhost:3000/api/search?q=aceite&cp=123'),
    );
    expect(response.status).toBe(400);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = (await response.json()) as { error: string };
    expect(body.error).toMatch(/Código postal inválido/);
  });
});

describe('groupSearchItemsByCanonical (Sprint 10)', () => {
  const mkOffer = (
    id: string,
    slug: string,
    name: string,
    canonicalProductId: string | null,
    price: number,
    unitPrice: number | null,
  ): SearchProductItem => ({
    id,
    externalSku: id,
    eanBarcode: null,
    canonicalProductId,
    rawName: name,
    categoryName: 'Lácteos',
    imageUrl: null,
    productUrl: null,
    netQuantity: 1,
    unitType: 'l',
    formattedFormat: '1 L',
    price,
    unitPrice,
    recordedAt: '2026-12-05T00:00:00Z',
    sourceUpdatedAt: '2026-12-05T00:00:00Z',
    effectiveUpdatedAt: '2026-12-05T00:00:00Z',
    isStale: false,
    supermarket: {
      slug,
      name: slug.charAt(0).toUpperCase() + slug.slice(1),
      dataSource: 'direct_internal_api',
    },
  });

  it('agrupa por canonicalProductId, ordena ofertas internas por unitPrice ASC y calcula ahorro frente al más caro', () => {
    const metaMap = new Map<string, CanonicalMeta>([
      [
        'canon-leche',
        {
          id: 'canon-leche',
          canonical_key: 'leche_entera_l',
          canonical_name: 'Leche entera',
          brand: null,
          category: 'Lácteos',
          base_unit: 'l',
          ean: null,
        },
      ],
    ]);

    const groups = groupSearchItemsByCanonical(
      [
        mkOffer('c1', 'consum', 'Leche Entera Brik 1 L', 'canon-leche', 1.0, 1.0),
        mkOffer('m1', 'mercadona', 'Leche entera Hacendado', 'canon-leche', 0.85, 0.85),
        mkOffer('d1', 'dia', 'Leche entera Dia Láctea 1 L', 'canon-leche', 0.96, 0.96),
        mkOffer('single-1', 'mercadona', 'Bebida especial 1 L', null, 0.7, 0.7),
      ],
      metaMap,
    );

    expect(groups).toHaveLength(2);
    // El grupo multi-supermercado aparece primero aunque haya un producto individual más barato
    expect(groups[0]?.canonicalProductId).toBe('canon-leche');
    expect(groups[0]?.supermarketCount).toBe(3);
    expect(groups[0]?.offers.map((o) => o.supermarket.slug)).toEqual([
      'mercadona',
      'dia',
      'consum',
    ]);
    expect(groups[0]?.bestUnitPrice).toBe(0.85);
    expect(groups[0]?.worstUnitPrice).toBe(1.0);
    expect(groups[0]?.savingsUnitAmount).toBe(0.15);
    expect(groups[0]?.savingsPercentage).toBe(15);

    expect(groups[1]?.supermarketCount).toBe(1);
    expect(groups[1]?.savingsPercentage).toBeNull();
  });
});

describe('resolveFreshnessFromSyncRuns y GET /api/health (Sprint 11)', () => {
  it('prioriza el último sync_run con status ok y expone alerta si el intento más reciente falló', () => {
    const freshness = resolveFreshnessFromSyncRuns({
      market: {
        slug: 'mercadona',
        name: 'Mercadona',
        data_source: 'direct_internal_api',
      },
      postalCode: '28010',
      hasZone: true,
      syncRuns: [
        {
          supermarket_slug: 'mercadona',
          status: 'error',
          started_at: '2026-12-06T03:00:00Z',
          finished_at: '2026-12-06T03:00:10Z',
          products_upserted: 0,
        },
        {
          supermarket_slug: 'mercadona',
          status: 'ok',
          started_at: '2026-12-05T03:00:00Z',
          finished_at: '2026-12-05T03:01:44Z',
          products_upserted: 4433,
        },
      ],
      fallbackPriceRecordedAt: '2026-12-04T22:00:00Z',
    });

    expect(freshness.lastRecordedAt).toBe('2026-12-05T03:01:44Z');
    expect(freshness.lastSyncRunAt).toBe('2026-12-05T03:01:44Z');
    expect(freshness.lastSyncStatus).toBe('error');
    expect(freshness.productsSynced).toBe(4433);
  });

  it('usa el respaldo de price_records cuando no existe ningún sync_run ok', () => {
    const freshness = resolveFreshnessFromSyncRuns({
      market: {
        slug: 'carrefour',
        name: 'Carrefour',
        data_source: 'third_party_aggregator',
      },
      postalCode: '28010',
      hasZone: true,
      syncRuns: [],
      fallbackPriceRecordedAt: '2026-12-04T22:50:00Z',
    });

    expect(freshness.lastRecordedAt).toBe('2026-12-04T22:50:00Z');
    expect(freshness.lastSyncRunAt).toBeNull();
    expect(freshness.productsSynced).toBeNull();
  });

  it('conserva el total real del catálogo en productsSynced tras pruebas parciales con --limit-categories', () => {
    const syncRuns = [
      {
        supermarket_slug: 'dia',
        status: 'ok' as const,
        started_at: '2026-12-05T01:37:35Z',
        finished_at: '2026-12-05T01:37:36Z',
        products_upserted: 11,
      },
      {
        supermarket_slug: 'dia',
        status: 'ok' as const,
        started_at: '2026-12-05T00:50:50Z',
        finished_at: '2026-12-05T00:51:01Z',
        products_upserted: 5629,
      },
    ];

    const withCatalogCount = resolveFreshnessFromSyncRuns({
      market: {
        slug: 'dia',
        name: 'Dia',
        data_source: 'direct_internal_api',
      },
      postalCode: '28010',
      hasZone: true,
      syncRuns,
      fallbackPriceRecordedAt: null,
      catalogProductCount: 5629,
    });

    expect(withCatalogCount.lastSyncRunAt).toBe('2026-12-05T01:37:36Z');
    expect(withCatalogCount.productsSynced).toBe(5629);

    const withoutCatalogCount = resolveFreshnessFromSyncRuns({
      market: {
        slug: 'dia',
        name: 'Dia',
        data_source: 'direct_internal_api',
      },
      postalCode: '28010',
      hasZone: true,
      syncRuns,
      fallbackPriceRecordedAt: null,
    });

    expect(withoutCatalogCount.lastSyncRunAt).toBe('2026-12-05T01:37:36Z');
    expect(withoutCatalogCount.productsSynced).toBe(5629);
  });

  it('GET /api/health devuelve HTTP 400 ante código postal inválido', async () => {
    const response = await healthGet(
      new Request('http://localhost:3000/api/health?cp=123'),
    );
    expect(response.status).toBe(400);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});

describe('filtros nutricionales, alérgenos y €/100 g proteína en search-service', () => {
  it('propaga nutrition y bestPricePer100gProtein al agrupar ofertas canónicas', () => {
    const pastaNutrition: ProductNutritionSummary = {
      ean: '8000139910289',
      origin: 'direct',
      nutriscoreGrade: 'a',
      novaGroup: 1,
      allergens: ['en:gluten'],
      dietLabels: ['en:vegan', 'en:vegetarian'],
      energyKcal100g: 351,
      proteins100g: 14,
      sugars_100g: undefined as never,
      sugars100g: 3,
      salt100g: 0,
      ingredientsText: 'Sémola de trigo duro.',
      hasAllergenEvidence: true,
    } as ProductNutritionSummary;

    const groups = groupSearchItemsByCanonical([
      {
        id: 'p-consum',
        externalSku: 'c1',
        eanBarcode: '8000139910289',
        canonicalProductId: 'canon-pasta',
        rawName: 'Pasta Garofalo 500 g',
        categoryName: 'Pasta',
        imageUrl: null,
        productUrl: null,
        netQuantity: 0.5,
        unitType: 'kg',
        formattedFormat: '500 g',
        price: 1.75,
        unitPrice: 3.5,
        recordedAt: '2026-12-05T10:00:00Z',
        sourceUpdatedAt: '2026-12-05T10:00:00Z',
        effectiveUpdatedAt: '2026-12-05T10:00:00Z',
        isStale: false,
        nutrition: pastaNutrition,
        pricePer100gProtein: 2.5,
        supermarket: {
          slug: 'consum',
          name: 'Consum',
          dataSource: 'direct_internal_api',
        },
      },
      {
        id: 'p-mercadona',
        externalSku: 'm1',
        eanBarcode: null,
        canonicalProductId: 'canon-pasta',
        rawName: 'Pasta Hacendado 500 g',
        categoryName: 'Pasta',
        imageUrl: null,
        productUrl: null,
        netQuantity: 0.5,
        unitType: 'kg',
        formattedFormat: '500 g',
        price: 1.4,
        unitPrice: 2.8,
        recordedAt: '2026-12-05T10:00:00Z',
        sourceUpdatedAt: '2026-12-05T10:00:00Z',
        effectiveUpdatedAt: '2026-12-05T10:00:00Z',
        isStale: false,
        nutrition: { ...pastaNutrition, origin: 'canonical' },
        pricePer100gProtein: 2,
        supermarket: {
          slug: 'mercadona',
          name: 'Mercadona',
          dataSource: 'direct_internal_api',
        },
      },
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0]?.nutrition?.nutriscoreGrade).toBe('a');
    expect(groups[0]?.bestPricePer100gProtein).toBe(2);
  });

  it('filtra por dieta, exclusión de alérgenos y hereda EAN canónico en executeProductSearch sin red', async () => {
    const markets = [
      { id: 'm-merc', slug: 'mercadona', name: 'Mercadona', data_source: 'direct_internal_api' },
      { id: 'm-cons', slug: 'consum', name: 'Consum', data_source: 'direct_internal_api' },
    ];
    const zones = [
      { id: 'z-merc', supermarket_id: 'm-merc', postal_code: '28010', external_store_id: 'mad1' },
      { id: 'z-cons', supermarket_id: 'm-cons', postal_code: '28010', external_store_id: '1' },
    ];
    const products = [
      {
        id: 'prod-pasta-cons',
        supermarket_id: 'm-cons',
        external_sku: 'c-pasta',
        ean_barcode: '8000139910289',
        brand: 'GAROFALO',
        canonical_product_id: 'canon-pasta',
        raw_name: 'Tagliatelle 500 g',
        category_name: 'Pasta',
        image_url: null,
        product_url: null,
        net_quantity: 0.5,
        unit_type: 'kg',
      },
      {
        id: 'prod-pasta-merc',
        supermarket_id: 'm-merc',
        external_sku: 'm-pasta',
        ean_barcode: null,
        brand: 'Hacendado',
        canonical_product_id: 'canon-pasta',
        raw_name: 'Tagliatelle Hacendado 500 g',
        category_name: 'Pasta',
        image_url: null,
        product_url: null,
        net_quantity: 0.5,
        unit_type: 'kg',
      },
      {
        id: 'prod-leche-cons',
        supermarket_id: 'm-cons',
        external_sku: 'c-leche',
        ean_barcode: '8414807514202',
        brand: 'CONSUM',
        canonical_product_id: 'canon-leche',
        raw_name: 'Leche entera 1 L',
        category_name: 'Lácteos',
        image_url: null,
        product_url: null,
        net_quantity: 1,
        unit_type: 'l',
      },
      {
        id: 'prod-sin-nut',
        supermarket_id: 'm-merc',
        external_sku: 'm-unk',
        ean_barcode: null,
        brand: 'Hacendado',
        canonical_product_id: null,
        raw_name: 'Producto sin ficha nutricional',
        category_name: 'Otros',
        image_url: null,
        product_url: null,
        net_quantity: 1,
        unit_type: 'kg',
      },
    ];
    const prices = [
      {
        id: 'pr1',
        supermarket_product_id: 'prod-pasta-cons',
        store_zone_id: 'z-cons',
        price: 1.75,
        unit_price: 3.5,
        valid_until: null,
        source_updated_at: '2026-12-05T03:00:00Z',
        recorded_at: '2026-12-05T03:00:00Z',
      },
      {
        id: 'pr2',
        supermarket_product_id: 'prod-pasta-merc',
        store_zone_id: 'z-merc',
        price: 1.4,
        unit_price: 2.8,
        valid_until: null,
        source_updated_at: '2026-12-05T03:00:00Z',
        recorded_at: '2026-12-05T03:00:00Z',
      },
      {
        id: 'pr3',
        supermarket_product_id: 'prod-leche-cons',
        store_zone_id: 'z-cons',
        price: 0.93,
        unit_price: 0.93,
        valid_until: null,
        source_updated_at: '2026-12-05T03:00:00Z',
        recorded_at: '2026-12-05T03:00:00Z',
      },
      {
        id: 'pr4',
        supermarket_product_id: 'prod-sin-nut',
        store_zone_id: 'z-merc',
        price: 1.0,
        unit_price: 1.0,
        valid_until: null,
        source_updated_at: '2026-12-05T03:00:00Z',
        recorded_at: '2026-12-05T03:00:00Z',
      },
    ];
    const nutritionRows = [
      {
        ean: '8000139910289',
        nutriscore_grade: 'a',
        nova_group: 1,
        allergens: ['en:gluten'],
        diet_labels: ['en:vegan', 'en:vegetarian'],
        energy_kcal_100g: 351,
        proteins_100g: 14,
        sugars_100g: 3,
        salt_100g: 0,
        ingredients_text: 'Sémola de trigo duro.',
        fetched_at: '2026-12-05T04:00:00Z',
      },
      {
        ean: '8414807514202',
        nutriscore_grade: 'c',
        nova_group: 1,
        allergens: ['en:milk'],
        diet_labels: ['en:vegetarian'],
        energy_kcal_100g: 63,
        proteins_100g: 3.1,
        sugars_100g: 4.6,
        salt_100g: 0.13,
        ingredients_text: 'Leche entera de vaca.',
        fetched_at: '2026-12-05T04:00:00Z',
      },
    ];

    const createQueryBuilder = (table: string, selectCols?: string, opts?: { count?: string; head?: boolean }) => {
      const filters: Array<(row: Record<string, unknown>) => boolean> = [];
      const builder = {
        eq(col: string, val: unknown) {
          filters.push((r) => r[col] === val);
          return builder;
        },
        in(col: string, vals: unknown[]) {
          filters.push((r) => vals.includes(r[col]));
          return builder;
        },
        ilike() {
          return builder;
        },
        or() {
          return builder;
        },
        order() {
          return builder;
        },
        limit() {
          return builder;
        },
        maybeSingle: async () => ({ data: null, error: null }),
        then(resolve: (value: unknown) => void) {
          let source: Array<Record<string, unknown>> = [];
          if (table === 'supermarkets') source = markets;
          else if (table === 'store_zones') source = zones;
          else if (table === 'sync_runs') source = [];
          else if (table === 'supermarket_products') source = products;
          else if (table === 'canonical_products') {
            source = [
              { id: 'canon-pasta', canonical_key: 'pasta', canonical_name: 'Tagliatelle', brand: 'GAROFALO', category: 'Pasta', base_unit: 'kg', ean: '8000139910289' },
              { id: 'canon-leche', canonical_key: 'leche', canonical_name: 'Leche entera', brand: null, category: 'Lácteos', base_unit: 'l', ean: '8414807514202' },
            ];
          } else if (table === 'price_records') source = prices;
          else if (table === 'product_nutrition') source = nutritionRows;

          const filtered = source.filter((row) => filters.every((fn) => fn(row)));
          if (opts?.head) {
            resolve({ count: filtered.length, error: null });
          } else {
            resolve({ data: filtered, error: null });
          }
        },
      };
      void selectCols;
      return builder;
    };

    const mockSupabase = {
      from: (table: string) => ({
        select: (cols?: string, opts?: { count?: string; head?: boolean }) =>
          createQueryBuilder(table, cols, opts),
      }),
    } as unknown as TypedSupabaseClient;

    // 1. Filtro Vegano: mantiene pasta Consum + pasta Mercadona (herencia canónica), descarta leche y sin-nutrición
    const veganRes = await executeProductSearch(
      { query: 'pasta', postalCode: '28010', diet: 'vegan' },
      { supabase: mockSupabase, now: new Date('2026-12-05T12:00:00Z') },
    );
    expect(veganRes.results.map((r) => r.id)).toEqual([
      'prod-pasta-merc',
      'prod-pasta-cons',
    ]);
    expect(veganRes.results[0]?.nutrition?.origin).toBe('canonical');
    expect(veganRes.results[0]?.pricePer100gProtein).toBe(2);

    // 2. Excluir gluten: descarta ambas pastas y el producto sin ficha, deja solo leche (con ficha verificada sin gluten)
    const glutenFreeRes = await executeProductSearch(
      { query: 'alimento', postalCode: '28010', excludeAllergens: 'gluten' },
      { supabase: mockSupabase, now: new Date('2026-12-05T12:00:00Z') },
    );
    expect(glutenFreeRes.results.map((r) => r.id)).toEqual(['prod-leche-cons']);
    expect(glutenFreeRes.results[0]?.pricePer100gProtein).toBe(3);
  });

  it('GET /api/search sigue validando CP inválido cuando se pasan parámetros dietéticos', async () => {
    const response = await searchGet(
      new Request(
        'http://localhost:3000/api/search?q=leche&cp=99&diet=vegan&excludeAllergens=gluten',
      ),
    );
    expect(response.status).toBe(400);
  });

  it('formatDataOriginLabel y formatLoyaltyCardLabel devuelven etiquetas discretas legibles', () => {
    expect(formatDataOriginLabel('ecommerce_api')).toBe('Tienda online');
    expect(formatDataOriginLabel('open_prices')).toBe('Open Prices');
    expect(formatDataOriginLabel('aggregator_apify')).toBe('Catálogo web');
    expect(formatDataOriginLabel('weekly_offer')).toBe('Oferta semanal');
    expect(formatDataOriginLabel('receipt_ocr')).toBe('Ticket verificado');
    expect(formatDataOriginLabel('aisle_scanner')).toBe('Precio en tienda');
    expect(formatDataOriginLabel(null)).toBeNull();
    expect(formatLoyaltyCardLabel('lidl')).toBe('Lidl Plus');
    expect(formatLoyaltyCardLabel('dia')).toBe('Club Dia');
    expect(formatLoyaltyCardLabel('consum')).toBe('Mundo Consum');
    expect(formatLoyaltyCardLabel('other')).toBe('Precio Club');
  });
});
