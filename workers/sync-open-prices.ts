import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  extractQuantityAndUnit,
  stripAccents,
} from '../src/lib/normalizer';
import {
  getSupabaseAdminClient,
  isSupabaseAdminConfigured,
  type TypedSupabaseClient,
  type UnitType,
} from '../src/lib/supabase';
import {
  fetchWithRetry,
  type FetchLike,
  type SleepLike,
} from './lib/http';
import { ingestProducts, recordFailedSyncRun } from './lib/ingest';
import type { IngestResult, RawSupermarketProduct } from './lib/types';
import { cleanValidEan } from './match-products';

export const OPEN_PRICES_API_BASE = 'https://prices.openfoodfacts.org/api/v1';
export const OPEN_PRICES_USER_AGENT =
  'SuperComparadorES/1.0 (https://github.com/isabelrc2/Super)';
export const DEFAULT_OPEN_PRICES_POSTAL_CODE = '28010';
export const DEFAULT_OPEN_PRICES_MAX_AGE_DAYS = 90;
export const DEFAULT_OPEN_PRICES_MAX_PAGES = 10;
const PAGE_SIZE = 100;
const CATALOG_PAGE_SIZE = 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const RECENT_TIER_MS = 30 * DAY_MS;
const FUTURE_TOLERANCE_MS = 2 * DAY_MS;

export const OPEN_PRICES_TARGET_SLUGS = [
  'carrefour',
  'alcampo',
  'eci',
  'lidl',
  'aldi',
] as const;

export type OpenPricesSupermarketSlug =
  (typeof OPEN_PRICES_TARGET_SLUGS)[number];

export interface OpenPricesLocation {
  id: number;
  type?: string | null;
  osm_name?: string | null;
  osm_brand?: string | null;
  osm_display_name?: string | null;
  osm_address_postcode?: string | null;
  osm_address_city?: string | null;
  osm_address_country_code?: string | null;
  website_url?: string | null;
  price_count?: number | null;
}

export interface OpenPricesProductMeta {
  code?: string | null;
  product_name?: string | null;
  brands?: string | null;
  quantity?: string | null;
  product_quantity?: number | string | null;
  product_quantity_unit?: string | null;
  image_url?: string | null;
  categories_tags?: string[] | null;
}

export interface OpenPricesRecord {
  id: number;
  product_code?: string | null;
  product_name?: string | null;
  price?: number | string | null;
  price_is_discounted?: boolean | null;
  price_without_discount?: number | string | null;
  discount_type?: string | null;
  currency?: string | null;
  date?: string | null;
  created?: string | null;
  location_id?: number | null;
  location?: OpenPricesLocation | null;
  product?: OpenPricesProductMeta | null;
}

interface OpenPricesPageResponse<T> {
  items?: T[];
  total?: number;
  page?: number;
  size?: number;
  pages?: number;
}

export interface CatalogEanEntry {
  name: string;
  brand: string | null;
  packSizeText: string | null;
  categoryName: string | null;
  imageUrl: string | null;
  fromSupermarketProduct: boolean;
}

export interface CatalogEanIndex {
  byEan: Map<string, CatalogEanEntry>;
  existingSkuBySlugAndEan: Map<string, string>;
}

export interface OpenPricesCliOptions {
  postalCode: string;
  maxAgeDays: number;
  maxPages: number;
  dryRun: boolean;
  forcePrices: boolean;
  supermarket?: OpenPricesSupermarketSlug;
  fixture?: string;
}

export interface OpenPricesMapResult {
  totalReceived: number;
  discardedNonTarget: number;
  discardedInvalid: number;
  discardedStale: number;
  matchedCatalogEanCount: number;
  receivedBySlug: Record<OpenPricesSupermarketSlug, number>;
  rawProductsBySlug: Record<OpenPricesSupermarketSlug, RawSupermarketProduct[]>;
}

export interface OpenPricesSyncSummary {
  source: 'fixture' | 'api';
  postalCode: string;
  maxAgeDays: number;
  dryRun: boolean;
  targetSupermarkets: OpenPricesSupermarketSlug[];
  mapped: OpenPricesMapResult;
  skippedEmptySlugs: OpenPricesSupermarketSlug[];
  persistence?: IngestResult[];
}

function toPositiveFinite(value: unknown): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const normalized =
    typeof value === 'string' ? value.trim().replace(',', '.') : value;
  const num = Number(normalized);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomJitterMs(minMs: number, maxMs: number): number {
  return Math.round(minMs + Math.random() * (maxMs - minMs));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function formatDateYyyyMmDd(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function parseObservationTimestamp(
  dateStr: string | null | undefined,
  createdStr: string | null | undefined,
): { iso: string; ms: number } | null {
  const rawDate = dateStr?.trim();
  if (rawDate) {
    const isoCandidate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
      ? `${rawDate}T12:00:00.000Z`
      : rawDate;
    const ms = Date.parse(isoCandidate);
    if (Number.isFinite(ms)) {
      return { iso: new Date(ms).toISOString(), ms };
    }
  }
  const rawCreated = createdStr?.trim();
  if (rawCreated) {
    const ms = Date.parse(rawCreated);
    if (Number.isFinite(ms)) {
      return { iso: new Date(ms).toISOString(), ms };
    }
  }
  return null;
}

function buildEanLookupKeys(ean: string): string[] {
  const keys = [ean];
  if (ean.length === 12) {
    keys.push(`0${ean}`);
  } else if (ean.length === 13 && ean.startsWith('0')) {
    keys.push(ean.slice(1));
  }
  return keys;
}

function buildPackSizeText(
  netQuantity: number | null | undefined,
  unitType: UnitType | string | null | undefined,
): string | null {
  if (
    netQuantity === null ||
    netQuantity === undefined ||
    !Number.isFinite(Number(netQuantity)) ||
    Number(netQuantity) <= 0 ||
    !unitType
  ) {
    return null;
  }
  const qty = Number(netQuantity);
  const unit = String(unitType).toLowerCase();
  if (unit === 'kg') {
    return qty < 1 ? `${Math.round(qty * 1000 * 10) / 10} g` : `${qty} kg`;
  }
  if (unit === 'l') {
    return qty < 1 ? `${Math.round(qty * 1000)} ml` : `${qty} L`;
  }
  if (unit === 'ud') {
    return `${Math.round(qty)} ud`;
  }
  return `${qty} ${unit}`;
}

/**
 * Normaliza alias CLI para cadenas soportadas en Open Prices.
 */
export function normalizeOpenPricesTargetSlug(
  raw: string | null | undefined,
): OpenPricesSupermarketSlug | null {
  if (!raw || !raw.trim()) {
    return null;
  }
  const cleaned = stripAccents(raw).toLowerCase().trim().replace(/\s+/g, ' ');
  switch (cleaned) {
    case 'carrefour':
      return 'carrefour';
    case 'alcampo':
    case 'auchan':
      return 'alcampo';
    case 'eci':
    case 'el-corte-ingles':
    case 'el_corte_ingles':
    case 'elcorteingles':
    case 'el corte ingles':
    case 'hipercor':
    case 'supercor':
      return 'eci';
    case 'lidl':
      return 'lidl';
    case 'aldi':
      return 'aldi';
    default:
      return null;
  }
}

/**
 * Parsea argumentos CLI para `workers/sync-open-prices.ts`.
 */
export function parseOpenPricesCliArgs(argv: string[]): OpenPricesCliOptions {
  let postalCode = DEFAULT_OPEN_PRICES_POSTAL_CODE;
  let maxAgeDays = DEFAULT_OPEN_PRICES_MAX_AGE_DAYS;
  let maxPages = DEFAULT_OPEN_PRICES_MAX_PAGES;
  let dryRun = false;
  let forcePrices = false;
  let supermarket: OpenPricesSupermarketSlug | undefined;
  let fixture: string | undefined;

  for (const arg of argv) {
    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }
    if (arg === '--force-prices') {
      forcePrices = true;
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
    if (arg.startsWith('--max-age-days=')) {
      const rawValue = arg.slice('--max-age-days='.length).trim();
      const parsed = Number(rawValue);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 365) {
        throw new Error(
          `--max-age-days inválido: "${rawValue}". Debe ser un entero entre 1 y 365.`,
        );
      }
      maxAgeDays = parsed;
      continue;
    }
    if (arg.startsWith('--max-pages=')) {
      const rawValue = arg.slice('--max-pages='.length).trim();
      const parsed = Number(rawValue);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 50) {
        throw new Error(
          `--max-pages inválido: "${rawValue}". Debe ser un entero entre 1 y 50.`,
        );
      }
      maxPages = parsed;
      continue;
    }
    if (arg.startsWith('--supermarket=')) {
      const rawValue = arg.slice('--supermarket='.length).trim();
      const normalized = normalizeOpenPricesTargetSlug(rawValue);
      if (!normalized) {
        throw new Error(
          `Supermercado no soportado en Open Prices: "${rawValue}". Permitidos: ${OPEN_PRICES_TARGET_SLUGS.join(', ')}.`,
        );
      }
      supermarket = normalized;
      continue;
    }
    if (arg.startsWith('--fixture=')) {
      const value = arg.slice('--fixture='.length).trim();
      if (!value) {
        throw new Error('Ruta vacía en --fixture.');
      }
      fixture = value;
      continue;
    }
    if (arg.startsWith('--')) {
      throw new Error(`Flag no reconocido: ${arg}`);
    }
  }

  return {
    postalCode,
    maxAgeDays,
    maxPages,
    dryRun,
    forcePrices,
    ...(supermarket ? { supermarket } : {}),
    ...(fixture ? { fixture } : {}),
  };
}

/**
 * Resuelve si una ubicación de Open Prices (OSM en España o tienda ONLINE `.es`)
 * corresponde a una de las 5 cadenas objetivo (`carrefour`, `alcampo`, `eci`, `lidl`, `aldi`).
 */
export function resolveOpenPricesSupermarketSlug(
  location: OpenPricesLocation | null | undefined,
): OpenPricesSupermarketSlug | null {
  if (!location) {
    return null;
  }

  if (location.type?.toUpperCase() === 'ONLINE') {
    const url = location.website_url?.trim().toLowerCase() ?? '';
    if (!url) {
      return null;
    }
    if (/\bcarrefour\.es\b/.test(url)) {
      return 'carrefour';
    }
    if (/\balcampo\.es\b/.test(url)) {
      return 'alcampo';
    }
    if (/\b(?:elcorteingles|hipercor|supercor)\.es\b/.test(url)) {
      return 'eci';
    }
    if (/\blidl\.es\b/.test(url)) {
      return 'lidl';
    }
    if (/\baldi\.es\b/.test(url)) {
      return 'aldi';
    }
    return null;
  }

  const countryCode = location.osm_address_country_code?.trim().toUpperCase();
  if (countryCode && countryCode !== 'ES') {
    return null;
  }

  const label = stripAccents(
    `${location.osm_name ?? ''} ${location.osm_brand ?? ''}`,
  )
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

  if (!label) {
    return null;
  }

  if (/\bcarrefour\b/.test(label)) {
    return 'carrefour';
  }
  if (/\b(?:alcampo|auchan)\b/.test(label)) {
    return 'alcampo';
  }
  if (/\b(?:corte ingles|hipercor|supercor)\b/.test(label)) {
    return 'eci';
  }
  if (/\blidl\b/.test(label)) {
    return 'lidl';
  }
  if (/\baldi\b/.test(label)) {
    return 'aldi';
  }

  return null;
}

/**
 * Puntúa la cercanía geográfica de una ubicación española de Open Prices
 * respecto al código postal objetivo (`3` = mismo CP, `2` = misma provincia / Madrid, `1` = resto de España).
 */
export function scoreOpenPricesLocationRelevance(
  location: OpenPricesLocation | null | undefined,
  targetPostalCode: string,
): number {
  if (!location) {
    return 1;
  }
  const cleanCp = location.osm_address_postcode?.trim() ?? '';
  if (cleanCp && cleanCp === targetPostalCode) {
    return 3;
  }
  if (cleanCp.length >= 2 && cleanCp.slice(0, 2) === targetPostalCode.slice(0, 2)) {
    return 2;
  }
  if (targetPostalCode.startsWith('28')) {
    const regionText = stripAccents(
      `${location.osm_display_name ?? ''} ${location.osm_address_city ?? ''}`,
    ).toLowerCase();
    if (regionText.includes('madrid')) {
      return 2;
    }
  }
  return 1;
}

/**
 * Carga en memoria el índice de EANs existentes en `canonical_products` y `supermarket_products`
 * para enriquecer nombres/formatos/imágenes y reutilizar `external_sku` ya existentes por cadena.
 */
export async function loadCatalogEanIndex(
  supabase: TypedSupabaseClient,
): Promise<CatalogEanIndex> {
  const byEan = new Map<string, CatalogEanEntry>();
  const existingSkuBySlugAndEan = new Map<string, string>();

  const { data: supermarkets, error: superError } = await supabase
    .from('supermarkets')
    .select('id, slug');
  if (superError) {
    throw new Error(`Error cargando supermarkets: ${superError.message}`);
  }
  const slugBySupermarketId = new Map(
    (supermarkets ?? []).map((s) => [s.id, s.slug]),
  );

  // 1. Paginar canonical_products con EAN
  for (let offset = 0; ; offset += CATALOG_PAGE_SIZE) {
    const { data, error } = await supabase
      .from('canonical_products')
      .select('ean, canonical_name, brand, category, base_unit')
      .not('ean', 'is', null)
      .order('id', { ascending: true })
      .range(offset, offset + CATALOG_PAGE_SIZE - 1);

    if (error) {
      throw new Error(
        `Error paginando canonical_products (offset=${offset}): ${error.message}`,
      );
    }

    const rows = data ?? [];
    for (const row of rows) {
      const ean = cleanValidEan(row.ean);
      if (!ean) {
        continue;
      }
      const entry: CatalogEanEntry = {
        name: row.canonical_name,
        brand: row.brand,
        packSizeText: null,
        categoryName: row.category,
        imageUrl: null,
        fromSupermarketProduct: false,
      };
      for (const key of buildEanLookupKeys(ean)) {
        if (!byEan.has(key)) {
          byEan.set(key, entry);
        }
      }
    }

    if (rows.length < CATALOG_PAGE_SIZE) {
      break;
    }
  }

  // 2. Paginar supermarket_products con EAN (prioriza raw_name, net_quantity/unit_type, image_url y external_sku por cadena)
  for (let offset = 0; ; offset += CATALOG_PAGE_SIZE) {
    const { data, error } = await supabase
      .from('supermarket_products')
      .select(
        'supermarket_id, external_sku, ean_barcode, raw_name, brand, category_name, image_url, net_quantity, unit_type',
      )
      .not('ean_barcode', 'is', null)
      .order('id', { ascending: true })
      .range(offset, offset + CATALOG_PAGE_SIZE - 1);

    if (error) {
      throw new Error(
        `Error paginando supermarket_products (offset=${offset}): ${error.message}`,
      );
    }

    const rows = data ?? [];
    for (const row of rows) {
      const ean = cleanValidEan(row.ean_barcode);
      if (!ean) {
        continue;
      }

      const marketSlug = row.supermarket_id
        ? slugBySupermarketId.get(row.supermarket_id)
        : undefined;
      if (marketSlug && row.external_sku) {
        for (const key of buildEanLookupKeys(ean)) {
          const composite = `${marketSlug}:${key}`;
          if (!existingSkuBySlugAndEan.has(composite)) {
            existingSkuBySlugAndEan.set(composite, row.external_sku);
          }
        }
      }

      const packSizeText = buildPackSizeText(row.net_quantity, row.unit_type);
      const existing = byEan.get(ean);
      if (
        !existing ||
        !existing.fromSupermarketProduct ||
        (!existing.packSizeText && packSizeText) ||
        (!existing.imageUrl && row.image_url)
      ) {
        const entry: CatalogEanEntry = {
          name: row.raw_name,
          brand: row.brand ?? existing?.brand ?? null,
          packSizeText: packSizeText ?? existing?.packSizeText ?? null,
          categoryName: row.category_name ?? existing?.categoryName ?? null,
          imageUrl: row.image_url ?? existing?.imageUrl ?? null,
          fromSupermarketProduct: true,
        };
        for (const key of buildEanLookupKeys(ean)) {
          byEan.set(key, entry);
        }
      }
    }

    if (rows.length < CATALOG_PAGE_SIZE) {
      break;
    }
  }

  return { byEan, existingSkuBySlugAndEan };
}

/**
 * Descarga precios recientes de España (OSM `ES` + tiendas `ONLINE` `.es`)
 * desde `https://prices.openfoodfacts.org/api/v1` con *rate limiting* respetuoso.
 */
export async function fetchOpenPricesRecords(
  options: Pick<OpenPricesCliOptions, 'maxAgeDays' | 'maxPages' | 'fixture'>,
  deps: {
    fetchFn?: FetchLike;
    sleepFn?: SleepLike;
    readFileFn?: (filePath: string) => Promise<string>;
    logger?: Pick<Console, 'warn'>;
    now?: Date;
  } = {},
): Promise<OpenPricesRecord[]> {
  if (options.fixture) {
    const reader =
      deps.readFileFn ??
      ((filePath: string) => readFile(resolve(filePath), 'utf8'));
    const rawJson = await reader(options.fixture);
    const parsed: unknown = JSON.parse(rawJson);
    if (Array.isArray(parsed)) {
      return parsed as OpenPricesRecord[];
    }
    if (
      parsed &&
      typeof parsed === 'object' &&
      Array.isArray((parsed as { items?: unknown }).items)
    ) {
      return (parsed as { items: OpenPricesRecord[] }).items;
    }
    throw new Error(
      'El fixture de Open Prices debe ser un array JSON o un objeto con clave "items".',
    );
  }

  const now = deps.now ?? new Date();
  const sleepFn = deps.sleepFn ?? defaultSleep;
  const cutoffDate = formatDateYyyyMmDd(
    new Date(now.getTime() - options.maxAgeDays * DAY_MS),
  );
  const headers = {
    Accept: 'application/json',
    'User-Agent': OPEN_PRICES_USER_AGENT,
  };

  const allRecords: OpenPricesRecord[] = [];
  const seenIds = new Set<number>();

  // 1. Precios en tiendas físicas OSM en España
  for (let page = 1; page <= options.maxPages; page += 1) {
    if (page > 1) {
      await sleepFn(randomJitterMs(1000, 1500));
    }

    const url =
      `${OPEN_PRICES_API_BASE}/prices?` +
      `location__osm_address_country_code=ES` +
      `&currency=EUR` +
      `&product_code__isnull=false` +
      `&duplicate_of__isnull=true` +
      `&date__gte=${encodeURIComponent(cutoffDate)}` +
      `&order_by=-date,-created` +
      `&size=${PAGE_SIZE}` +
      `&page=${page}`;

    const response = await fetchWithRetry(
      url,
      { method: 'GET', headers },
      {
        fetchFn: deps.fetchFn,
        sleepFn,
        logger: deps.logger,
        label: `OpenPrices ES p${page}`,
      },
    );

    if (!response.ok) {
      throw new Error(
        `Open Prices API respondió HTTP ${response.status} en página ${page}`,
      );
    }

    const payload = (await response.json()) as OpenPricesPageResponse<OpenPricesRecord>;
    const items = payload.items ?? [];
    for (const item of items) {
      if (typeof item.id === 'number' && !seenIds.has(item.id)) {
        seenIds.add(item.id);
        allRecords.push(item);
      }
    }

    const totalPages = payload.pages ?? page;
    if (page >= totalPages || items.length < PAGE_SIZE) {
      break;
    }
  }

  // 2. Ubicaciones ONLINE `.es` objetivo (ej. elcorteingles.es)
  const onlineTargetIds: number[] = [];
  for (let locPage = 1; locPage <= 5; locPage += 1) {
    await sleepFn(randomJitterMs(1000, 1500));
    const locUrl = `${OPEN_PRICES_API_BASE}/locations?type=ONLINE&size=${PAGE_SIZE}&page=${locPage}`;
    const locRes = await fetchWithRetry(
      locUrl,
      { method: 'GET', headers },
      {
        fetchFn: deps.fetchFn,
        sleepFn,
        logger: deps.logger,
        label: `OpenPrices ONLINE locations p${locPage}`,
      },
    );

    if (!locRes.ok) {
      break;
    }

    const locPayload =
      (await locRes.json()) as OpenPricesPageResponse<OpenPricesLocation>;
    const locations = locPayload.items ?? [];
    for (const loc of locations) {
      if (
        (loc.price_count ?? 0) > 0 &&
        resolveOpenPricesSupermarketSlug(loc) !== null
      ) {
        onlineTargetIds.push(loc.id);
      }
    }

    const totalLocPages = locPayload.pages ?? locPage;
    if (locPage >= totalLocPages || locations.length < PAGE_SIZE) {
      break;
    }
  }

  if (onlineTargetIds.length > 0) {
    await sleepFn(randomJitterMs(1000, 1500));
    const onlinePricesUrl =
      `${OPEN_PRICES_API_BASE}/prices?` +
      `location_id__in=${encodeURIComponent(onlineTargetIds.join(','))}` +
      `&currency=EUR` +
      `&product_code__isnull=false` +
      `&duplicate_of__isnull=true` +
      `&date__gte=${encodeURIComponent(cutoffDate)}` +
      `&order_by=-date,-created` +
      `&size=${PAGE_SIZE}` +
      `&page=1`;

    const onlineRes = await fetchWithRetry(
      onlinePricesUrl,
      { method: 'GET', headers },
      {
        fetchFn: deps.fetchFn,
        sleepFn,
        logger: deps.logger,
        label: 'OpenPrices ONLINE .es',
      },
    );

    if (onlineRes.ok) {
      const onlinePayload =
        (await onlineRes.json()) as OpenPricesPageResponse<OpenPricesRecord>;
      for (const item of onlinePayload.items ?? []) {
        if (typeof item.id === 'number' && !seenIds.has(item.id)) {
          seenIds.add(item.id);
          allRecords.push(item);
        }
      }
    }
  }

  return allRecords;
}

function buildOffQuantityText(product: OpenPricesProductMeta | null | undefined): string | null {
  if (!product) {
    return null;
  }
  const explicit = product.quantity?.trim();
  if (explicit && extractQuantityAndUnit(explicit)) {
    return explicit;
  }
  const qtyNum = toPositiveFinite(product.product_quantity);
  const unitStr = product.product_quantity_unit?.trim();
  if (qtyNum !== null && unitStr) {
    const combined = `${qtyNum} ${unitStr}`;
    if (extractQuantityAndUnit(combined)) {
      return combined;
    }
  }
  return explicit || null;
}

/**
 * Filtra, prioriza geográficamente, enriquece con el catálogo local por EAN
 * y transforma registros de Open Prices en `RawSupermarketProduct[]` por cadena.
 */
export function mapOpenPricesRecords(
  records: OpenPricesRecord[],
  options: {
    postalCode: string;
    maxAgeDays: number;
    supermarket?: OpenPricesSupermarketSlug;
    catalogIndex?: CatalogEanIndex;
    now?: Date;
  },
): OpenPricesMapResult {
  const now = options.now ?? new Date();
  const maxAgeMs = options.maxAgeDays * DAY_MS;
  const catalogIndex = options.catalogIndex ?? {
    byEan: new Map<string, CatalogEanEntry>(),
    existingSkuBySlugAndEan: new Map<string, string>(),
  };

  let discardedNonTarget = 0;
  let discardedInvalid = 0;
  let discardedStale = 0;

  const receivedBySlug: Record<OpenPricesSupermarketSlug, number> = {
    carrefour: 0,
    alcampo: 0,
    eci: 0,
    lidl: 0,
    aldi: 0,
  };

  type RankedCandidate = {
    slug: OpenPricesSupermarketSlug;
    ean: string;
    id: number;
    withinRecentTier: number;
    locationScore: number;
    observedMs: number;
    matchedCatalog: boolean;
    rawProduct: RawSupermarketProduct;
  };

  const bestBySlugAndEan = new Map<string, RankedCandidate>();

  for (const item of records) {
    const slug = resolveOpenPricesSupermarketSlug(item.location);
    if (!slug || (options.supermarket && slug !== options.supermarket)) {
      discardedNonTarget += 1;
      continue;
    }

    receivedBySlug[slug] += 1;

    if ((item.currency?.trim().toUpperCase() ?? '') !== 'EUR') {
      discardedInvalid += 1;
      continue;
    }

    const ean = cleanValidEan(item.product_code ?? item.product?.code);
    const observedPrice = toPositiveFinite(item.price);
    if (!ean || observedPrice === null) {
      discardedInvalid += 1;
      continue;
    }

    const observedTs = parseObservationTimestamp(item.date, item.created);
    if (!observedTs) {
      discardedStale += 1;
      continue;
    }

    const ageMs = now.getTime() - observedTs.ms;
    if (ageMs > maxAgeMs || ageMs < -FUTURE_TOLERANCE_MS) {
      discardedStale += 1;
      continue;
    }

    let catalogEntry: CatalogEanEntry | undefined;
    let existingSku: string | undefined;
    for (const key of buildEanLookupKeys(ean)) {
      if (!catalogEntry) {
        catalogEntry = catalogIndex.byEan.get(key);
      }
      if (!existingSku) {
        existingSku = catalogIndex.existingSkuBySlugAndEan.get(`${slug}:${key}`);
      }
    }

    const offQuantityText = buildOffQuantityText(item.product);
    const offName = item.product?.product_name?.trim() || null;
    const receiptName = item.product_name?.trim() || null;

    let resolvedName: string | null = null;
    if (catalogEntry?.fromSupermarketProduct && catalogEntry.name.trim()) {
      resolvedName = catalogEntry.name.trim();
    } else if (offName) {
      resolvedName =
        offQuantityText && !extractQuantityAndUnit(offName)
          ? `${offName} ${offQuantityText}`
          : offName;
    } else if (receiptName) {
      resolvedName = receiptName;
    } else if (catalogEntry?.name.trim()) {
      resolvedName = catalogEntry.name.trim();
    }

    if (!resolvedName) {
      discardedInvalid += 1;
      continue;
    }

    const packSizeText = offQuantityText ?? catalogEntry?.packSizeText ?? null;
    const offBrand =
      item.product?.brands
        ?.split(',')
        .map((b) => b.trim())
        .find(Boolean) ?? null;
    const brand = catalogEntry?.brand ?? offBrand;
    const imageUrl =
      catalogEntry?.imageUrl ?? item.product?.image_url?.trim() ?? null;
    const categoryPath = catalogEntry?.categoryName ?? null;

    // Gestión de descuentos y fidelidad (LOYALTY_PROGRAM -> loyaltyPrice sin falsear PVP general)
    const regularBeforeDiscount = toPositiveFinite(item.price_without_discount);
    let finalPrice = round2(observedPrice);
    let loyaltyPrice: number | undefined;
    let promoType: RawSupermarketProduct['promoType'];

    if (item.price_is_discounted) {
      if (
        item.discount_type?.toUpperCase() === 'LOYALTY_PROGRAM' &&
        regularBeforeDiscount !== null &&
        regularBeforeDiscount > observedPrice
      ) {
        finalPrice = round2(regularBeforeDiscount);
        loyaltyPrice = round2(observedPrice);
      } else {
        promoType = 'pack_discount';
      }
    }

    const rawProduct: RawSupermarketProduct = {
      supermarketSlug: slug,
      externalId: existingSku ?? `openprices:${ean}`,
      ean,
      name: resolvedName,
      brand,
      price: finalPrice,
      referencePrice: null,
      referenceFormat: null,
      packSizeText,
      categoryPath,
      imageUrl,
      productUrl: `https://prices.openfoodfacts.org/products/${ean}`,
      postalCode: options.postalCode,
      sourceUpdatedAt: observedTs.iso,
      dataOrigin: 'open_prices',
      ...(loyaltyPrice !== undefined ? { loyaltyPrice } : {}),
      ...(promoType !== undefined ? { promoType } : {}),
    };

    const candidate: RankedCandidate = {
      slug,
      ean,
      id: item.id ?? 0,
      withinRecentTier: ageMs <= RECENT_TIER_MS ? 1 : 0,
      locationScore: scoreOpenPricesLocationRelevance(
        item.location,
        options.postalCode,
      ),
      observedMs: observedTs.ms,
      matchedCatalog: Boolean(catalogEntry),
      rawProduct,
    };

    const dedupeKey = `${slug}:${ean}`;
    const current = bestBySlugAndEan.get(dedupeKey);
    if (!current || compareCandidates(candidate, current) > 0) {
      bestBySlugAndEan.set(dedupeKey, candidate);
    }
  }

  const rawProductsBySlug: Record<
    OpenPricesSupermarketSlug,
    RawSupermarketProduct[]
  > = {
    carrefour: [],
    alcampo: [],
    eci: [],
    lidl: [],
    aldi: [],
  };

  let matchedCatalogEanCount = 0;
  for (const candidate of bestBySlugAndEan.values()) {
    rawProductsBySlug[candidate.slug].push(candidate.rawProduct);
    if (candidate.matchedCatalog) {
      matchedCatalogEanCount += 1;
    }
  }

  return {
    totalReceived: records.length,
    discardedNonTarget,
    discardedInvalid,
    discardedStale,
    matchedCatalogEanCount,
    receivedBySlug,
    rawProductsBySlug,
  };
}

function compareCandidates(
  a: {
    withinRecentTier: number;
    locationScore: number;
    observedMs: number;
    id: number;
  },
  b: {
    withinRecentTier: number;
    locationScore: number;
    observedMs: number;
    id: number;
  },
): number {
  if (a.withinRecentTier !== b.withinRecentTier) {
    return a.withinRecentTier - b.withinRecentTier;
  }
  if (a.locationScore !== b.locationScore) {
    return a.locationScore - b.locationScore;
  }
  if (a.observedMs !== b.observedMs) {
    return a.observedMs - b.observedMs;
  }
  return a.id - b.id;
}

/**
 * Ejecuta el flujo completo de sincronización gratuita desde Open Prices API
 * delegando la persistencia exclusivamente en `workers/lib/ingest.ts`.
 */
export async function runOpenPricesSync(
  options: OpenPricesCliOptions,
  deps: {
    fetchFn?: FetchLike;
    sleepFn?: SleepLike;
    readFileFn?: (filePath: string) => Promise<string>;
    supabase?: TypedSupabaseClient;
    catalogIndex?: CatalogEanIndex;
    logger?: Pick<Console, 'log' | 'warn'>;
    now?: Date;
  } = {},
): Promise<OpenPricesSyncSummary> {
  const logger = deps.logger ?? console;
  const now = deps.now ?? new Date();
  const targetSupermarkets: OpenPricesSupermarketSlug[] = options.supermarket
    ? [options.supermarket]
    : [...OPEN_PRICES_TARGET_SLUGS];

  let records: OpenPricesRecord[];
  try {
    records = await fetchOpenPricesRecords(options, {
      fetchFn: deps.fetchFn,
      sleepFn: deps.sleepFn,
      readFileFn: deps.readFileFn,
      logger,
      now,
    });
  } catch (error: unknown) {
    if (!options.dryRun && !options.fixture) {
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
              errorMessage: `[OpenPrices] ${errorMessage}`,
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

  let catalogIndex = deps.catalogIndex;
  if (!catalogIndex) {
    const supabaseForIndex =
      deps.supabase ??
      (isSupabaseAdminConfigured() ? getSupabaseAdminClient() : null);
    if (supabaseForIndex) {
      catalogIndex = await loadCatalogEanIndex(supabaseForIndex);
    }
  }

  const mapped = mapOpenPricesRecords(records, {
    postalCode: options.postalCode,
    maxAgeDays: options.maxAgeDays,
    supermarket: options.supermarket,
    catalogIndex,
    now,
  });

  const totalMapped = targetSupermarkets.reduce(
    (sum, slug) => sum + mapped.rawProductsBySlug[slug].length,
    0,
  );

  logger.log(
    `[OpenPrices] Origen=${options.fixture ? `fixture (${options.fixture})` : 'api'} | CP=${options.postalCode} | Ventana=${options.maxAgeDays}d | Recibidos=${mapped.totalReceived}, válidos=${totalMapped}, enriquecidos_catalogo_EAN=${mapped.matchedCatalogEanCount}, descartados_otra_cadena=${mapped.discardedNonTarget}, invalidos=${mapped.discardedInvalid}, caducados=${mapped.discardedStale}`,
  );

  const skippedEmptySlugs: OpenPricesSupermarketSlug[] = [];
  let persistence: IngestResult[] | undefined;

  if (!options.dryRun) {
    const supabase = deps.supabase ?? getSupabaseAdminClient();
    persistence = [];

    for (const slug of targetSupermarkets) {
      const slugProducts = mapped.rawProductsBySlug[slug];
      if (slugProducts.length === 0) {
        skippedEmptySlugs.push(slug);
        logger.log(
          `[OpenPrices] ${slug}: 0 precios recientes en ventana (omitido sin ensuciar sync_runs).`,
        );
        continue;
      }

      const result = await ingestProducts(supabase, slugProducts, {
        supermarketSlug: slug,
        postalCode: options.postalCode,
        externalStoreId: `open-prices:${slug}:${options.postalCode}`,
        productsFetched: mapped.receivedBySlug[slug],
        forcePrices: options.forcePrices,
        defaultDataOrigin: 'open_prices',
        now,
      });

      persistence.push(result);
      logger.log(
        `[OpenPrices] Ingesta ${slug} (${result.status}) -> sync_run=${result.syncRunId}, productos=${result.productsUpserted}, precios_insertados=${result.pricesInserted}, omitidos_24h=${result.pricesSkippedUnchanged}`,
      );
    }
  } else {
    for (const slug of targetSupermarkets) {
      const count = mapped.rawProductsBySlug[slug].length;
      if (count === 0) {
        skippedEmptySlugs.push(slug);
      }
      logger.log(
        `[OpenPrices] Modo --dry-run (${slug}): ${count} productos listos (sin escritura en Supabase).`,
      );
    }
  }

  return {
    source: options.fixture ? 'fixture' : 'api',
    postalCode: options.postalCode,
    maxAgeDays: options.maxAgeDays,
    dryRun: options.dryRun,
    targetSupermarkets,
    mapped,
    skippedEmptySlugs,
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
  const options = parseOpenPricesCliArgs(process.argv.slice(2));
  const summary = await runOpenPricesSync(options);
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
    console.error(`[OpenPrices] Error fatal: ${message}`);
    process.exitCode = 1;
  });
}
