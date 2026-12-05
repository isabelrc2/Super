import { describe, expect, it } from 'vitest';
import { GET as healthGet } from '@/app/api/health/route';
import { GET as searchGet } from '@/app/api/search/route';
import {
  buildSearchTokens,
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
