import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { TypedSupabaseClient } from '../src/lib/supabase';
import { normalizeRawProduct } from './lib/ingest';
import {
  extractAhorramasCategories,
  fetchAhorramasProducts,
  parseAhorramasCliArgs,
  parseAhorramasGridHtml,
  parseAhorramasPromoValidUntil,
  parseAhorramasUnitPriceText,
  runAhorramasSync,
  type AhorramasStoresFindResponse,
  type FetchLike,
} from './sync-ahorramas';

const storeFixture = JSON.parse(
  readFileSync(resolve('workers/fixtures/ahorramas-store.json'), 'utf8'),
) as AhorramasStoresFindResponse;

const menuFixtureHtml = readFileSync(
  resolve('workers/fixtures/ahorramas-menu.html'),
  'utf8',
);

const gridFixtureHtml = readFileSync(
  resolve('workers/fixtures/ahorramas-grid.html'),
  'utf8',
);

const gridFixtureFinalPageHtml = gridFixtureHtml.replace(
  /<div class="show-more">[\s\S]*?<\/div>\s*<\/div>/,
  '',
);

function createMockSupabase() {
  const insertedSyncRuns: Array<Record<string, unknown>> = [];
  const updatedSyncRuns: Array<Record<string, unknown>> = [];
  const upsertedProducts: Array<Record<string, unknown>> = [];
  const insertedPrices: Array<Record<string, unknown>> = [];

  const supabase = {
    from(table: string) {
      if (table === 'sync_runs') {
        return {
          insert(payload: Record<string, unknown>) {
            insertedSyncRuns.push(payload);
            return {
              select() {
                return {
                  single: async () => ({
                    data: { id: 'sync-run-ahorramas-1' },
                    error: null,
                  }),
                };
              },
            };
          },
          update(patch: Record<string, unknown>) {
            updatedSyncRuns.push(patch);
            return {
              eq: async () => ({ error: null }),
            };
          },
        };
      }

      if (table === 'supermarkets') {
        return {
          select() {
            return {
              eq() {
                return {
                  single: async () => ({
                    data: { id: 'market-ahorramas-id' },
                    error: null,
                  }),
                };
              },
            };
          },
        };
      }

      if (table === 'store_zones') {
        return {
          upsert() {
            return {
              select() {
                return {
                  single: async () => ({
                    data: { id: 'zone-ahorramas-28010' },
                    error: null,
                  }),
                };
              },
            };
          },
        };
      }

      if (table === 'supermarket_products') {
        return {
          upsert(batch: Array<Record<string, unknown>>) {
            upsertedProducts.push(...batch);
            return {
              select: async () => ({
                data: batch.map((row, idx) => ({
                  id: `prod-ahorramas-${idx + 1}`,
                  external_sku: row.external_sku,
                })),
                error: null,
              }),
            };
          },
        };
      }

      if (table === 'price_records') {
        return {
          select() {
            return {
              eq() {
                return {
                  in() {
                    return {
                      gte() {
                        return {
                          order: async () => ({ data: [], error: null }),
                        };
                      },
                    };
                  },
                };
              },
            };
          },
          insert: async (batch: Array<Record<string, unknown>>) => {
            insertedPrices.push(...batch);
            return { error: null };
          },
        };
      }

      throw new Error(`Tabla inesperada en mock Supabase: ${table}`);
    },
  } as unknown as TypedSupabaseClient;

  return {
    supabase,
    insertedSyncRuns,
    updatedSyncRuns,
    upsertedProducts,
    insertedPrices,
  };
}

describe('parseAhorramasCliArgs', () => {
  it('acepta --cp, --postal-code, --limit-categories, --dry-run y --force-prices', () => {
    expect(parseAhorramasCliArgs([])).toEqual({
      postalCode: '28010',
      limitCategories: undefined,
      dryRun: false,
      forcePrices: false,
    });

    expect(
      parseAhorramasCliArgs([
        '--cp=28015',
        '--limit-categories=2',
        '--dry-run',
        '--force-prices',
      ]),
    ).toEqual({
      postalCode: '28015',
      limitCategories: 2,
      dryRun: true,
      forcePrices: true,
    });

    expect(parseAhorramasCliArgs(['--postal-code=28001']).postalCode).toBe(
      '28001',
    );
  });

  it('rechaza códigos postales inválidos, límites inválidos y flags desconocidos', () => {
    expect(() => parseAhorramasCliArgs(['--cp=280'])).toThrow(/inválido/i);
    expect(() => parseAhorramasCliArgs(['--limit-categories=0'])).toThrow(
      /inválido/i,
    );
    expect(() => parseAhorramasCliArgs(['--unknown=1'])).toThrow(
      /no reconocido/i,
    );
  });
});

describe('helpers de parseo Ahorramas', () => {
  it('parsea textos de precio unitario reales de Ahorramas', () => {
    expect(parseAhorramasUnitPriceText('0,99€/LITRO')).toEqual({
      referencePrice: 0.99,
      referenceFormat: 'LITRO',
    });
    expect(parseAhorramasUnitPriceText('2,00€/KG.PESO ESC')).toEqual({
      referencePrice: 2,
      referenceFormat: 'KG.PESO ESC',
    });
    expect(parseAhorramasUnitPriceText('16,99€/Kg')).toEqual({
      referencePrice: 16.99,
      referenceFormat: 'Kg',
    });
  });

  it('parsea la fecha de fin de vigencia promocional a ISO UTC', () => {
    expect(
      parseAhorramasPromoValidUntil('(26/11/26 - 06/01/27)'),
    ).toBe('2027-01-06T22:59:59.000Z');
    expect(
      parseAhorramasPromoValidUntil('Bajada de precio (03/12/2026 - 09/12/2026)'),
    ).toBe('2026-12-09T22:59:59.000Z');
    expect(parseAhorramasPromoValidUntil('')).toBeNull();
  });
});

describe('extractAhorramasCategories (fixture real)', () => {
  it('excluye ofertas, navidad y enlaces informativos y extrae los cgid reales L2 sin ver_todo_*', () => {
    const categories = extractAhorramasCategories(menuFixtureHtml);

    expect(categories.length).toBeGreaterThan(0);
    expect(
      categories.some((c) =>
        ['ofertas', 'navidad', 'listas-rapidas', 'attcliente', 'corporativa'].includes(
          c.parentId,
        ),
      ),
    ).toBe(false);
    expect(categories.some((c) => c.id.startsWith('ver_todo_'))).toBe(false);

    expect(categories.some((c) => c.id === 'carniceria')).toBe(true);
    expect(categories.some((c) => c.id === 'aceite_vinagre_y_sal')).toBe(true);
    expect(categories.some((c) => c.id === 'leche_y_bebidas_vegetales')).toBe(
      true,
    );

    const limited = extractAhorramasCategories(menuFixtureHtml, 2);
    expect(limited).toHaveLength(2);
  });
});

describe('parseAhorramasGridHtml (fixture real)', () => {
  it('extrae ofertas tachadas con validUntil, marca blanca ALIPENDE, SIN MARCA a granel, KG.PESO ESC y detecta CitrusAd', () => {
    const parsed = parseAhorramasGridHtml(
      gridFixtureHtml,
      'Lácteos > Leche',
      '28010',
    );

    expect(parsed.categoryId).toBe('lacteos');
    expect(parsed.hasMore).toBe(true);
    expect(parsed.tiles).toHaveLength(6);

    // Tile 0 (patrocinado) y Tile 1 (orgánico) comparten SKU 62534
    expect(parsed.tiles[0]?.externalId).toBe('62534');
    expect(parsed.tiles[0]?.isCitrusAd).toBe(true);
    expect(parsed.tiles[1]?.externalId).toBe('62534');
    expect(parsed.tiles[1]?.isCitrusAd).toBe(false);

    const lauki = parsed.tiles[1]!.product;
    expect(lauki.supermarketSlug).toBe('ahorramas');
    expect(lauki.brand).toBe('LAUKI');
    expect(lauki.price).toBe(0.99);
    expect(lauki.referencePrice).toBe(0.99);
    expect(lauki.referenceFormat).toBe('LITRO');
    expect(lauki.promoType).toBe('pack_discount');
    expect(lauki.promoMinUnits).toBe(1);
    expect(lauki.validUntil).toBe('2027-01-06T22:59:59.000Z');
    expect(lauki.ean).toBeNull();
    expect(lauki.productUrl).toBe(
      'https://www.ahorramas.com/leche-lauki-1l-semidesnatada-62534.html',
    );

    // Producto a granel con SIN MARCA -> brand null y packSizeText '1 kg'
    const tomate = parsed.tiles.find((t) => t.externalId === '39076')!.product;
    expect(tomate.brand).toBeNull();
    expect(tomate.price).toBe(2.19);
    expect(tomate.packSizeText).toBe('1 kg');
    const normalizedTomate = normalizeRawProduct(tomate);
    expect(normalizedTomate?.unit_type).toBe('kg');
    expect(normalizedTomate?.net_quantity).toBe(1);
    expect(normalizedTomate?.unit_price).toBe(2.19);

    // Producto marca blanca ALIPENDE con /KG.PESO ESC -> normaliza a 'kg'
    const garbanzo = parsed.tiles.find((t) => t.externalId === '60125')!.product;
    expect(garbanzo.brand).toBe('ALIPENDE');
    expect(garbanzo.referenceFormat).toBe('KG.PESO ESC');
    const normalizedGarbanzo = normalizeRawProduct(garbanzo);
    expect(normalizedGarbanzo?.unit_type).toBe('kg');
    expect(normalizedGarbanzo?.unit_price).toBe(2);
    expect(normalizedGarbanzo?.normalized_search_text).toBe(
      'garbanzo cocido 400g',
    );

    // Promo multi-unidad "Compra 2 unidades y paga 1!"
    const kefir = parsed.tiles.find((t) => t.externalId === '88001')!.product;
    expect(kefir.promoType).toBe('pack_discount');
    expect(kefir.promoMinUnits).toBe(2);
    expect(kefir.validUntil).toBe('2026-12-09T22:59:59.000Z');
  });

  it('reconoce promociones 3x2 y 2ª unidad al 50%/70% en .promo-info-label', () => {
    const htmlWithMultiPromo = `
      <div class="product" data-pid="99001">
        <div class="product-tile" data-brand="PASCUAL" data-category1="Lácteos" data-category2="Leche">
          <a href="/leche-pascual-1l-99001.html" class="product-pdp-link">
            <img class="tile-image" src="https://www.ahorramas.com/img/99001.png" alt="Leche Pascual 1L" />
          </a>
          <div class="price"><span class="sales"><span class="value" content="1.25">1,25€</span></span></div>
          <span class="unit-price-per-unit grey">1,25€/LITRO</span>
          <h2 class="link product-name-gtm">Leche entera Pascual 1 L</h2>
          <div class="tile-promotions">
            <div class="promo-info-label">2ª unidad al 50% <span class="promo-date-range">(01/12/26 - 15/12/26)</span></div>
          </div>
        </div>
      </div>
      <input type="hidden" class="category-id" value="leche_y_bebidas_vegetales" />
    `;
    const parsed = parseAhorramasGridHtml(htmlWithMultiPromo, null, '28010');
    expect(parsed.tiles).toHaveLength(1);
    expect(parsed.tiles[0]?.product.promoType).toBe('2nd_50_pct');
    expect(parsed.tiles[0]?.product.promoMinUnits).toBe(2);
    expect(parsed.tiles[0]?.product.validUntil).toBe(
      '2026-12-15T22:59:59.000Z',
    );
  });
});

describe('fetchAhorramasProducts y runAhorramasSync (sin red)', () => {
  it('fija CP 28010 vía Stores-Find, deduplica CitrusAd y persiste exclusivamente por ingest.ts', async () => {
    const calledUrls: string[] = [];
    const fetchMock: FetchLike = async (input) => {
      const url = String(input);
      calledUrls.push(url);

      if (url === 'https://www.ahorramas.com/') {
        return new Response(menuFixtureHtml, {
          status: 200,
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'set-cookie': 'dwsid=test-session-123; Path=/',
          },
        });
      }

      if (url.includes('/Stores-Find?')) {
        return new Response(JSON.stringify(storeFixture), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      if (url.includes('/Search-UpdateGrid?')) {
        const parsedUrl = new URL(url);
        const cgid = parsedUrl.searchParams.get('cgid') ?? 'carniceria';
        const html = gridFixtureFinalPageHtml.replace(
          'value="lacteos"',
          `value="${cgid}"`,
        );
        return new Response(html, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      }

      return new Response('Not Found', { status: 404 });
    };

    const sleepMock = vi.fn(async () => {});
    const logger = { log: vi.fn(), warn: vi.fn() };
    const { supabase, upsertedProducts, insertedPrices, updatedSyncRuns } =
      createMockSupabase();

    const summary = await runAhorramasSync(
      {
        postalCode: '28010',
        limitCategories: 1,
        dryRun: false,
        forcePrices: false,
      },
      {
        fetchFn: fetchMock,
        sleepFn: sleepMock,
        supabase,
        logger,
        randomFn: () => 0.5,
        now: new Date('2026-12-06T22:00:00.000Z'),
      },
    );

    expect(calledUrls.some((u) => u.includes('Stores-Find?postalCode=28010'))).toBe(
      true,
    );
    expect(summary.externalStoreId).toBe('ahorramas:001050');
    expect(summary.categoriesProcessed).toBe(1);
    expect(summary.categoriesFailed).toBe(0);
    // 6 tiles en fixture pero 62534 está duplicado (CitrusAd + orgánico) -> 5 productos únicos
    expect(summary.productsDeduplicated).toBe(5);
    expect(upsertedProducts).toHaveLength(5);
    expect(insertedPrices).toHaveLength(5);
    expect(summary.ingest?.status).toBe('ok');
    expect(updatedSyncRuns[updatedSyncRuns.length - 1]?.status).toBe('ok');
  });

  it('registra fallo en sync_runs mediante recordFailedSyncRun si falla la carga inicial del menú', async () => {
    const fetchMock: FetchLike = async () =>
      new Response('Forbidden', { status: 403 });
    const sleepMock = vi.fn(async () => {});
    const logger = { log: vi.fn(), warn: vi.fn() };
    const { supabase, insertedSyncRuns } = createMockSupabase();

    await expect(
      runAhorramasSync(
        {
          postalCode: '28010',
          limitCategories: 1,
          dryRun: false,
          forcePrices: false,
        },
        {
          fetchFn: fetchMock,
          sleepFn: sleepMock,
          supabase,
          logger,
          now: new Date('2026-12-06T22:00:00.000Z'),
        },
      ),
    ).rejects.toThrow(/HTTP 403/);

    expect(insertedSyncRuns).toHaveLength(1);
    expect(insertedSyncRuns[0]?.supermarket_slug).toBe('ahorramas');
    expect(insertedSyncRuns[0]?.status).toBe('error');
  });

  it('soporta modo --dry-run en fetchAhorramasProducts sin tocar Supabase', async () => {
    const fetchMock: FetchLike = async (input) => {
      const url = String(input);
      if (url === 'https://www.ahorramas.com/') {
        return new Response(menuFixtureHtml, { status: 200 });
      }
      if (url.includes('/Stores-Find?')) {
        return new Response(JSON.stringify(storeFixture), { status: 200 });
      }
      const cgid = new URL(url).searchParams.get('cgid') ?? 'carniceria';
      return new Response(
        gridFixtureFinalPageHtml.replace('value="lacteos"', `value="${cgid}"`),
        { status: 200 },
      );
    };

    const result = await fetchAhorramasProducts(
      { postalCode: '28010', limitCategories: 2 },
      {
        fetchFn: fetchMock,
        sleepFn: async () => {},
        logger: { log: vi.fn(), warn: vi.fn() },
        randomFn: () => 0.1,
      },
    );

    expect(result.categoriesTotal).toBe(2);
    expect(result.categoriesProcessed).toBe(2);
    expect(result.products).toHaveLength(5);
  });
});
