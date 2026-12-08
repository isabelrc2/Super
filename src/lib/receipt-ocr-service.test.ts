import { deflateSync } from 'node:zlib';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/auth', () => ({
  getOptionalUser: vi.fn(),
  createSupabaseServerClient: vi.fn(),
}));

import { POST as parsePost } from '@/app/api/receipts/parse/route';
import {
  DELETE as confirmDelete,
  POST as confirmPost,
} from '@/app/api/receipts/confirm/route';
import { createSupabaseServerClient, getOptionalUser } from '@/lib/auth';
import {
  buildReceiptWhiteLabelKey,
  computeMedian,
  confirmReceiptUpload,
  evaluatePriceOutlier,
  parseAndMatchReceipt,
  ReceiptServiceError,
} from '@/lib/receipt-ocr-service';
import type { TypedSupabaseClient } from '@/lib/supabase';

const USER_ID = '11111111-1111-4111-8111-111111111111';

function buildMinimalPdf(lines: string[]): Uint8Array {
  const ops = [
    'BT',
    '/F1 10 Tf',
    '1 0 0 1 40 760 Tm',
    ...lines.map((line, i) =>
      i === 0 ? `(${line}) Tj` : `0 -14 Td (${line}) Tj`,
    ),
    'ET',
  ].join('\n');
  const deflated = deflateSync(Buffer.from(ops, 'latin1')).toString('latin1');
  const pdf = `%PDF-1.4\n1 0 obj\n<< /Filter /FlateDecode /Length ${deflated.length} >>\nstream\n${deflated}\nendstream\nendobj\n%%EOF\n`;
  return Uint8Array.from(Buffer.from(pdf, 'latin1'));
}

type MockTableRow = Record<string, unknown>;

function createMockDb() {
  const db: Record<string, MockTableRow[]> = {
    supermarkets: [
      { id: 'sup-lidl', slug: 'lidl', name: 'Lidl', data_source: 'hybrid_web_and_receipts' },
      { id: 'sup-carrefour', slug: 'carrefour', name: 'Carrefour', data_source: 'third_party_aggregator' },
      { id: 'sup-mercadona', slug: 'mercadona', name: 'Mercadona', data_source: 'direct_internal_api' },
    ],
    store_zones: [
      { id: 'zone-mercadona', supermarket_id: 'sup-mercadona', postal_code: '28010', external_store_id: 'mad1' },
      { id: 'zone-lidl', supermarket_id: 'sup-lidl', postal_code: '28010', external_store_id: 'lidl:28' },
    ],
    canonical_products: [
      {
        id: 'canon-leche',
        canonical_key: 'leche_entera_l',
        canonical_name: 'Leche entera',
        normalized_name: 'leche entera',
        base_unit: 'l',
        ean: null,
      },
      {
        id: 'canon-activia',
        canonical_key: 'ean:8410500003654',
        canonical_name: 'Activia 0% Piña Pack 4',
        normalized_name: 'activia 0 pina',
        base_unit: 'ud',
        ean: '8410500003654',
      },
    ],
    supermarket_products: [
      {
        id: 'prod-merc-leche',
        supermarket_id: 'sup-mercadona',
        external_sku: 'm-leche',
        ean_barcode: null,
        brand: 'Hacendado',
        raw_name: 'Leche entera Hacendado 1 L',
        category_name: 'Lácteos',
        image_url: null,
        product_url: null,
        net_quantity: 1,
        unit_type: 'l',
        canonical_product_id: 'canon-leche',
      },
      {
        id: 'prod-lidl-leche',
        supermarket_id: 'sup-lidl',
        external_sku: 'lidl-existing-leche-1l',
        ean_barcode: null,
        brand: 'Milbona',
        raw_name: 'Leche entera Milbona 1 L',
        category_name: 'Lácteos',
        image_url: 'https://img.example/milbona.jpg',
        product_url: null,
        net_quantity: 1,
        unit_type: 'l',
        canonical_product_id: 'canon-leche',
      },
    ],
    price_records: [
      {
        id: 'pr-merc-leche',
        supermarket_product_id: 'prod-merc-leche',
        store_zone_id: 'zone-mercadona',
        price: 0.95,
        unit_price: 0.95,
        base_quantity: 1,
        valid_until: null,
        data_origin: 'ecommerce_api',
        recorded_at: '2026-12-08T03:00:00.000Z',
      },
    ],
    sync_runs: [],
    receipt_uploads: [],
  };

  const canonicalAssignments: unknown[] = [];

  const makeClient = (): TypedSupabaseClient => {
    const makeBuilder = (table: string) => {
      const filters: Array<
        | { type: 'eq'; col: string; val: unknown }
        | { type: 'in'; col: string; vals: unknown[] }
        | { type: 'gte'; col: string; val: string }
      > = [];
      let orderBy: { col: string; asc: boolean } | null = null;
      let limitN: number | null = null;

      const execSelect = async () => {
        let rows = [...(db[table] ?? [])];
        for (const f of filters) {
          if (f.type === 'eq') {
            rows = rows.filter((r) => r[f.col] === f.val);
          } else if (f.type === 'in') {
            const set = new Set(f.vals);
            rows = rows.filter((r) => set.has(r[f.col]));
          } else if (f.type === 'gte') {
            rows = rows.filter(
              (r) => typeof r[f.col] === 'string' && (r[f.col] as string) >= f.val,
            );
          }
        }
        if (orderBy) {
          const { col, asc } = orderBy;
          rows.sort((a, b) =>
            asc
              ? String(a[col] ?? '').localeCompare(String(b[col] ?? ''))
              : String(b[col] ?? '').localeCompare(String(a[col] ?? '')),
          );
        }
        if (limitN !== null) {
          rows = rows.slice(0, limitN);
        }
        return { data: rows, error: null };
      };

      const builder = {
        select: () => builder,
        eq: (col: string, val: unknown) => {
          filters.push({ type: 'eq', col, val });
          return builder;
        },
        in: (col: string, vals: unknown[]) => {
          filters.push({ type: 'in', col, vals });
          return builder;
        },
        or: () => builder,
        gte: (col: string, val: string) => {
          filters.push({ type: 'gte', col, val });
          return builder;
        },
        order: (col: string, opts?: { ascending?: boolean }) => {
          orderBy = { col, asc: opts?.ascending ?? true };
          return builder;
        },
        limit: (n: number) => {
          limitN = n;
          return builder;
        },
        single: async () => {
          const res = await execSelect();
          return { data: res.data[0] ?? null, error: null };
        },
        insert: (payload: MockTableRow | MockTableRow[]) => {
          const rows = Array.isArray(payload) ? payload : [payload];
          const inserted = rows.map((row, idx) => {
            const full = {
              id: `${table}-${(db[table]?.length ?? 0) + idx + 1}`,
              created_at: '2026-12-08T17:00:00.000Z',
              ...row,
            };
            db[table]!.push(full);
            return full;
          });
          return {
            select: () => ({
              single: async () => ({ data: inserted[0] ?? null, error: null }),
            }),
            then: (
              resolve: (v: { data: unknown[]; error: null }) => unknown,
              reject?: (r: unknown) => unknown,
            ) => Promise.resolve({ data: inserted, error: null }).then(resolve, reject),
          };
        },
        update: (patch: MockTableRow) => ({
          eq: async (col: string, val: unknown) => {
            for (const row of db[table] ?? []) {
              if (row[col] === val) Object.assign(row, patch);
            }
            return { error: null };
          },
        }),
        delete: () => ({
          eq: async (col: string, val: unknown) => {
            db[table] = (db[table] ?? []).filter((r) => r[col] !== val);
            return { error: null };
          },
        }),
        upsert: (payload: MockTableRow | MockTableRow[]) => {
          const rows = Array.isArray(payload) ? payload : [payload];
          const out: MockTableRow[] = [];
          for (const row of rows) {
            let existing: MockTableRow | undefined;
            if (table === 'store_zones') {
              existing = db[table]!.find(
                (r) =>
                  r.supermarket_id === row.supermarket_id &&
                  r.postal_code === row.postal_code,
              );
            } else if (table === 'supermarket_products') {
              existing = db[table]!.find(
                (r) =>
                  r.supermarket_id === row.supermarket_id &&
                  r.external_sku === row.external_sku,
              );
            }
            if (existing) {
              Object.assign(existing, row);
              out.push(existing);
            } else {
              const created = {
                id: `${table}-${db[table]!.length + 1}`,
                canonical_product_id: null,
                ...row,
              };
              db[table]!.push(created);
              out.push(created);
            }
          }
          return {
            select: () => ({
              single: async () => ({ data: out[0] ?? null, error: null }),
              then: (
                resolve: (v: { data: unknown[]; error: null }) => unknown,
                reject?: (r: unknown) => unknown,
              ) => Promise.resolve({ data: out, error: null }).then(resolve, reject),
            }),
          };
        },
        then: (
          resolve: (v: { data: unknown[]; error: null }) => unknown,
          reject?: (r: unknown) => unknown,
        ) => execSelect().then(resolve, reject),
      };
      return builder;
    };

    return {
      from: (table: string) => makeBuilder(table),
      rpc: vi.fn(async (fn: string, args?: Record<string, unknown>) => {
        if (fn === 'bulk_assign_canonical_products') {
          const assignments = (args?.assignments ?? []) as Array<{
            product_id: string;
            canonical_product_id: string;
          }>;
          canonicalAssignments.push(...assignments);
          for (const a of assignments) {
            const p = db.supermarket_products!.find((x) => x.id === a.product_id);
            if (p) p.canonical_product_id = a.canonical_product_id;
          }
          return { data: assignments.length, error: null };
        }
        return { data: [], error: null };
      }),
    } as unknown as TypedSupabaseClient;
  };

  return { db, client: makeClient(), canonicalAssignments };
}

describe('computeMedian y evaluatePriceOutlier', () => {
  it('calcula medianas y detecta outliers < 0.2x y > 4x respetando precios válidos', () => {
    expect(computeMedian([1.0, 0.9, 1.1])).toBe(1.0);
    expect(computeMedian([0.9, 1.1])).toBe(1.0);

    const ok = evaluatePriceOutlier({
      price: 0.91,
      netQuantity: 1,
      unitType: 'l',
      benchmarkUnitPrices: [0.95, 0.99],
      benchmarkUnitType: 'l',
    });
    expect(ok.valid).toBe(true);
    expect(ok.isOutlier).toBe(false);

    const highOutlier = evaluatePriceOutlier({
      price: 91,
      netQuantity: 1,
      unitType: 'l',
      benchmarkUnitPrices: [0.95],
      benchmarkUnitType: 'l',
    });
    expect(highOutlier.isOutlier).toBe(true);
    expect(highOutlier.reason).toMatch(/mediana actual/i);

    const badClub = evaluatePriceOutlier({
      price: 1.0,
      loyaltyPrice: 1.2,
    });
    expect(badClub.valid).toBe(false);
    expect(badClub.hardError).toMatch(/inferior al PVP general/i);
  });

  it('genera clave canónica de marca blanca coherente con match-products', () => {
    expect(buildReceiptWhiteLabelKey('Leche entera Milbona 1 L', 'l')).toBe(
      'leche_entera_l',
    );
  });
});

describe('parseAndMatchReceipt (PDF, texto y Gemini Flash multimodal opcional)', () => {
  const NOW = new Date('2026-12-08T17:00:00.000Z');

  it('extrae líneas de un PDF digital, cruza con canonical_products y marca outliers automáticamente', async () => {
    const mock = createMockDb();
    const pdfBytes = buildMinimalPdf([
      'LIDL SUPERMERCADOS S.A.U.',
      '28010 MADRID',
      'Fecha: 08/12/2026',
      'LECHE ENT MILBONA 1L   0,91 B',
      'LECHE ENT MILBONA 1L   91,00 B',
      'TOTAL 91,91',
    ]);

    const parsed = await parseAndMatchReceipt(
      {
        fileBytes: pdfBytes,
        mimeType: 'application/pdf',
        fileName: 'lidl-plus.pdf',
      },
      { adminSupabase: mock.client, geminiApiKey: '', now: NOW },
    );

    expect(parsed.sourceType).toBe('digital_pdf');
    expect(parsed.extractionEngine).toBe('deterministic_pdf');
    expect(parsed.supermarketSlug).toBe('lidl');
    expect(parsed.itemsDetected).toBe(2);
    expect(parsed.outlierCount).toBe(1);

    expect(parsed.lines[0]).toMatchObject({
      expandedName: 'Leche entera Milbona 1 L',
      canonicalProductId: 'canon-leche',
      matchMethod: 'white_label_key',
      isOutlier: false,
      selectedByDefault: true,
    });
    expect(parsed.lines[1]).toMatchObject({
      price: 91,
      canonicalProductId: 'canon-leche',
      isOutlier: true,
      selectedByDefault: false,
    });
  });

  it('usa Gemini Flash con cabecera x-goog-api-key para fotos de ticket y exige clave si no está configurada', async () => {
    const mock = createMockDb();
    const fakeJpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

    // Sin GEMINI_API_KEY -> 422 GEMINI_KEY_REQUIRED
    await expect(
      parseAndMatchReceipt(
        { fileBytes: fakeJpeg, mimeType: 'image/jpeg', fileName: 'ticket.jpg' },
        { adminSupabase: mock.client, geminiApiKey: '', now: NOW },
      ),
    ).rejects.toMatchObject({
      statusCode: 422,
      code: 'GEMINI_KEY_REQUIRED',
    });

    // Con GEMINI_API_KEY -> llama a Gemini Flash enviando clave solo en cabecera
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      expect(url).not.toContain('test-gemini-secret');
      expect((init?.headers as Record<string, string>)['x-goog-api-key']).toBe(
        'test-gemini-secret',
      );
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      supermarket: 'carrefour',
                      postalCode: '28010',
                      purchaseDate: '2026-12-08',
                      items: [
                        {
                          rawLine: 'ACTIVIA 0% PINA P4',
                          quantity: 1,
                          unitPrice: 2.15,
                          lineTotal: 2.15,
                          loyaltyDiscount: 0.25,
                          ean: '8410500003654',
                        },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const parsed = await parseAndMatchReceipt(
      { fileBytes: fakeJpeg, mimeType: 'image/jpeg', fileName: 'ticket.jpg' },
      {
        adminSupabase: mock.client,
        geminiApiKey: 'test-gemini-secret',
        fetchFn: fetchMock,
        now: NOW,
      },
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(parsed.sourceType).toBe('photo_ocr');
    expect(parsed.extractionEngine).toBe('gemini_flash_ocr');
    expect(parsed.supermarketSlug).toBe('carrefour');
    expect(parsed.lines[0]).toMatchObject({
      canonicalProductId: 'canon-activia',
      matchMethod: 'ean',
      price: 2.15,
      loyaltyPrice: 1.9,
    });
  });
});

describe('confirmReceiptUpload y Route Handlers /api/receipts/*', () => {
  const NOW = new Date('2026-12-08T17:30:00.000Z');

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('persiste vía ingestProducts con data_origin=receipt_ocr, reutiliza SKU existente y audita en receipt_uploads', async () => {
    const mock = createMockDb();

    const result = await confirmReceiptUpload(
      {
        userId: USER_ID,
        supermarketSlug: 'lidl',
        postalCode: '28010',
        purchaseDate: '2026-12-08',
        sourceType: 'digital_pdf',
        itemsDetected: 2,
        lines: [
          {
            rawLine: 'LECHE ENT MILBONA 1L   0,91 B',
            expandedName: 'Leche entera Milbona 1 L',
            brand: 'Milbona',
            packSizeText: '1 L',
            price: '0,91',
            loyaltyPrice: '0,85',
            canonicalProductId: 'canon-leche',
          },
          {
            rawLine: 'AOVE BARESA 1L   6,45 B',
            expandedName: 'Aceite de oliva virgen extra Baresa 1 L',
            brand: 'Baresa',
            packSizeText: '1 L',
            price: '6,45',
          },
        ],
      },
      {
        userSupabase: mock.client,
        adminSupabase: mock.client,
        now: NOW,
      },
    );

    expect(result.ingest.status).toBe('ok');
    expect(result.ingest.productsUpserted).toBe(2);
    expect(result.ingest.pricesInserted).toBe(2);

    // Reutilizó el SKU existente de Lidl para leche entera (sin duplicar SKU)
    const lidlProducts = mock.db.supermarket_products!.filter(
      (p) => p.supermarket_id === 'sup-lidl',
    );
    expect(lidlProducts.some((p) => p.external_sku === 'lidl-existing-leche-1l')).toBe(
      true,
    );

    // Todos los precios insertados llevan data_origin = 'receipt_ocr'
    const receiptPrices = mock.db.price_records!.filter(
      (r) => r.data_origin === 'receipt_ocr',
    );
    expect(receiptPrices).toHaveLength(2);
    expect(receiptPrices[0]).toMatchObject({
      price: 0.91,
      loyalty_price: 0.85,
      data_origin: 'receipt_ocr',
    });

    // Registro privado creado en public.receipt_uploads
    expect(mock.db.receipt_uploads).toHaveLength(1);
    expect(mock.db.receipt_uploads![0]).toMatchObject({
      user_id: USER_ID,
      supermarket_id: 'sup-lidl',
      source_type: 'digital_pdf',
      items_detected: 2,
      items_ingested: 2,
    });
  });

  it('rechaza confirmación con outlier sin confirmOutlier=true (422 PRICE_OUTLIER)', async () => {
    const mock = createMockDb();

    await expect(
      confirmReceiptUpload(
        {
          userId: USER_ID,
          supermarketSlug: 'lidl',
          postalCode: '28010',
          lines: [
            {
              expandedName: 'Leche entera Milbona 1 L',
              price: 95,
              canonicalProductId: 'canon-leche',
            },
          ],
        },
        {
          userSupabase: mock.client,
          adminSupabase: mock.client,
          now: NOW,
        },
      ),
    ).rejects.toBeInstanceOf(ReceiptServiceError);
  });

  it('POST /api/receipts/parse, POST /api/receipts/confirm y DELETE exigen sesión (401 con no-store)', async () => {
    vi.mocked(getOptionalUser).mockResolvedValue(null);
    vi.mocked(createSupabaseServerClient).mockResolvedValue(
      createMockDb().client as never,
    );

    const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const prevAnon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const prevService = process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-test';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-test';

    try {
      const parseRes = await parsePost(
        new Request('http://localhost:3000/api/receipts/parse', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rawText: 'LECHE 1L 0,95' }),
        }),
      );
      expect(parseRes.status).toBe(401);
      expect(parseRes.headers.get('cache-control')).toBe('no-store');

      const confirmRes = await confirmPost(
        new Request('http://localhost:3000/api/receipts/confirm', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ supermarketSlug: 'lidl', lines: [] }),
        }),
      );
      expect(confirmRes.status).toBe(401);
      expect(confirmRes.headers.get('cache-control')).toBe('no-store');

      const deleteRes = await confirmDelete(
        new Request(
          'http://localhost:3000/api/receipts/confirm?id=11111111-1111-4111-8111-111111111111',
          { method: 'DELETE' },
        ),
      );
      expect(deleteRes.status).toBe(401);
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
