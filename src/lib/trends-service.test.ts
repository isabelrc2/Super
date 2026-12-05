import { describe, expect, it } from 'vitest';
import { GET as trendsGet } from '@/app/api/trends/route';
import { sanitizeNextPath } from '@/lib/auth-client';
import type { ProductPriceTrendRow } from '@/lib/supabase';
import {
  detectShrinkflation,
  filterPersonalWatchAlerts,
  mapTrendRowsToRadarItems,
  sliceHistoryByDays,
  type PriceHistoryPoint,
  type ProductMetadataRow,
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
});
