import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { TypedSupabaseClient } from '../src/lib/supabase';
import { normalizeRawProduct } from './lib/ingest';
import {
  cleanLidlPackagingText,
  extractLidlCampaignPaths,
  LidlAntiBotError,
  parseLidlCampaignHtml,
  parseLidlCliArgs,
  syncLidl,
  type FetchLike,
} from './sync-lidl';

const FIXTURES_DIR = resolve(__dirname, 'fixtures');
const HUB_HTML = readFileSync(resolve(FIXTURES_DIR, 'lidl-hub.html'), 'utf8');
const OFFERS_HTML = readFileSync(
  resolve(FIXTURES_DIR, 'lidl-offers.html'),
  'utf8',
);

const NOW = new Date('2026-12-08T12:00:00.000Z');

function makeHtmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}

function createLidlSupabaseMock() {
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
                  data: { id: 'run-lidl-1' },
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
              single: async () => ({ data: { id: 'sup-lidl' }, error: null }),
            }),
          }),
        };
      }
      if (table === 'store_zones') {
        return {
          upsert: () => ({
            select: () => ({
              single: async () => ({
                data: { id: 'zone-lidl-28010' },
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

describe('workers/sync-lidl', () => {
  it('parsea argumentos CLI correctamente', () => {
    expect(parseLidlCliArgs([])).toEqual({
      postalCode: '28010',
      limitCategories: undefined,
      dryRun: false,
      forcePrices: false,
    });
    expect(
      parseLidlCliArgs(['--cp=28010', '--limit-categories=2', '--dry-run']),
    ).toEqual({
      postalCode: '28010',
      limitCategories: 2,
      dryRun: true,
      forcePrices: false,
    });
    expect(() => parseLidlCliArgs(['--cp=abc'])).toThrow(/inválido/i);
  });

  it('descubre campañas de alimentación desde el hub excluyendo jardín, bazar, moda y consejos', () => {
    const paths = extractLidlCampaignPaths(HUB_HTML, false);
    expect(paths).toEqual([
      '/c/store/ofertas-semanales/a10089449',
      '/c/store/tus-otras-marcas-de-siempre/a10089613',
      '/c/store/super-finde/a10089450',
      '/c/frescos-carne/s10089402',
    ]);
  });

  it('normaliza formatos reales del CMS de Lidl ("5 / l", rangos "aprox.. 500-600 g", "Paquete")', () => {
    expect(cleanLidlPackagingText('5 / l')).toBe('5 l');
    expect(cleanLidlPackagingText('aprox.. 500-600 g')).toBe('550 g');
    expect(cleanLidlPackagingText('Aprox.350 g')).toBe('350 g');
    expect(cleanLidlPackagingText('Paquete')).toBe('1 ud');
  });

  it('separa PVP estándar vs Lidl Plus, ajusta mallas /kg, limpia marca "-" y descarta ofertas futuras, caducadas y NonFood', () => {
    const { products, regionPriceId } = parseLidlCampaignHtml(OFFERS_HTML, {
      postalCode: '28010',
      now: NOW,
    });

    expect(regionPriceId).toBe('1');
    // 5 activas de alimentación; excluye 19000001 (futura), 19000002 (caducada) y 19000003 (PARKSIDE NonFood)
    expect(products.map((p) => p.externalId)).toEqual([
      '11001540',
      '11031754',
      '11150788',
      '12322145',
      '11033183',
    ]);

    // 1. Lidl Plus: PVP estándar 2.25 €, Lidl Plus 1.85 €
    const almendra = products.find((p) => p.externalId === '11001540')!;
    expect(almendra).toMatchObject({
      brand: 'ALESTO',
      price: 2.25,
      loyaltyPrice: 1.85,
      validUntil: '2026-12-14T22:59:59.000Z',
      dataOrigin: 'weekly_offer',
      ean: null, // IAN de 7 dígitos no es EAN-8/13
    });

    // 2. Oferta estándar con EAN-13 válido
    const nata = products.find((p) => p.externalId === '11031754')!;
    expect(nata).toMatchObject({
      brand: 'MILBONA',
      ean: '8412345678901',
      price: 1.49,
      loyaltyPrice: null,
      promoType: 'pack_discount',
      validUntil: '2026-12-13T22:59:59.000Z',
    });

    // 3. Malla 3 kg con precio/kg -> 4.17 € malla (2.85 € con Lidl Plus) y unit_price = 1.39 €/kg
    const naranja = products.find((p) => p.externalId === '11150788')!;
    expect(naranja).toMatchObject({
      price: 4.17,
      loyaltyPrice: 2.85,
      referencePrice: 1.39,
      referenceFormat: 'kg',
    });
    const normNaranja = normalizeRawProduct(naranja);
    expect(normNaranja?.unit_type).toBe('kg');
    expect(normNaranja?.unit_price).toBe(1.39);
    expect(normNaranja?.net_quantity).toBe(3);

    // 4. Carbonell "5 / l" -> 5 L -> 3.79 €/L
    const carbonell = products.find((p) => p.externalId === '12322145')!;
    const normCarbonell = normalizeRawProduct(carbonell);
    expect(normCarbonell?.unit_type).toBe('l');
    expect(normCarbonell?.net_quantity).toBe(5);
    expect(normCarbonell?.unit_price).toBe(3.79);

    // 5. Marca "-" limpiada a null y rango "aprox.. 500-600 g" -> 550 g
    const bacalao = products.find((p) => p.externalId === '11033183')!;
    expect(bacalao.name).toBe('Filete de bacalao al punto de sal');
    expect(bacalao.brand).toBeNull();
    expect(bacalao.packSizeText).toBe('550 g');
  });

  it('activa ofertas futuras (Súper Finde) cuando `now` entra dentro de su ventana de vigencia', () => {
    const saturday = new Date('2026-12-12T10:00:00.000Z');
    const { products } = parseLidlCampaignHtml(OFFERS_HTML, {
      postalCode: '28010',
      now: saturday,
    });
    const zumo = products.find((p) => p.externalId === '19000001');
    expect(zumo).toBeDefined();
    expect(zumo).toMatchObject({
      price: 1.75,
      loyaltyPrice: 1.45,
      validUntil: '2026-12-13T22:59:59.000Z',
    });
  });

  it('persiste vía ingestProducts con data_origin=weekly_offer y loyalty_price', async () => {
    const mockDb = createLidlSupabaseMock();
    const fetchMock: FetchLike = async (input) => {
      const url = String(input);
      if (url.includes('/c/alimentacion/s10068374')) {
        return makeHtmlResponse(HUB_HTML);
      }
      return makeHtmlResponse(OFFERS_HTML);
    };

    const summary = await syncLidl(
      {
        postalCode: '28010',
        limitCategories: 1,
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

    expect(summary.externalStoreId).toBe('lidl:region-1');
    expect(summary.productsDeduplicated).toBe(5);
    expect(summary.lidlPlusOffersCount).toBe(2);
    expect(summary.ingest?.status).toBe('ok');
    expect(summary.ingest?.productsUpserted).toBe(5);

    const almendraPrice = (
      mockDb.priceInserts as Array<{
        supermarket_product_id: string;
        price: number;
        loyalty_price?: number;
        valid_until?: string;
        data_origin: string;
      }>
    ).find((r) => r.supermarket_product_id === 'prod-11001540');

    expect(almendraPrice).toMatchObject({
      price: 2.25,
      loyalty_price: 1.85,
      valid_until: '2026-12-14T22:59:59.000Z',
      data_origin: 'weekly_offer',
    });
  });

  it('aborta limpiamente ante reto anti-bot/CAPTCHA y registra el fallo en sync_runs', async () => {
    const mockDb = createLidlSupabaseMock();
    const fetchMock: FetchLike = async () =>
      makeHtmlResponse('<html><body>Forbidden</body></html>', 403);

    await expect(
      syncLidl(
        {
          postalCode: '28010',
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
    ).rejects.toThrow(LidlAntiBotError);

    expect(mockDb.syncRunInserts).toHaveLength(1);
    expect(mockDb.syncRunInserts[0]).toMatchObject({
      supermarket_slug: 'lidl',
      postal_code: '28010',
      status: 'error',
    });
  });
});
