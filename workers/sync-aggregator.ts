import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  getSupabaseAdminClient,
  isSupabaseAdminConfigured,
  type PromoType,
  type SupermarketSlug,
  type TypedSupabaseClient,
  type UnitType,
} from '../src/lib/supabase';
import {
  fetchWithRetry,
  type FetchLike,
  type SleepLike,
} from './lib/http';
import { ingestProducts, recordFailedSyncRun } from './lib/ingest';
import { parsePromoText } from './lib/promo-parser';
import type { IngestResult, RawSupermarketProduct } from './lib/types';
import {
  extractQuantityAndUnit,
  normalizeSearchText,
  normalizeUnitType,
  resolveUnitPrice,
  stripAccents,
} from './normalizer';

const DEFAULT_POSTAL_CODE = '28010';
const DEFAULT_MOCK_FILE = 'workers/mock-aggregator-sample.json';
const STALE_THRESHOLD_MS = 7 * 24 * 60 * 60 * 1000;
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const SUPPORTED_AGGREGATOR_SLUGS = [
  'carrefour',
  'eci',
  'alcampo',
] as const;
export type AggregatorSupermarketSlug =
  (typeof SUPPORTED_AGGREGATOR_SLUGS)[number];

export type { FetchLike };

export class AggregatorConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AggregatorConfigError';
  }
}

export interface ExternalProductPayload {
  external_sku: string;
  supermarket_slug: SupermarketSlug | string;
  ean?: string | null;
  raw_name: string;
  brand?: string | null;
  price: number | null;
  unit_price?: number | null;
  image_url?: string | null;
  url?: string | null;
  last_updated?: string | null;
  category_name?: string | null;
  unit_type?: string | null;
  pack_size_text?: string | null;
  reference_format?: string | null;
  loyalty_price?: number | null;
  promo_type?: PromoType | null;
  promo_min_units?: number | null;
  promo_text?: string | null;
  valid_until?: string | null;
}

export type AggregatorCliOptions = {
  postalCode: string;
  mock: boolean;
  mockFile: string;
  dryRun: boolean;
  forcePrices: boolean;
  discardStale: boolean;
  supermarket?: AggregatorSupermarketSlug;
};

export type MappedAggregatorProduct = {
  supermarket_slug: AggregatorSupermarketSlug;
  external_sku: string;
  ean_barcode: string | null;
  brand: string | null;
  raw_name: string;
  normalized_search_text: string;
  category_name: string | null;
  image_url: string | null;
  product_url: string | null;
  net_quantity: number | null;
  unit_type: UnitType | null;
  price: number;
  unit_price: number | null;
  loyalty_price: number | null;
  promo_type: PromoType | null;
  promo_min_units: number | null;
  valid_until: string | null;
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
  receivedBySlug: Record<AggregatorSupermarketSlug, number>;
  mappedProducts: MappedAggregatorProduct[];
  rawProducts: RawSupermarketProduct[];
};

export type AggregatorSyncSummary = {
  source: 'mock' | 'api';
  postalCode: string;
  dryRun: boolean;
  targetSupermarkets: AggregatorSupermarketSlug[];
  audit: AggregatorAuditResult;
  persistence?: IngestResult[];
};

function round2(value: number): number {
  return Math.round(value * 100) / 100;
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

/**
 * Normaliza alias habituales de proveedores agregadores hacia los slugs
 * oficiales de Oleada 3 (`carrefour`, `eci`, `alcampo`).
 */
export function normalizeAggregatorSlug(
  raw: string | null | undefined,
): AggregatorSupermarketSlug | null {
  if (!raw || !raw.trim()) {
    return null;
  }
  const cleaned = stripAccents(raw).toLowerCase().trim().replace(/\s+/g, ' ');
  switch (cleaned) {
    case 'carrefour':
      return 'carrefour';
    case 'eci':
    case 'el-corte-ingles':
    case 'el_corte_ingles':
    case 'elcorteingles':
    case 'el corte ingles':
    case 'hipercor':
      return 'eci';
    case 'alcampo':
    case 'auchan':
      return 'alcampo';
    default:
      return null;
  }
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
  let supermarket: AggregatorSupermarketSlug | undefined;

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

    if (arg.startsWith('--cp=') || arg.startsWith('--postal-code=')) {
      const value = arg.slice(arg.indexOf('=') + 1).trim();
      if (!/^\d{5}$/.test(value)) {
        throw new Error(
          `Código postal inválido: "${value}". Debe tener exactamente 5 dígitos.`,
        );
      }
      postalCode = value;
      continue;
    }

    if (arg.startsWith('--supermarket=')) {
      const rawValue = arg.slice('--supermarket='.length).trim();
      const normalized = normalizeAggregatorSlug(rawValue);
      if (!normalized) {
        throw new Error(
          `Supermercado no soportado en agregador Oleada 3: "${rawValue}". Permitidos: ${SUPPORTED_AGGREGATOR_SLUGS.join(', ')}.`,
        );
      }
      supermarket = normalized;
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
    ...(supermarket ? { supermarket } : {}),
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
 * Obtiene los productos desde el archivo mock local (`--mock`) o desde la API del agregador
 * con reintentos exponenciales ante HTTP 429/5xx (`fetchWithRetry`).
 */
export async function fetchAggregatorPayloads(
  options: Pick<
    AggregatorCliOptions,
    'postalCode' | 'mock' | 'mockFile' | 'supermarket'
  >,
  deps: {
    fetchFn?: FetchLike;
    sleepFn?: SleepLike;
    env?: Record<string, string | undefined>;
    readFileFn?: (filePath: string) => Promise<string>;
    logger?: Pick<Console, 'warn'>;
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
    throw new AggregatorConfigError(
      'Faltan AGGREGATOR_API_BASE_URL o AGGREGATOR_API_KEY en .env.local. Configúralas para el modo API real o ejecuta con --mock --dry-run.',
    );
  }

  const queryParts = [`postal_code=${encodeURIComponent(options.postalCode)}`];
  if (options.supermarket) {
    queryParts.push(`supermarket=${encodeURIComponent(options.supermarket)}`);
  }
  const endpoint = `${baseUrl.replace(/\/+$/, '')}/products?${queryParts.join('&')}`;

  const response = await fetchWithRetry(
    endpoint,
    {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'Accept-Language': 'es-ES,es;q=0.9',
        'User-Agent': USER_AGENT,
        Authorization: `Bearer ${apiKey}`,
        'X-API-Key': apiKey,
      },
    },
    {
      fetchFn: deps.fetchFn,
      sleepFn: deps.sleepFn,
      logger: deps.logger,
      label: `Agregador (${options.supermarket ?? 'wave3'})`,
    },
  );

  if (!response.ok) {
    throw new Error(
      `La API del agregador respondió HTTP ${response.status} en ${endpoint}`,
    );
  }

  const parsed: unknown = await response.json();
  return extractPayloadArray(parsed);
}

function resolvePromoFields(item: ExternalProductPayload): {
  promoType: PromoType | null;
  promoMinUnits: number | null;
} {
  if (
    item.promo_type &&
    (
      ['none', '3x2', '2nd_50_pct', '2nd_70_pct', 'pack_discount'] as const
    ).includes(item.promo_type)
  ) {
    const minUnits =
      typeof item.promo_min_units === 'number' &&
      Number.isInteger(item.promo_min_units) &&
      item.promo_min_units >= 1
        ? item.promo_min_units
        : null;
    return {
      promoType: item.promo_type,
      promoMinUnits: minUnits,
    };
  }

  const parsedPromo = parsePromoText(item.promo_text);
  if (parsedPromo) {
    return {
      promoType: parsedPromo.promoType,
      promoMinUnits: parsedPromo.promoMinUnits,
    };
  }

  return { promoType: null, promoMinUnits: null };
}

/**
 * Audita, normaliza y convierte los productos del agregador de Oleada 3
 * (`carrefour`, `eci`, `alcampo`) al contrato común `RawSupermarketProduct[]`.
 */
export function auditAndMapAggregatorProducts(
  payloads: ExternalProductPayload[],
  options: {
    postalCode?: string;
    now?: Date;
    discardStale?: boolean;
    supermarket?: AggregatorSupermarketSlug;
  } = {},
): AggregatorAuditResult {
  const now = options.now ?? new Date();
  const discardStale = options.discardStale ?? false;
  const postalCode = options.postalCode ?? DEFAULT_POSTAL_CODE;

  let discardedNullPrice = 0;
  let discardedInvalid = 0;
  let staleOver7Days = 0;
  let discardedStale = 0;
  const staleSkus: string[] = [];
  const receivedBySlug: Record<AggregatorSupermarketSlug, number> = {
    carrefour: 0,
    eci: 0,
    alcampo: 0,
  };
  const dedupedMapped = new Map<string, MappedAggregatorProduct>();
  const dedupedRaw = new Map<string, RawSupermarketProduct>();

  for (const item of payloads) {
    const slug = normalizeAggregatorSlug(item.supermarket_slug);
    if (slug && options.supermarket && slug !== options.supermarket) {
      continue;
    }

    if (slug) {
      receivedBySlug[slug] += 1;
    }

    const priceRaw = toPositiveFinite(item.price);
    if (priceRaw === null) {
      discardedNullPrice += 1;
      continue;
    }

    const externalSku = String(item.external_sku ?? '').trim();
    const rawName = item.raw_name?.trim() ?? '';

    if (!slug || !externalSku || !rawName) {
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
    const packSizeText = item.pack_size_text?.trim() || null;
    const quantity =
      extractQuantityAndUnit(rawName) ??
      (packSizeText ? extractQuantityAndUnit(packSizeText) : null);
    const referenceFormat =
      item.reference_format?.trim() || item.unit_type?.trim() || null;
    const explicitUnit = normalizeUnitType(referenceFormat);
    const officialUnitPrice = toPositiveFinite(item.unit_price);
    const unitPrice = resolveUnitPrice({
      price,
      officialUnitPrice,
      quantity,
    });
    const unitType = explicitUnit ?? quantity?.unit ?? null;
    const loyaltyPriceRaw = toPositiveFinite(item.loyalty_price);
    const loyaltyPrice =
      loyaltyPriceRaw !== null ? round2(loyaltyPriceRaw) : null;
    const { promoType, promoMinUnits } = resolvePromoFields(item);
    const parsedValidUntil = parseIsoTimestamp(item.valid_until);
    const validUntil = parsedValidUntil ? parsedValidUntil.toISOString() : null;
    const sourceUpdatedAt = parsedUpdated ? parsedUpdated.toISOString() : null;
    const ean = item.ean?.trim() || null;
    const brand = item.brand?.trim() || null;
    const categoryName = item.category_name?.trim() || null;
    const imageUrl = item.image_url?.trim() || null;
    const productUrl = item.url?.trim() || null;

    const dedupeKey = `${slug}:${externalSku}`;

    dedupedMapped.set(dedupeKey, {
      supermarket_slug: slug,
      external_sku: externalSku,
      ean_barcode: ean,
      brand,
      raw_name: rawName,
      normalized_search_text: normalizeSearchText(rawName),
      category_name: categoryName,
      image_url: imageUrl,
      product_url: productUrl,
      net_quantity: quantity?.quantity ?? null,
      unit_type: unitType,
      price,
      unit_price: unitPrice,
      loyalty_price: loyaltyPrice,
      promo_type: promoType,
      promo_min_units: promoMinUnits,
      valid_until: validUntil,
      source_updated_at: sourceUpdatedAt,
      isStale,
    });

    dedupedRaw.set(dedupeKey, {
      supermarketSlug: slug,
      externalId: externalSku,
      ean,
      name: rawName,
      brand,
      price,
      referencePrice: officialUnitPrice,
      referenceFormat,
      packSizeText,
      categoryPath: categoryName,
      imageUrl,
      productUrl,
      postalCode,
      sourceUpdatedAt,
      ...(loyaltyPrice !== null ? { loyaltyPrice } : {}),
      ...(promoType !== null ? { promoType } : {}),
      ...(promoMinUnits !== null ? { promoMinUnits } : {}),
      ...(validUntil !== null ? { validUntil } : {}),
    });
  }

  return {
    totalReceived: payloads.length,
    discardedNullPrice,
    discardedInvalid,
    staleOver7Days,
    discardedStale,
    staleSkus,
    receivedBySlug,
    mappedProducts: Array.from(dedupedMapped.values()),
    rawProducts: Array.from(dedupedRaw.values()),
  };
}

/**
 * Persiste los productos del agregador exclusivamente a través del pipeline común
 * `workers/lib/ingest.ts` (`ingestProducts`), manteniendo ventana diferencial de 24 h,
 * circuit breaker ante 0 productos válidos y auditoría en `sync_runs`.
 */
export async function persistAggregatorProducts(
  supabase: TypedSupabaseClient,
  params: {
    postalCode: string;
    rawProducts: RawSupermarketProduct[];
    targetSupermarkets?: readonly AggregatorSupermarketSlug[];
    receivedBySlug?: Partial<Record<AggregatorSupermarketSlug, number>>;
    forcePrices?: boolean;
    now?: Date;
  },
): Promise<IngestResult[]> {
  const targetSlugs: AggregatorSupermarketSlug[] =
    params.targetSupermarkets && params.targetSupermarkets.length > 0
      ? [...params.targetSupermarkets]
      : [...SUPPORTED_AGGREGATOR_SLUGS];

  const bySlug = new Map<AggregatorSupermarketSlug, RawSupermarketProduct[]>();
  for (const slug of targetSlugs) {
    bySlug.set(slug, []);
  }

  for (const product of params.rawProducts) {
    const slug = normalizeAggregatorSlug(product.supermarketSlug);
    if (!slug || !bySlug.has(slug)) {
      continue;
    }
    bySlug.get(slug)?.push(product);
  }

  const results: IngestResult[] = [];

  for (const slug of targetSlugs) {
    const slugProducts = bySlug.get(slug) ?? [];
    const productsFetched =
      params.receivedBySlug?.[slug] ?? slugProducts.length;

    const result = await ingestProducts(supabase, slugProducts, {
      supermarketSlug: slug,
      postalCode: params.postalCode,
      externalStoreId: `aggregator:${slug}:${params.postalCode}`,
      productsFetched,
      forcePrices: params.forcePrices,
      now: params.now,
    });
    results.push(result);
  }

  return results;
}

/**
 * Ejecuta el flujo completo de ingesta y auditoría del agregador de Oleada 3
 * (`carrefour`, `eci`, `alcampo`) delegando la persistencia en `workers/lib/ingest.ts`.
 */
export async function runAggregatorSync(
  options: AggregatorCliOptions,
  deps: {
    fetchFn?: FetchLike;
    sleepFn?: SleepLike;
    env?: Record<string, string | undefined>;
    readFileFn?: (filePath: string) => Promise<string>;
    supabase?: TypedSupabaseClient;
    logger?: Pick<Console, 'log' | 'warn'>;
    now?: Date;
  } = {},
): Promise<AggregatorSyncSummary> {
  const logger = deps.logger ?? console;
  const now = deps.now ?? new Date();
  const targetSupermarkets: AggregatorSupermarketSlug[] = options.supermarket
    ? [options.supermarket]
    : [...SUPPORTED_AGGREGATOR_SLUGS];

  let payloads: ExternalProductPayload[];
  try {
    payloads = await fetchAggregatorPayloads(options, {
      fetchFn: deps.fetchFn,
      sleepFn: deps.sleepFn,
      env: deps.env,
      readFileFn: deps.readFileFn,
      logger,
    });
  } catch (error: unknown) {
    const isConfigError = error instanceof AggregatorConfigError;
    if (!options.dryRun && !options.mock && !isConfigError) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      try {
        const supabase =
          deps.supabase ??
          (isSupabaseAdminConfigured() ? getSupabaseAdminClient() : null);
        if (supabase) {
          for (const slug of targetSupermarkets) {
            await recordFailedSyncRun(supabase, {
              supermarketSlug: slug,
              postalCode: options.postalCode,
              errorMessage,
              productsFetched: 0,
              now,
            });
          }
        }
      } catch {
        // No enmascarar el error original si falla la escritura de auditoría.
      }
    }
    throw error;
  }

  const audit = auditAndMapAggregatorProducts(payloads, {
    postalCode: options.postalCode,
    now,
    discardStale: options.discardStale,
    supermarket: options.supermarket,
  });

  logger.log(
    `[Agregador] Origen=${options.mock ? `mock (${options.mockFile})` : 'api'} | CP=${options.postalCode} | Cadenas=${targetSupermarkets.join(',')}`,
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

  let persistence: IngestResult[] | undefined;

  if (!options.dryRun) {
    const supabase = deps.supabase ?? getSupabaseAdminClient();
    persistence = await persistAggregatorProducts(supabase, {
      postalCode: options.postalCode,
      rawProducts: audit.rawProducts,
      targetSupermarkets,
      receivedBySlug: audit.receivedBySlug,
      forcePrices: options.forcePrices,
      now,
    });

    for (const item of persistence) {
      logger.log(
        `[Agregador] Ingesta ${item.supermarketSlug} (${item.status}) -> sync_run=${item.syncRunId}, store_zone=${item.storeZoneId ?? 'null'}, productos=${item.productsUpserted}, precios_insertados=${item.pricesInserted}, omitidos_24h=${item.pricesSkippedUnchanged}${
          item.circuitBreakerTriggered ? ' [CIRCUIT BREAKER]' : ''
        }`,
      );
    }
  } else {
    logger.log(
      `[Agregador] Modo --dry-run activo: ${audit.rawProducts.length} productos listos (sin escritura en Supabase).`,
    );
  }

  return {
    source: options.mock ? 'mock' : 'api',
    postalCode: options.postalCode,
    dryRun: options.dryRun,
    targetSupermarkets,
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
  const summary = await runAggregatorSync(options);
  if (summary.persistence?.some((item) => item.status === 'error')) {
    process.exitCode = 1;
  }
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
