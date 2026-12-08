import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  getSupabaseAdminClient,
  isSupabaseAdminConfigured,
  type DataOrigin,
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
const APIFY_API_BASE = 'https://api.apify.com/v2';
export const DEFAULT_APIFY_MAX_ITEMS = 400;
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
export type AggregatorProvider = 'generic' | 'apify';

export interface ApifySourceSpec {
  kind: 'dataset' | 'task';
  id: string;
}

const APIFY_SOURCE_ENV_KEYS: Record<AggregatorSupermarketSlug, string> = {
  carrefour: 'APIFY_CARREFOUR_SOURCE',
  eci: 'APIFY_ECI_SOURCE',
  alcampo: 'APIFY_ALCAMPO_SOURCE',
};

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
  provider: AggregatorProvider;
  maxItems?: number;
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
  let provider: AggregatorProvider = 'generic';
  let maxItems: number | undefined;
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

    if (arg.startsWith('--provider=')) {
      const rawValue = arg.slice('--provider='.length).trim().toLowerCase();
      if (rawValue !== 'generic' && rawValue !== 'apify') {
        throw new Error(
          `Proveedor no soportado en --provider: "${rawValue}". Permitidos: generic, apify.`,
        );
      }
      provider = rawValue;
      continue;
    }

    if (arg.startsWith('--max-items=')) {
      const rawValue = arg.slice('--max-items='.length).trim();
      const parsed = Number(rawValue);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 5000) {
        throw new Error(
          `--max-items inválido: "${rawValue}". Debe ser un entero entre 1 y 5000.`,
        );
      }
      maxItems = parsed;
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

  const effectiveMaxItems =
    maxItems ?? (provider === 'apify' ? DEFAULT_APIFY_MAX_ITEMS : undefined);

  return {
    postalCode,
    provider,
    ...(effectiveMaxItems !== undefined ? { maxItems: effectiveMaxItems } : {}),
    mock,
    mockFile,
    dryRun,
    forcePrices,
    discardStale,
    ...(supermarket ? { supermarket } : {}),
  };
}

/**
 * Parsea la especificación de fuente Apify (`dataset:<id>` o `task:<actorTaskId>`).
 */
export function parseApifySourceSpec(
  raw: string | null | undefined,
): ApifySourceSpec | null {
  const value = raw?.trim();
  if (!value) {
    return null;
  }
  if (value.startsWith('dataset:')) {
    const id = value.slice('dataset:'.length).trim();
    return id ? { kind: 'dataset', id } : null;
  }
  if (value.startsWith('task:')) {
    const id = value.slice('task:'.length).trim();
    return id ? { kind: 'task', id } : null;
  }
  if (value.includes('~') || value.includes('/')) {
    return { kind: 'task', id: value };
  }
  return { kind: 'dataset', id: value };
}

function parseFlexibleEuroNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  if (typeof value !== 'string') {
    return null;
  }
  const match = value.replace(/\s+/g, ' ').match(/(\d+(?:[.,]\d+)?)/);
  if (!match?.[1]) {
    return null;
  }
  const parsed = Number(match[1].replace(',', '.'));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function parseUnitPriceAndFormat(value: unknown): {
  unitPrice: number | null;
  referenceFormat: string | null;
} {
  if (typeof value === 'number') {
    return {
      unitPrice: Number.isFinite(value) && value > 0 ? value : null,
      referenceFormat: null,
    };
  }
  if (typeof value !== 'string') {
    return { unitPrice: null, referenceFormat: null };
  }
  const unitPrice = parseFlexibleEuroNumber(value);
  const formatMatch = value.match(/\/\s*([0-9]*\s*[a-zA-Z.]+)/);
  const referenceFormat = formatMatch?.[1]?.trim() || null;
  return { unitPrice, referenceFormat };
}

function inferWave3SlugFromUrl(
  url: string | null | undefined,
): AggregatorSupermarketSlug | null {
  if (!url) {
    return null;
  }
  const lower = url.toLowerCase();
  if (lower.includes('carrefour.es')) {
    return 'carrefour';
  }
  if (lower.includes('alcampo.es')) {
    return 'alcampo';
  }
  if (lower.includes('elcorteingles.es') || lower.includes('hipercor.es')) {
    return 'eci';
  }
  return null;
}

function readStringField(
  obj: Record<string, unknown>,
  keys: readonly string[],
): string | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
    if (typeof val === 'number' && Number.isFinite(val)) {
      return String(val);
    }
  }
  return null;
}

/**
 * Mapea un ítem JSON heterogéneo procedente de un Actor/Dataset de Apify
 * al contrato interno `ExternalProductPayload`.
 */
export function mapApifyItemToExternalPayload(
  raw: unknown,
  defaultSlug?: AggregatorSupermarketSlug,
): ExternalProductPayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const item = raw as Record<string, unknown>;

  const url = readStringField(item, ['url', 'productUrl', 'link']);
  const rawSlug = readStringField(item, [
    'supermarket_slug',
    'supermarket',
    'store',
    'retailer',
  ]);
  const slug =
    normalizeAggregatorSlug(rawSlug) ??
    inferWave3SlugFromUrl(url) ??
    defaultSlug ??
    null;
  if (!slug) {
    return null;
  }

  const rawName = readStringField(item, [
    'raw_name',
    'title',
    'name',
    'productName',
    'heading',
  ]);
  if (!rawName) {
    return null;
  }

  const rawEan = readStringField(item, [
    'ean',
    'gtin13',
    'gtin',
    'barcode',
    'ean13',
  ]);
  const cleanedEan = rawEan ? rawEan.replace(/[\s-]+/g, '') : null;

  let externalSku = readStringField(item, [
    'external_sku',
    'sku',
    'productId',
    'id',
    'code',
  ]);
  if (!externalSku && cleanedEan) {
    externalSku = cleanedEan;
  }
  if (!externalSku && url) {
    const pathPart = url.replace(/\/+$/, '').split('/').pop()?.trim();
    if (pathPart) {
      externalSku = pathPart.slice(0, 80);
    }
  }
  if (!externalSku) {
    return null;
  }

  const offersObj =
    item.offers && typeof item.offers === 'object'
      ? (item.offers as Record<string, unknown>)
      : null;
  const price =
    parseFlexibleEuroNumber(item.price) ??
    parseFlexibleEuroNumber(item.currentPrice) ??
    parseFlexibleEuroNumber(item.salesPrice) ??
    parseFlexibleEuroNumber(item.offerPrice) ??
    parseFlexibleEuroNumber(offersObj?.price);

  const unitInfo =
    parseUnitPriceAndFormat(item.unit_price) &&
    parseUnitPriceAndFormat(item.unit_price).unitPrice !== null
      ? parseUnitPriceAndFormat(item.unit_price)
      : parseUnitPriceAndFormat(
          item.unitPrice ?? item.pricePerUnit ?? item.referencePrice,
        );

  let brand: string | null = null;
  if (typeof item.brand === 'string' && item.brand.trim()) {
    brand = item.brand.trim();
  } else if (
    item.brand &&
    typeof item.brand === 'object' &&
    typeof (item.brand as { name?: unknown }).name === 'string'
  ) {
    brand = (item.brand as { name: string }).name.trim() || null;
  }

  let imageUrl = readStringField(item, ['image_url', 'imageUrl', 'image']);
  if (!imageUrl && Array.isArray(item.images)) {
    const firstImg = item.images.find(
      (img): img is string => typeof img === 'string' && img.trim().length > 0,
    );
    imageUrl = firstImg?.trim() ?? null;
  }

  let categoryName = readStringField(item, ['category_name', 'category']);
  if (!categoryName && Array.isArray(item.breadcrumbs)) {
    const parts = item.breadcrumbs
      .filter((b): b is string => typeof b === 'string' && b.trim().length > 0)
      .map((b) => b.trim());
    if (parts.length > 0) {
      categoryName = parts.join(' > ');
    }
  } else if (!categoryName && typeof item.breadcrumbs === 'string') {
    categoryName = item.breadcrumbs.trim() || null;
  }

  const packSizeText = readStringField(item, [
    'pack_size_text',
    'packSize',
    'format',
    'weight',
    'quantity',
  ]);
  const loyaltyPrice =
    parseFlexibleEuroNumber(item.loyalty_price) ??
    parseFlexibleEuroNumber(item.loyaltyPrice) ??
    parseFlexibleEuroNumber(item.clubPrice);
  const promoText = readStringField(item, [
    'promo_text',
    'promoText',
    'promotion',
    'badge',
  ]);
  const lastUpdated = readStringField(item, [
    'last_updated',
    'scrapedAt',
    'timestamp',
    'updatedAt',
  ]);

  return {
    external_sku: externalSku,
    supermarket_slug: slug,
    ean: cleanedEan,
    raw_name: rawName,
    brand,
    price,
    unit_price: unitInfo.unitPrice,
    reference_format:
      readStringField(item, ['reference_format', 'unit_type', 'unitType']) ??
      unitInfo.referenceFormat,
    pack_size_text: packSizeText,
    category_name: categoryName,
    image_url: imageUrl,
    url,
    loyalty_price: loyaltyPrice,
    promo_text: promoText,
    last_updated: lastUpdated,
  };
}

function extractUnknownArray(parsed: unknown): unknown[] {
  if (Array.isArray(parsed)) {
    return parsed;
  }
  if (parsed && typeof parsed === 'object') {
    const obj = parsed as { products?: unknown; data?: unknown; items?: unknown };
    if (Array.isArray(obj.products)) {
      return obj.products;
    }
    if (Array.isArray(obj.data)) {
      return obj.data;
    }
    if (Array.isArray(obj.items)) {
      return obj.items;
    }
  }
  throw new Error(
    'El payload del agregador debe ser un array JSON o un objeto con clave "products"/"data"/"items".',
  );
}

/**
 * Devuelve las cadenas Oleada 3 configuradas con fuente Apify en variables de entorno.
 */
export function resolveConfiguredApifySlugs(
  targetSlugs: readonly AggregatorSupermarketSlug[],
  env: Record<string, string | undefined> = process.env,
): Array<{ slug: AggregatorSupermarketSlug; spec: ApifySourceSpec }> {
  const configured: Array<{ slug: AggregatorSupermarketSlug; spec: ApifySourceSpec }> =
    [];
  for (const slug of targetSlugs) {
    const spec = parseApifySourceSpec(env[APIFY_SOURCE_ENV_KEYS[slug]]);
    if (spec) {
      configured.push({ slug, spec });
    }
  }
  return configured;
}

/**
 * Obtiene los productos desde el archivo mock local (`--mock`), desde Apify Free Tier (`--provider=apify`)
 * o desde la API genérica del agregador con reintentos exponenciales ante HTTP 429/5xx (`fetchWithRetry`).
 */
export async function fetchAggregatorPayloads(
  options: Pick<
    AggregatorCliOptions,
    'postalCode' | 'mock' | 'mockFile' | 'supermarket'
  > & {
    provider?: AggregatorProvider;
    maxItems?: number;
  },
  deps: {
    fetchFn?: FetchLike;
    sleepFn?: SleepLike;
    env?: Record<string, string | undefined>;
    readFileFn?: (filePath: string) => Promise<string>;
    logger?: Pick<Console, 'warn'>;
  } = {},
): Promise<ExternalProductPayload[]> {
  const provider = options.provider ?? 'generic';
  const maxItems =
    options.maxItems ??
    (provider === 'apify' ? DEFAULT_APIFY_MAX_ITEMS : undefined);

  if (options.mock) {
    const reader =
      deps.readFileFn ??
      ((filePath: string) => readFile(resolve(filePath), 'utf8'));
    const rawJson = await reader(options.mockFile);
    const items = extractUnknownArray(JSON.parse(rawJson));
    if (provider === 'apify') {
      const mapped = items
        .map((item) => mapApifyItemToExternalPayload(item, options.supermarket))
        .filter((item): item is ExternalProductPayload => item !== null);
      return maxItems !== undefined ? mapped.slice(0, maxItems) : mapped;
    }
    const payloads = items as ExternalProductPayload[];
    return maxItems !== undefined ? payloads.slice(0, maxItems) : payloads;
  }

  const env = deps.env ?? process.env;

  if (provider === 'apify') {
    const apifyToken = env.APIFY_API_TOKEN?.trim();
    if (!apifyToken) {
      throw new AggregatorConfigError(
        'Falta APIFY_API_TOKEN en .env.local o GitHub Secrets. Configura el plan gratuito de Apify (sin tarjeta, $5/mes gratis) según PLAN-FASE4.md o ejecuta con --mock-file=... --dry-run.',
      );
    }

    const requestedSlugs: AggregatorSupermarketSlug[] = options.supermarket
      ? [options.supermarket]
      : [...SUPPORTED_AGGREGATOR_SLUGS];
    const configuredSources = resolveConfiguredApifySlugs(requestedSlugs, env);

    if (configuredSources.length === 0) {
      throw new AggregatorConfigError(
        `No hay fuentes Apify configuradas (${requestedSlugs
          .map((s) => APIFY_SOURCE_ENV_KEYS[s])
          .join(', ')}). Define al menos una como dataset:<id> o task:<id>.`,
      );
    }

    const limit = maxItems ?? DEFAULT_APIFY_MAX_ITEMS;
    const allPayloads: ExternalProductPayload[] = [];

    for (const { slug, spec } of configuredSources) {
      const isTask = spec.kind === 'task';
      const endpoint = isTask
        ? `${APIFY_API_BASE}/actor-tasks/${encodeURIComponent(spec.id)}/run-sync-get-dataset-items?clean=true&format=json&limit=${limit}`
        : `${APIFY_API_BASE}/datasets/${encodeURIComponent(spec.id)}/items?clean=true&format=json&limit=${limit}`;

      const response = await fetchWithRetry(
        endpoint,
        {
          method: isTask ? 'POST' : 'GET',
          headers: {
            Accept: 'application/json',
            'User-Agent': USER_AGENT,
            Authorization: `Bearer ${apifyToken}`,
          },
        },
        {
          fetchFn: deps.fetchFn,
          sleepFn: deps.sleepFn,
          logger: deps.logger,
          label: `Apify (${slug}/${spec.kind})`,
        },
      );

      if (!response.ok) {
        throw new Error(
          `Apify respondió HTTP ${response.status} para ${slug} (${spec.kind}:${spec.id})`,
        );
      }

      const parsed: unknown = await response.json();
      const rawItems = extractUnknownArray(parsed).slice(0, limit);
      for (const rawItem of rawItems) {
        const mapped = mapApifyItemToExternalPayload(rawItem, slug);
        if (mapped) {
          allPayloads.push(mapped);
        }
      }
    }

    return allPayloads;
  }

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
  const payloads = extractUnknownArray(parsed) as ExternalProductPayload[];
  return maxItems !== undefined ? payloads.slice(0, maxItems) : payloads;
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
    dataOrigin?: DataOrigin;
  } = {},
): AggregatorAuditResult {
  const now = options.now ?? new Date();
  const discardStale = options.discardStale ?? false;
  const postalCode = options.postalCode ?? DEFAULT_POSTAL_CODE;
  const dataOrigin: DataOrigin = options.dataOrigin ?? 'ecommerce_api';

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
      dataOrigin,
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
    defaultDataOrigin?: DataOrigin;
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
      defaultDataOrigin: params.defaultDataOrigin,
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
  options: Omit<AggregatorCliOptions, 'provider'> & {
    provider?: AggregatorProvider;
  },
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
  const provider: AggregatorProvider = options.provider ?? 'generic';
  const dataOrigin: DataOrigin =
    provider === 'apify' ? 'aggregator_apify' : 'ecommerce_api';
  const requestedSupermarkets: AggregatorSupermarketSlug[] = options.supermarket
    ? [options.supermarket]
    : [...SUPPORTED_AGGREGATOR_SLUGS];
  const targetSupermarkets: AggregatorSupermarketSlug[] =
    provider === 'apify' && !options.mock
      ? resolveConfiguredApifySlugs(
          requestedSupermarkets,
          deps.env ?? process.env,
        ).map((s) => s.slug)
      : requestedSupermarkets;
  const effectiveTargets =
    targetSupermarkets.length > 0 ? targetSupermarkets : requestedSupermarkets;

  let payloads: ExternalProductPayload[];
  try {
    payloads = await fetchAggregatorPayloads(
      { ...options, provider },
      {
        fetchFn: deps.fetchFn,
        sleepFn: deps.sleepFn,
        env: deps.env,
        readFileFn: deps.readFileFn,
        logger,
      },
    );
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
          for (const slug of effectiveTargets) {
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
    dataOrigin,
  });

  logger.log(
    `[Agregador] Proveedor=${provider} | Origen=${options.mock ? `mock (${options.mockFile})` : 'api'} | CP=${options.postalCode} | Cadenas=${effectiveTargets.join(',')}${
      options.maxItems ? ` | Tope=${options.maxItems}` : ''
    }`,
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
      targetSupermarkets: effectiveTargets,
      receivedBySlug: audit.receivedBySlug,
      forcePrices: options.forcePrices,
      defaultDataOrigin: dataOrigin,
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
    targetSupermarkets: effectiveTargets,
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
