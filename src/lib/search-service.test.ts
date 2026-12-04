import { describe, expect, it } from 'vitest';
import { GET as searchGet } from '@/app/api/search/route';
import {
  buildSearchTokens,
  formatNetQuantity,
  isEanQuery,
  isOlderThanSevenDays,
  isValidPostalCode,
  selectLatestPriceRecords,
  sortSearchItems,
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
