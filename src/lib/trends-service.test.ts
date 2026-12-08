import { describe, expect, it, vi } from 'vitest';
import { GET as trendsGet } from '@/app/api/trends/route';
import { sanitizeNextPath } from '@/lib/auth-client';
import type {
  ProductPriceTrendRow,
  TypedSupabaseClient,
} from '@/lib/supabase';
import {
  detectShrinkflation,
  fetchOffersRadarData,
  filterPersonalWatchAlerts,
  filterStockpileAlerts,
  mapTrendRowsToRadarItems,
  sliceHistoryByDays,
  type PriceHistoryPoint,
  type ProductMetadataRow,
  type StockpileGroupMembership,
  type SupermarketMetaRow,
} from '@/lib/trends-service';

describe('detectShrinkflation', () => {
  it('detecta reduflación cuando baja la cantidad base y el precio se mantiene o sube', () => {
    expect(
      detectShrinkflation({
        currentPrice: 2.5,
        previousPrice: 2.5,
        currentBaseQuantity: 0.45,
        previousBaseQuantity: 0.5,
      }),
    ).toEqual({
      isShrinkflation: true,
      quantityDeltaPct: -10,
    });

    expect(
      detectShrinkflation({
        currentPrice: 2.7,
        previousPrice: 2.5,
        currentBaseQuantity: 0.4,
        previousBaseQuantity: 0.5,
      }),
    ).toEqual({
      isShrinkflation: true,
      quantityDeltaPct: -20,
    });
  });

  it('NO marca reduflación si baja el precio junto con el formato o si aumenta el tamaño', () => {
    expect(
      detectShrinkflation({
        currentPrice: 2.0,
        previousPrice: 2.5,
        currentBaseQuantity: 0.4,
        previousBaseQuantity: 0.5,
      }),
    ).toEqual({
      isShrinkflation: false,
      quantityDeltaPct: -20,
    });

    expect(
      detectShrinkflation({
        currentPrice: 2.5,
        previousPrice: 2.5,
        currentBaseQuantity: 0.6,
        previousBaseQuantity: 0.5,
      }),
    ).toEqual({
      isShrinkflation: false,
      quantityDeltaPct: 20,
    });
  });
});

describe('sliceHistoryByDays', () => {
  const NOW = new Date('2026-12-05T12:00:00.000Z');
  const points: PriceHistoryPoint[] = [
    {
      recordedAt: '2026-08-01T10:00:00.000Z', // > 90 días
      price: 1.5,
      unitPrice: 3.0,
      baseQuantity: 0.5,
    },
    {
      recordedAt: '2026-10-01T10:00:00.000Z', // 65 días (entra en 90d, no en 30d)
      price: 1.4,
      unitPrice: 2.8,
      baseQuantity: 0.5,
    },
    {
      recordedAt: '2026-12-04T10:00:00.000Z', // 1 día
      price: 1.2,
      unitPrice: 2.4,
      baseQuantity: 0.5,
    },
    {
      recordedAt: '2026-11-20T10:00:00.000Z', // 15 días
      price: 1.35,
      unitPrice: 2.7,
      baseQuantity: 0.5,
    },
  ];

  it('filtra correctamente ventanas de 30 y 90 días ordenadas cronológicamente', () => {
    const h30 = sliceHistoryByDays(points, 30, NOW);
    expect(h30.map((p) => p.price)).toEqual([1.35, 1.2]);

    const h90 = sliceHistoryByDays(points, 90, NOW);
    expect(h90.map((p) => p.price)).toEqual([1.4, 1.35, 1.2]);
  });
});

describe('mapTrendRowsToRadarItems y filterPersonalWatchAlerts', () => {
  const NOW = new Date('2026-12-05T12:00:00.000Z');

  const productsById = new Map<string, ProductMetadataRow>([
    [
      'p-drop',
      {
        id: 'p-drop',
        supermarket_id: 'sup-dia',
        raw_name: 'Aceite de oliva virgen extra 1 L',
        brand: 'Dia',
        category_name: 'Aceites',
        image_url: null,
        product_url: 'https://www.dia.es/p-drop',
        net_quantity: 1,
        unit_type: 'l',
      },
    ],
    [
      'p-shrink',
      {
        id: 'p-shrink',
        supermarket_id: 'sup-mercadona',
        raw_name: 'Galletas María 450 g',
        brand: 'Hacendado',
        category_name: 'Desayuno',
        image_url: null,
        product_url: 'https://tienda.mercadona.es/p-shrink',
        net_quantity: 0.45,
        unit_type: 'kg',
      },
    ],
  ]);

  const supermarketsById = new Map<string, SupermarketMetaRow>([
    ['sup-dia', { id: 'sup-dia', slug: 'dia', name: 'Dia' }],
    [
      'sup-mercadona',
      { id: 'sup-mercadona', slug: 'mercadona', name: 'Mercadona' },
    ],
  ]);

  const rows: ProductPriceTrendRow[] = [
    {
      supermarket_product_id: 'p-drop',
      store_zone_id: 'z-28010',
      current_price: 6.95,
      current_unit_price: 6.95,
      current_base_quantity: 1,
      loyalty_price: null,
      promo_type: 'none',
      promo_min_units: 1,
      valid_until: null,
      last_updated_at: '2026-12-05T03:30:00.000Z',
      previous_price: 8.5,
      previous_unit_price: 8.5,
      previous_base_quantity: 1,
      delta_prev_pct: -18.24,
      delta_30d_avg_pct: -12.5,
      avg_unit_price_30d: 7.94,
      min_unit_price_30d: 6.95,
      is_recent_drop: true,
      is_30d_low: true,
      is_shrinkflation: false,
      quantity_delta_pct: 0,
    },
    {
      supermarket_product_id: 'p-shrink',
      store_zone_id: 'z-28010',
      current_price: 1.5,
      current_unit_price: 3.3333,
      current_base_quantity: 0.45,
      loyalty_price: null,
      promo_type: 'none',
      promo_min_units: 1,
      valid_until: null,
      last_updated_at: '2026-12-05T03:30:00.000Z',
      previous_price: 1.5,
      previous_unit_price: 3.0,
      previous_base_quantity: 0.5,
      delta_prev_pct: 11.11,
      delta_30d_avg_pct: 5.5,
      avg_unit_price_30d: 3.16,
      min_unit_price_30d: 3.0,
      is_recent_drop: false,
      is_30d_low: false,
      is_shrinkflation: true,
      quantity_delta_pct: -10,
    },
  ];

  it('mapea filas de tendencia, formatea envase previo/actual y adjunta historial 30/90d', () => {
    const historyByProductId = new Map<string, PriceHistoryPoint[]>([
      [
        'p-drop',
        [
          {
            recordedAt: '2026-10-15T10:00:00.000Z',
            price: 8.5,
            unitPrice: 8.5,
            baseQuantity: 1,
          },
          {
            recordedAt: '2026-12-05T03:30:00.000Z',
            price: 6.95,
            unitPrice: 6.95,
            baseQuantity: 1,
          },
        ],
      ],
    ]);

    const mapped = mapTrendRowsToRadarItems({
      rows,
      productsById,
      supermarketsById,
      historyByProductId,
      sortMode: 'drops',
      now: NOW,
    });

    expect(mapped).toHaveLength(2);
    expect(mapped[0]?.productId).toBe('p-drop');
    expect(mapped[0]?.formattedFormat).toBe('1 L');
    expect(mapped[0]?.history30d).toHaveLength(1);
    expect(mapped[0]?.history90d).toHaveLength(2);

    const shrinkItem = mapped.find((m) => m.productId === 'p-shrink');
    expect(shrinkItem?.isShrinkflation).toBe(true);
    expect(shrinkItem?.previousFormattedFormat).toBe('500 g');
    expect(shrinkItem?.formattedFormat).toBe('450 g');
  });

  it('descarta en tiempo real ofertas caducadas (valid_until < now) aunque permanezcan en la vista materializada', () => {
    const expiredRow: ProductPriceTrendRow = {
      ...rows[0]!,
      supermarket_product_id: 'p-drop',
      valid_until: '2026-12-05T11:59:59.000Z', // 1 segundo antes de NOW (12:00:00Z)
    };
    const activeRow: ProductPriceTrendRow = {
      ...rows[1]!,
      supermarket_product_id: 'p-shrink',
      valid_until: '2026-12-06T22:59:59.000Z',
    };

    const mapped = mapTrendRowsToRadarItems({
      rows: [expiredRow, activeRow],
      productsById,
      supermarketsById,
      historyByProductId: new Map(),
      sortMode: 'drops',
      now: NOW,
    });

    expect(mapped).toHaveLength(1);
    expect(mapped[0]?.productId).toBe('p-shrink');
    expect(mapped[0]?.validUntil).toBe('2026-12-06T22:59:59.000Z');
  });

  it('filtra alertas personales de price_watchlists respetando target_unit_price y min_drop_percent', () => {
    const mapped = mapTrendRowsToRadarItems({
      rows,
      productsById,
      supermarketsById,
      historyByProductId: new Map(),
      sortMode: 'drops',
      now: NOW,
    });

    const alerts = filterPersonalWatchAlerts({
      items: mapped,
      watchlists: [
        {
          supermarket_product_id: 'p-drop',
          target_unit_price: 7.0,
          min_drop_percent: 10,
          is_active: true,
        },
      ],
    });

    expect(alerts[0]?.productId).toBe('p-drop');
    expect(alerts[0]?.meetsTargetPrice).toBe(true);
    expect(alerts[0]?.meetsDropThreshold).toBe(true);
    expect(alerts[0]?.source).toBe('watchlist');
  });

  it('filterStockpileAlerts selecciona solo grupos no perecederos en mínimo 30d respetando exclusiones, maxPackSize y maxAcceptableUnitPrice', () => {
    const extendedProducts = new Map<string, ProductMetadataRow>([
      ...productsById.entries(),
      [
        'p-tier3-low',
        {
          id: 'p-tier3-low',
          supermarket_id: 'sup-mercadona',
          raw_name: 'Arroz redondo 1 kg',
          brand: 'Hacendado',
          category_name: 'Arroz',
          image_url: null,
          product_url: null,
          net_quantity: 1,
          unit_type: 'kg',
        },
      ],
      [
        'p-too-big',
        {
          id: 'p-too-big',
          supermarket_id: 'sup-dia',
          raw_name: 'Aceite garrafa 5 L',
          brand: 'Dia',
          category_name: 'Aceites',
          image_url: null,
          product_url: null,
          net_quantity: 5,
          unit_type: 'l',
        },
      ],
      [
        'p-excluded',
        {
          id: 'p-excluded',
          supermarket_id: 'sup-dia',
          raw_name: 'Café marca descartada 250 g',
          brand: 'Otra',
          category_name: 'Café',
          image_url: null,
          product_url: null,
          net_quantity: 0.25,
          unit_type: 'kg',
        },
      ],
    ]);

    const extendedRows: ProductPriceTrendRow[] = [
      ...rows,
      {
        ...rows[0]!,
        supermarket_product_id: 'p-tier3-low',
        current_price: 1.1,
        current_unit_price: 1.1,
        current_base_quantity: 1,
        delta_30d_avg_pct: -20.0,
        is_30d_low: true,
        is_recent_drop: false,
      },
      {
        ...rows[0]!,
        supermarket_product_id: 'p-too-big',
        current_price: 30.0,
        current_unit_price: 6.0,
        current_base_quantity: 5,
        delta_30d_avg_pct: -15.0,
        is_30d_low: true,
      },
      {
        ...rows[0]!,
        supermarket_product_id: 'p-excluded',
        current_price: 1.8,
        current_unit_price: 7.2,
        current_base_quantity: 0.25,
        delta_30d_avg_pct: -25.0,
        is_30d_low: true,
      },
    ];

    const mapped = mapTrendRowsToRadarItems({
      rows: extendedRows,
      productsById: extendedProducts,
      supermarketsById,
      historyByProductId: new Map(),
      sortMode: 'drops',
      now: NOW,
    });

    const memberships: StockpileGroupMembership[] = [
      {
        categoryId: 'cat-aceite',
        categoryName: 'Aceite Virgen Extra',
        colorHex: '#16a34a',
        isNonPerishable: true,
        maxPackSize: 2, // Permite 1 L (p-drop) pero bloquea 5 L (p-too-big)
        productId: 'p-drop',
        qualityTier: 1,
        maxAcceptableUnitPrice: 7.5,
      },
      {
        categoryId: 'cat-aceite',
        categoryName: 'Aceite Virgen Extra',
        colorHex: '#16a34a',
        isNonPerishable: true,
        maxPackSize: 2,
        productId: 'p-too-big',
        qualityTier: 2,
        maxAcceptableUnitPrice: null,
      },
      {
        categoryId: 'cat-arroz',
        categoryName: 'Arroz despensa',
        colorHex: '#d97706',
        isNonPerishable: true,
        maxPackSize: null,
        productId: 'p-tier3-low',
        qualityTier: 3, // Elegible porque is30dLow === true
        maxAcceptableUnitPrice: 1.2,
      },
      {
        categoryId: 'cat-cafe',
        categoryName: 'Café',
        colorHex: '#475569',
        isNonPerishable: true,
        maxPackSize: null,
        productId: 'p-excluded',
        qualityTier: 2,
        maxAcceptableUnitPrice: null,
      },
      {
        categoryId: 'cat-fresco',
        categoryName: 'Galletas perecederas',
        colorHex: '#e11d48',
        isNonPerishable: false, // Perecedero: nunca entra en acopio
        maxPackSize: null,
        productId: 'p-shrink',
        qualityTier: 1,
        maxAcceptableUnitPrice: null,
      },
    ];

    const stockpile = filterStockpileAlerts({
      items: mapped,
      memberships,
      excludedProductIds: new Set(['p-excluded']),
    });

    // Ordenado por delta30dAvgPct ASC: p-tier3-low (-20%) antes que p-drop (-12.5%)
    expect(stockpile.map((s) => s.productId)).toEqual([
      'p-tier3-low',
      'p-drop',
    ]);
    expect(stockpile[0]?.categoryName).toBe('Arroz despensa');
    expect(stockpile[1]?.categoryName).toBe('Aceite Virgen Extra');
  });
});

describe('sanitizeNextPath y GET /api/trends', () => {
  it('bloquea redirecciones externas (open-redirect) y permite rutas internas', () => {
    expect(sanitizeNextPath('/ofertas')).toBe('/ofertas');
    expect(sanitizeNextPath('/?cp=28010')).toBe('/?cp=28010');
    expect(sanitizeNextPath('https://evil.example/phish')).toBe('/ofertas');
    expect(sanitizeNextPath('//evil.example')).toBe('/ofertas');
    expect(sanitizeNextPath(undefined)).toBe('/ofertas');
  });

  it('GET /api/trends devuelve HTTP 400 ante código postal inválido', async () => {
    const response = await trendsGet(
      new Request('http://localhost:3000/api/trends?cp=abc'),
    );
    expect(response.status).toBe(400);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = (await response.json()) as { error: string };
    expect(body.error).toMatch(/Código postal inválido/);
  });

  it('fetchOffersRadarData rellena stockpileAlerts y stats para usuario autenticado y los deja vacíos en anónimo', async () => {
    const tables: Record<string, Array<Record<string, unknown>>> = {
      supermarkets: [
        {
          id: 'sup-dia',
          slug: 'dia',
          name: 'Dia',
          data_source: 'direct_internal_api',
        },
      ],
      store_zones: [
        { id: 'z-28010', supermarket_id: 'sup-dia', postal_code: '28010' },
      ],
      price_watchlists: [],
      custom_categories: [
        {
          id: 'cat-oil',
          name: 'Aceite despensa',
          color_hex: '#16a34a',
          is_non_perishable: true,
          max_pack_size: 2,
        },
        {
          id: 'cat-fresh',
          name: 'Fruta',
          color_hex: '#e11d48',
          is_non_perishable: false,
          max_pack_size: null,
        },
      ],
      custom_category_items: [
        {
          custom_category_id: 'cat-oil',
          supermarket_product_id: 'p-oil',
          quality_tier: 1,
          max_acceptable_unit_price: 8.0,
        },
      ],
      shopping_list_items: [],
      user_product_exclusions: [],
      supermarket_products: [
        {
          id: 'p-oil',
          supermarket_id: 'sup-dia',
          raw_name: 'Aceite de oliva virgen extra 1 L',
          brand: 'Dia',
          category_name: 'Aceites',
          image_url: null,
          product_url: null,
          net_quantity: 1,
          unit_type: 'l',
        },
      ],
      price_records: [
        {
          supermarket_product_id: 'p-oil',
          price: 6.95,
          unit_price: 6.95,
          base_quantity: 1,
          valid_until: null,
          recorded_at: '2026-12-05T03:30:00.000Z',
        },
      ],
      canonical_products: [],
    };

    const trendRow: ProductPriceTrendRow = {
      supermarket_product_id: 'p-oil',
      store_zone_id: 'z-28010',
      current_price: 6.95,
      current_unit_price: 6.95,
      current_base_quantity: 1,
      loyalty_price: null,
      promo_type: 'none',
      promo_min_units: 1,
      valid_until: null,
      last_updated_at: '2026-12-05T03:30:00.000Z',
      previous_price: 8.2,
      previous_unit_price: 8.2,
      previous_base_quantity: 1,
      delta_prev_pct: -15.24,
      delta_30d_avg_pct: -10.5,
      avg_unit_price_30d: 7.77,
      min_unit_price_30d: 6.95,
      is_recent_drop: true,
      is_30d_low: true,
      is_shrinkflation: false,
      quantity_delta_pct: 0,
    };

    const mockSupabase = {
      from: (table: string) => {
        const builder = {
          select: () => builder,
          eq: () => builder,
          in: () => builder,
          not: () => builder,
          or: () => builder,
          gte: () => builder,
          order: () => builder,
          limit: () => builder,
          then: (
            resolve: (v: { data: unknown[]; error: null }) => unknown,
            reject?: (r: unknown) => unknown,
          ) =>
            Promise.resolve({ data: tables[table] ?? [], error: null }).then(
              resolve,
              reject,
            ),
        };
        return builder;
      },
      rpc: vi.fn(
        async (
          _fn: string,
          args?: {
            only_shrinkflation?: boolean;
            product_ids?: string[] | null;
          },
        ) => {
          if (args?.only_shrinkflation) {
            return { data: [], error: null };
          }
          if (args?.product_ids) {
            return { data: [trendRow], error: null };
          }
          return { data: [trendRow], error: null };
        },
      ),
    } as unknown as TypedSupabaseClient;

    const now = new Date('2026-12-05T12:00:00.000Z');
    const authData = await fetchOffersRadarData(
      { postalCode: '28010', userId: 'user-1' },
      { supabase: mockSupabase, now },
    );

    expect(authData.isAuthenticated).toBe(true);
    expect(authData.stats.nonPerishableGroupsCount).toBe(1);
    expect(authData.stats.stockpileCount).toBe(1);
    expect(authData.stockpileAlerts).toHaveLength(1);
    expect(authData.stockpileAlerts[0]?.categoryName).toBe('Aceite despensa');

    const anonData = await fetchOffersRadarData(
      { postalCode: '28010', userId: null },
      { supabase: mockSupabase, now },
    );
    expect(anonData.isAuthenticated).toBe(false);
    expect(anonData.stockpileAlerts).toHaveLength(0);
    expect(anonData.stats.stockpileCount).toBe(0);
    expect(anonData.stats.nonPerishableGroupsCount).toBe(0);
  });
});
