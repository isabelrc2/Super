import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  getSupabaseAdminClient,
  type PriceRecordInsert,
  type SupermarketProductInsert,
  type SupermarketSlug,
  type TypedSupabaseClient,
  type UnitType,
} from '../src/lib/supabase';
import {
  extractQuantityAndUnit,
  normalizeSearchText,
  normalizeUnitType,
  resolveUnitPrice,
} from './normalizer';

const DEFAULT_POSTAL_CODE = '28010';
const DEFAULT_MOCK_FILE = 'workers/mock-aggregator-sample.json';
const STALE_THRESHOLD_MS = 7 * 24 * 60 * 60 * 1000;
const RECENT_PRICE_WINDOW_MS = 15 * 60 * 1000;
const UPSERT_CHUNK_SIZE = 200;

export const SUPPORTED_AGGREGATOR_SLUGS = ['carrefour', 'dia'] as const;
export type AggregatorSupermarketSlug =
  (typeof SUPPORTED_AGGREGATOR_SLUGS)[number];

export type FetchLike = typeof fetch;

export interface ExternalProductPayload {
  external_sku: string;
  supermarket_slug: SupermarketSlug | string;
  ean?: string | null;
  raw_name: string;
  price: number | null;
  unit_price?: number | null;
  image_url?: string | null;
  url?: string | null;
  last_updated?: string | null;
  category_name?: string | null;
  unit_type?: string | null;
}

export type AggregatorCliOptions = {
  postalCode: string;
  mock: boolean;
  mockFile: string;
  dryRun: boolean;
  forcePrices: boolean;
  discardStale: boolean;
};

export type MappedAggregatorProduct = {
  supermarket_slug: AggregatorSupermarketSlug;
  external_sku: string;
  ean_barcode: string | null;
  raw_name: string;
  normalized_search_text: string;
  category_name: string | null;
  image_url: string | null;
  product_url: string | null;
  net_quantity: number | null;
  unit_type: UnitType | null;
  price: number;
  unit_price: number | null;
  source_updated_at: string | null;
  isStale: boolean;
};

export type AggregatorAuditResult = {
  totalReceived: number;
  discardedNullPrice: number;
  discardedInvalid: number;
  staleOver7Days: number;
  discardedStale: number;
  staleSkus: string[];
  mappedProducts: MappedAggregatorProduct[];
};

export type SupermarketPersistSummary = {
  supermarketSlug: AggregatorSupermarketSlug;
  storeZoneId: string;
  productsUpserted: number;
  priceRecordsInserted: number;
  priceRecordsSkippedRecent: number;
};

export type AggregatorSyncSummary = {
  source: 'mock' | 'api';
  postalCode: string;
  dryRun: boolean;
  audit: AggregatorAuditResult;
  persistence?: SupermarketPersistSummary[];
};

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function isSupportedSlug(value: string): value is AggregatorSupermarketSlug {
  return (SUPPORTED_AGGREGATOR_SLUGS as readonly string[]).includes(value);
}

function toPositiveFinite(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  return value;
}

function parseIsoTimestamp(raw: string | null | undefined): Date | null {
  if (!raw || !raw.trim()) {
    return null;
  }
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) {
    return null;
  }
  return new Date(ms);
}

function chunkArray<T>(items: T[], chunkSize: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

/**
 * Parsea los flags CLI de `workers/sync-aggregator.ts`.
 */
export function parseAggregatorCliArgs(argv: string[]): AggregatorCliOptions {
  let postalCode = DEFAULT_POSTAL_CODE;
  let mock = false;
  let mockFile = DEFAULT_MOCK_FILE;
  let dryRun = false;
  let forcePrices = false;
  let discardStale = false;

  for (const arg of argv) {
    if (arg === '--mock') {
      mock = true;
      continue;
    }

    if (arg.startsWith('--mock-file=')) {
      const value = arg.slice('--mock-file='.length).trim();
      if (!value) {
        throw new Error('Ruta vacía en --mock-file.');
      }
      mock = true;
      mockFile = value;
      continue;
    }

    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }

    if (arg === '--force-prices') {
      forcePrices = true;
      continue;
    }

    if (arg === '--discard-stale') {
      discardStale = true;
      continue;
    }

    if (arg.startsWith('--postal-code=')) {
      const value = arg.slice('--postal-code='.length).trim();
      if (!/^\d{5}$/.test(value)) {
        throw new Error(
          `Código postal inválido: "${value}". Debe tener exactamente 5 dígitos.`,
        );
      }
      postalCode = value;
      continue;
    }

    if (arg.startsWith('--')) {
      throw new Error(`Flag no reconocido: ${arg}`);
    }
  }

  return {
    postalCode,
    mock,
    mockFile,
    dryRun,
    forcePrices,
    discardStale,
  };
}

function extractPayloadArray(parsed: unknown): ExternalProductPayload[] {
  if (Array.isArray(parsed)) {
    return parsed as ExternalProductPayload[];
  }
  if (parsed && typeof parsed === 'object') {
    const obj = parsed as { products?: unknown; data?: unknown };
    if (Array.isArray(obj.products)) {
      return obj.products as ExternalProductPayload[];
    }
    if (Array.isArray(obj.data)) {
      return obj.data as ExternalProductPayload[];
    }
  }
  throw new Error(
    'El payload del agregador debe ser un array JSON o un objeto con clave "products"/"data".',
  );
}

/**
 * Obtiene los productos desde el archivo mock local (`--mock`) o desde la API del agregador.
 */
export async function fetchAggregatorPayloads(
  options: Pick<AggregatorCliOptions, 'postalCode' | 'mock' | 'mockFile'>,
  deps: {
    fetchFn?: FetchLike;
    env?: Record<string, string | undefined>;
    readFileFn?: (filePath: string) => Promise<string>;
  } = {},
): Promise<ExternalProductPayload[]> {
  if (options.mock) {
    const reader =
      deps.readFileFn ??
      ((filePath: string) => readFile(resolve(filePath), 'utf8'));
    const rawJson = await reader(options.mockFile);
    return extractPayloadArray(JSON.parse(rawJson));
  }

  const env = deps.env ?? process.env;
  const baseUrl = env.AGGREGATOR_API_BASE_URL?.trim();
  const apiKey = env.AGGREGATOR_API_KEY?.trim();

  if (!baseUrl || !apiKey) {
    throw new Error(
      'Faltan AGGREGATOR_API_BASE_URL o AGGREGATOR_API_KEY en .env.local. Configúralas para el modo API real o ejecuta con --mock.',
    );
  }

  const fetchFn = deps.fetchFn ?? fetch;
  const endpoint = `${baseUrl.replace(/\/+$/, '')}/products?postal_code=${encodeURIComponent(options.postalCode)}`;

  const response = await fetchFn(endpoint, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${apiKey}`,
      'X-API-Key': apiKey,
    },
  });

  if (!response.ok) {
    throw new Error(
      `La API del agregador respondió HTTP ${response.status} en ${endpoint}`,
    );
  }

  const parsed: unknown = await response.json();
  return extractPayloadArray(parsed);
}

/**
 * Audita y normaliza los productos del agregador (Carrefour y Dia).
 */
export function auditAndMapAggregatorProducts(
  payloads: ExternalProductPayload[],
  options: { now?: Date; discardStale?: boolean } = {},
): AggregatorAuditResult {
  const now = options.now ?? new Date();
  const discardStale = options.discardStale ?? false;

  let discardedNullPrice = 0;
  let discardedInvalid = 0;
  let staleOver7Days = 0;
  let discardedStale = 0;
  const staleSkus: string[] = [];
  const deduped = new Map<string, MappedAggregatorProduct>();

  for (const item of payloads) {
    const priceRaw = toPositiveFinite(item.price);
    if (priceRaw === null) {
      discardedNullPrice += 1;
      continue;
    }

    const slug = item.supermarket_slug?.trim().toLowerCase() ?? '';
    const externalSku = String(item.external_sku ?? '').trim();
    const rawName = item.raw_name?.trim() ?? '';

    if (!isSupportedSlug(slug) || !externalSku || !rawName) {
      discardedInvalid += 1;
      continue;
    }

    const parsedUpdated = parseIsoTimestamp(item.last_updated);
    const isStale =
      parsedUpdated !== null &&
      now.getTime() - parsedUpdated.getTime() > STALE_THRESHOLD_MS;

    if (isStale) {
      staleOver7Days += 1;
      staleSkus.push(`${slug}:${externalSku}`);
      if (discardStale) {
        discardedStale += 1;
        continue;
      }
    }

    const price = round2(priceRaw);
    const quantity = extractQuantityAndUnit(rawName);
    const explicitUnit = normalizeUnitType(item.unit_type);
    const officialUnitPrice = toPositiveFinite(item.unit_price);
    const unitPrice = resolveUnitPrice({
      price,
      officialUnitPrice,
      quantity,
    });
    const unitType = explicitUnit ?? quantity?.unit ?? null;

    const mapped: MappedAggregatorProduct = {
      supermarket_slug: slug,
      external_sku: externalSku,
      ean_barcode: item.ean?.trim() || null,
      raw_name: rawName,
      normalized_search_text: normalizeSearchText(rawName),
      category_name: item.category_name?.trim() || null,
      image_url: item.image_url?.trim() || null,
      product_url: item.url?.trim() || null,
      net_quantity: quantity?.quantity ?? null,
      unit_type: unitType,
      price,
      unit_price: unitPrice,
      source_updated_at: parsedUpdated ? parsedUpdated.toISOString() : null,
      isStale,
    };

    deduped.set(`${slug}:${externalSku}`, mapped);
  }

  return {
    totalReceived: payloads.length,
    discardedNullPrice,
    discardedInvalid,
    staleOver7Days,
    discardedStale,
    staleSkus,
    mappedProducts: Array.from(deduped.values()),
  };
}

/**
 * Persiste productos y precios del agregador en Supabase agrupados por supermercado (`carrefour`, `dia`).
 */
export async function persistAggregatorProducts(
  supabase: TypedSupabaseClient,
  params: {
    postalCode: string;
    products: MappedAggregatorProduct[];
    forcePrices?: boolean;
    now?: Date;
  },
): Promise<SupermarketPersistSummary[]> {
  const now = params.now ?? new Date();
  const nowIso = now.toISOString();

  if (params.products.length === 0) {
    return [];
  }

  const bySlug = new Map<
    AggregatorSupermarketSlug,
    MappedAggregatorProduct[]
  >();
  for (const product of params.products) {
    const list = bySlug.get(product.supermarket_slug) ?? [];
    list.push(product);
    bySlug.set(product.supermarket_slug, list);
  }

  const slugs = Array.from(bySlug.keys());
  const { data: supermarkets, error: superError } = await supabase
    .from('supermarkets')
    .select('id, slug')
    .in('slug', slugs);

  if (superError) {
    throw new Error(
      `Error consultando supermarkets (${slugs.join(', ')}): ${superError.message}`,
    );
  }

  const slugToSupermarketId = new Map<string, string>();
  for (const row of supermarkets ?? []) {
    slugToSupermarketId.set(row.slug, row.id);
  }

  const summaries: SupermarketPersistSummary[] = [];

  for (const [slug, slugProducts] of bySlug.entries()) {
    const supermarketId = slugToSupermarketId.get(slug);
    if (!supermarketId) {
      throw new Error(
        `No se encontró el supermercado "${slug}" en la tabla supermarkets.`,
      );
    }

    const { data: storeZone, error: zoneError } = await supabase
      .from('store_zones')
      .upsert(
        {
          supermarket_id: supermarketId,
          postal_code: params.postalCode,
          external_store_id: `aggregator-${slug}-${params.postalCode}`,
        },
        { onConflict: 'supermarket_id,postal_code' },
      )
      .select('id')
      .single();

    if (zoneError || !storeZone) {
      throw new Error(
        `Error guardando store_zone para ${slug} (CP ${params.postalCode}): ${
          zoneError?.message ?? 'sin id'
        }`,
      );
    }

    const skuToProductId = new Map<string, string>();
    const productRows: SupermarketProductInsert[] = slugProducts.map((p) => ({
      supermarket_id: supermarketId,
      external_sku: p.external_sku,
      ean_barcode: p.ean_barcode,
      raw_name: p.raw_name,
      normalized_search_text: p.normalized_search_text,
      category_name: p.category_name,
      image_url: p.image_url,
      product_url: p.product_url,
      net_quantity: p.net_quantity,
      unit_type: p.unit_type,
      last_seen_at: nowIso,
    }));

    for (const batch of chunkArray(productRows, UPSERT_CHUNK_SIZE)) {
      const { data: upserted, error: upsertError } = await supabase
        .from('supermarket_products')
        .upsert(batch, { onConflict: 'supermarket_id,external_sku' })
        .select('id, external_sku');

      if (upsertError) {
        throw new Error(
          `Error en upsert de supermarket_products (${slug}): ${upsertError.message}`,
        );
      }

      for (const row of upserted ?? []) {
        skuToProductId.set(row.external_sku, row.id);
      }
    }

    const productIds = Array.from(skuToProductId.values());
    const latestRecentByProductId = new Map<
      string,
      { price: number; unit_price: number | null }
    >();

    if (!params.forcePrices && productIds.length > 0) {
      const cutoffIso = new Date(
        now.getTime() - RECENT_PRICE_WINDOW_MS,
      ).toISOString();

      for (const idBatch of chunkArray(productIds, UPSERT_CHUNK_SIZE)) {
        const { data: recentRows, error: recentError } = await supabase
          .from('price_records')
          .select('supermarket_product_id, price, unit_price, recorded_at')
          .eq('store_zone_id', storeZone.id)
          .in('supermarket_product_id', idBatch)
          .gte('recorded_at', cutoffIso)
          .order('recorded_at', { ascending: false });

        if (recentError) {
          throw new Error(
            `Error consultando price_records recientes (${slug}): ${recentError.message}`,
          );
        }

        for (const row of recentRows ?? []) {
          if (
            row.supermarket_product_id &&
            !latestRecentByProductId.has(row.supermarket_product_id)
          ) {
            latestRecentByProductId.set(row.supermarket_product_id, {
              price: Number(row.price),
              unit_price:
                row.unit_price === null ? null : Number(row.unit_price),
            });
          }
        }
      }
    }

    const pricesToInsert: PriceRecordInsert[] = [];
    let priceRecordsSkippedRecent = 0;

    for (const product of slugProducts) {
      const productId = skuToProductId.get(product.external_sku);
      if (!productId) {
        continue;
      }

      const recent = latestRecentByProductId.get(productId);
      if (
        recent &&
        recent.price === product.price &&
        recent.unit_price === product.unit_price
      ) {
        priceRecordsSkippedRecent += 1;
        continue;
      }

      pricesToInsert.push({
        supermarket_product_id: productId,
        store_zone_id: storeZone.id,
        price: product.price,
        unit_price: product.unit_price,
        source_updated_at: product.source_updated_at ?? nowIso,
        recorded_at: nowIso,
      });
    }

    for (const batch of chunkArray(pricesToInsert, UPSERT_CHUNK_SIZE)) {
      const { error: priceError } = await supabase
        .from('price_records')
        .insert(batch);

      if (priceError) {
        throw new Error(
          `Error insertando price_records (${slug}): ${priceError.message}`,
        );
      }
    }

    summaries.push({
      supermarketSlug: slug,
      storeZoneId: storeZone.id,
      productsUpserted: skuToProductId.size,
      priceRecordsInserted: pricesToInsert.length,
      priceRecordsSkippedRecent,
    });
  }

  return summaries;
}

/**
 * Ejecuta el flujo completo de ingesta y auditoría del agregador (Carrefour y Dia).
 */
export async function runAggregatorSync(
  options: AggregatorCliOptions,
  deps: {
    fetchFn?: FetchLike;
    env?: Record<string, string | undefined>;
    readFileFn?: (filePath: string) => Promise<string>;
    supabase?: TypedSupabaseClient;
    logger?: Pick<Console, 'log' | 'warn'>;
    now?: Date;
  } = {},
): Promise<AggregatorSyncSummary> {
  const logger = deps.logger ?? console;
  const now = deps.now ?? new Date();

  const payloads = await fetchAggregatorPayloads(options, {
    fetchFn: deps.fetchFn,
    env: deps.env,
    readFileFn: deps.readFileFn,
  });

  const audit = auditAndMapAggregatorProducts(payloads, {
    now,
    discardStale: options.discardStale,
  });

  logger.log(
    `[Agregador] Origen=${options.mock ? `mock (${options.mockFile})` : 'api'} | CP=${options.postalCode}`,
  );
  logger.log(
    `[Agregador] Auditoría -> total_recibidos=${audit.totalReceived}, descartados_price_null=${audit.discardedNullPrice}, descartados_invalidos=${audit.discardedInvalid}, desactualizados_>7d=${audit.staleOver7Days}${
      options.discardStale ? ` (descartados=${audit.discardedStale})` : ''
    }, validos_mapeados=${audit.mappedProducts.length}`,
  );

  if (audit.staleSkus.length > 0) {
    logger.warn(
      `[Agregador] Productos desactualizados (> 7 días): ${audit.staleSkus.join(', ')}`,
    );
  }

  let persistence: SupermarketPersistSummary[] | undefined;

  if (!options.dryRun) {
    const supabase = deps.supabase ?? getSupabaseAdminClient();
    persistence = await persistAggregatorProducts(supabase, {
      postalCode: options.postalCode,
      products: audit.mappedProducts,
      forcePrices: options.forcePrices,
      now,
    });

    for (const item of persistence) {
      logger.log(
        `[Agregador] Persistencia ${item.supermarketSlug} OK -> store_zone=${item.storeZoneId}, productos=${item.productsUpserted}, precios_insertados=${item.priceRecordsInserted}, omitidos_recientes=${item.priceRecordsSkippedRecent}`,
      );
    }
  } else {
    logger.log(
      `[Agregador] Modo --dry-run activo: ${audit.mappedProducts.length} productos listos (sin escritura en Supabase).`,
    );
  }

  return {
    source: options.mock ? 'mock' : 'api',
    postalCode: options.postalCode,
    dryRun: options.dryRun,
    audit,
    persistence,
  };
}

function loadLocalEnv(): void {
  if (existsSync('.env.local')) {
    process.loadEnvFile?.('.env.local');
  }
}

async function main(): Promise<void> {
  loadLocalEnv();
  const options = parseAggregatorCliArgs(process.argv.slice(2));
  await runAggregatorSync(options);
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[Agregador] Error fatal: ${message}`);
    process.exitCode = 1;
  });
}
