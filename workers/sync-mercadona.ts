import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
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
import {
  ingestProducts,
  normalizeRawProduct,
  recordFailedSyncRun,
} from './lib/ingest';
import type { IngestResult, RawSupermarketProduct } from './lib/types';

export type { FetchLike, SleepLike };

const MERCADONA_BASE_URL = 'https://tienda.mercadona.es/api';
const DEFAULT_POSTAL_CODE = '28010';
const FALLBACK_WAREHOUSE = 'mad1';
const MIN_DELAY_MS = 300;
const MAX_DELAY_MS = 600;
const MAX_RETRY_ATTEMPTS = 3;
const MAX_CATEGORY_FAILURE_RATE = 0.1;

export const PROVINCE_WAREHOUSE_MAP: Record<string, string> = {
  '28': 'mad1',
  '08': 'bcn1',
  '46': 'vlc1',
  '41': 'svq1',
  '29': 'agp1',
  '03': 'alc1',
  '50': 'zgz1',
  '48': 'bio1',
  '15': 'cor1',
  '30': 'mur1',
  '07': 'pmi1',
  '35': 'lpa1',
  '38': 'tfe1',
  '47': 'vll1',
};

export function resolveFallbackWarehouseByPostalCode(
  postalCode: string,
): string {
  const prefix = postalCode.trim().slice(0, 2);
  return PROVINCE_WAREHOUSE_MAP[prefix] ?? FALLBACK_WAREHOUSE;
}

const MERCADONA_WHITE_LABELS = [
  'Hacendado',
  'Deliplus',
  'Bosque Verde',
  'Compy',
  'BabySmile',
] as const;

const DEFAULT_HEADERS: Record<string, string> = {
  Accept: 'application/json',
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

export type MercadonaCliOptions = {
  postalCode: string;
  warehouse?: string;
  limitCategories?: number;
  dryRun: boolean;
  forcePrices: boolean;
};

export type MercadonaLeafCategory = {
  id: number;
  name: string;
  parentName?: string;
};

export type MercadonaPriceInstructions = {
  unit_price?: string | number | null;
  bulk_price?: string | number | null;
  reference_price?: string | number | null;
  reference_format?: string | null;
  unit_size?: number | string | null;
  size_format?: string | null;
  is_pack?: boolean | null;
  pack_size?: number | string | null;
  total_units?: number | null;
};

export type MercadonaRawProduct = {
  id: string | number;
  display_name?: string | null;
  brand?: string | null;
  thumbnail?: string | null;
  share_url?: string | null;
  ean?: string | number | null;
  price_instructions?: MercadonaPriceInstructions | null;
};

export type MercadonaCategoryNode = {
  id?: number;
  name?: string;
  published?: boolean;
  products?: MercadonaRawProduct[];
  categories?: MercadonaCategoryNode[];
};

export type MercadonaCategoriesResponse = {
  results?: MercadonaCategoryNode[];
  categories?: MercadonaCategoryNode[];
};

export type MappedMercadonaProduct = {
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
  unrecognizedReferenceFormat?: string;
};

export type WarehouseResolution = {
  warehouse: string;
  source: 'api_body' | 'api_cookie' | 'cli_override' | 'fallback';
  status?: number;
};

export type PersistMercadonaSummary = {
  storeZoneId: string;
  productsUpserted: number;
  priceRecordsInserted: number;
  priceRecordsSkippedRecent: number;
};

export type MercadonaFailedCategory = {
  id: number;
  name: string;
  reason: string;
};

export type MercadonaFetchResult = {
  postalCode: string;
  warehouse: string;
  warehouseSource: WarehouseResolution['source'];
  categoriesRequested: number;
  categoriesFailed: number;
  categoryFailureRate: number;
  failedCategories: MercadonaFailedCategory[];
  productsFetched: number;
  productsDiscarded: number;
  unrecognizedReferenceFormats: Record<string, number>;
  rawProducts: RawSupermarketProduct[];
  sampleProducts: MappedMercadonaProduct[];
};

export type MercadonaSyncSummary = {
  postalCode: string;
  warehouse: string;
  warehouseSource: WarehouseResolution['source'];
  categoriesRequested: number;
  categoriesFailed: number;
  categoryFailureRate: number;
  productsFetched: number;
  productsMapped: number;
  productsDiscarded: number;
  unrecognizedReferenceFormats: Record<string, number>;
  dryRun: boolean;
  rawProducts: RawSupermarketProduct[];
  ingest?: IngestResult;
  persistence?: PersistMercadonaSummary;
  sampleProducts: MappedMercadonaProduct[];
};

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function toPositiveNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const normalized =
    typeof value === 'string' ? value.trim().replace(',', '.') : value;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function inferMercadonaBrand(
  raw: MercadonaRawProduct,
  displayName: string,
): string | null {
  const explicit = raw.brand?.trim();
  if (explicit) {
    return explicit;
  }
  const lower = displayName.toLowerCase();
  for (const label of MERCADONA_WHITE_LABELS) {
    if (lower.includes(label.toLowerCase())) {
      return label;
    }
  }
  return null;
}

function buildPackSizeText(
  instructions: MercadonaPriceInstructions | null | undefined,
): string | null {
  if (!instructions) {
    return null;
  }

  const unitSize = toPositiveNumber(instructions.unit_size);
  const sizeFormat = instructions.size_format?.trim();
  if (unitSize !== null && sizeFormat) {
    return `${unitSize} ${sizeFormat}`;
  }

  const totalUnits = toPositiveNumber(instructions.total_units);
  const packSize = toPositiveNumber(instructions.pack_size);
  if (instructions.is_pack && totalUnits !== null && packSize !== null && sizeFormat) {
    return `${totalUnits} x ${packSize} ${sizeFormat}`;
  }

  if (totalUnits !== null) {
    return `${totalUnits} ud`;
  }

  return null;
}

export function randomDelayMs(
  minMs = MIN_DELAY_MS,
  maxMs = MAX_DELAY_MS,
  randomFn: () => number = Math.random,
): number {
  const span = Math.max(0, maxMs - minMs);
  return Math.floor(minMs + randomFn() * (span + 1));
}

export const defaultSleep: SleepLike = (ms) =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Parsea los argumentos CLI para `workers/sync-mercadona.ts`.
 * Acepta tanto `--cp=28010` como `--postal-code=28010`.
 */
export function parseMercadonaCliArgs(argv: string[]): MercadonaCliOptions {
  let postalCode = DEFAULT_POSTAL_CODE;
  let warehouse: string | undefined;
  let limitCategories: number | undefined;
  let dryRun = false;
  let forcePrices = false;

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

    if (arg.startsWith('--warehouse=')) {
      const value = arg.slice('--warehouse='.length).trim().toLowerCase();
      if (!/^[a-z0-9_-]+$/.test(value)) {
        throw new Error(
          `Valor inválido para --warehouse: "${value}". Usa un código alfanumérico (ej. mad1, bcn1, vlc1).`,
        );
      }
      warehouse = value;
      continue;
    }

    if (arg.startsWith('--limit-categories=')) {
      const raw = arg.slice('--limit-categories='.length).trim();
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        throw new Error(
          `Valor inválido para --limit-categories: "${raw}". Debe ser un entero positivo.`,
        );
      }
      limitCategories = parsed;
      continue;
    }

    if (arg.startsWith('--')) {
      throw new Error(`Flag no reconocido: ${arg}`);
    }
  }

  return {
    postalCode,
    ...(warehouse ? { warehouse } : {}),
    limitCategories,
    dryRun,
    forcePrices,
  };
}

function extractWarehouseFromCookies(cookies: string[]): string | null {
  for (const cookie of cookies) {
    const decoded = (() => {
      try {
        return decodeURIComponent(cookie);
      } catch {
        return cookie;
      }
    })();

    const jsonMatch = /"warehouse"\s*:\s*"([a-z0-9_-]+)"/i.exec(decoded);
    if (jsonMatch?.[1]) {
      return jsonMatch[1].toLowerCase();
    }

    const kvMatch = /\bwarehouse=([a-z0-9_-]+)/i.exec(decoded);
    if (kvMatch?.[1]) {
      return kvMatch[1].toLowerCase();
    }
  }

  return null;
}

/**
 * Solicita el almacén (`warehouse`) de Mercadona para un código postal,
 * aplicando el fallback `mad1` cuando la API no devuelve almacén o requiere sesión.
 */
export async function resolveMercadonaWarehouse(
  postalCode: string,
  fetchFn: FetchLike = fetch,
): Promise<WarehouseResolution> {
  try {
    const response = await fetchFn(
      `${MERCADONA_BASE_URL}/customers/postal-code/`,
      {
        method: 'PUT',
        headers: {
          ...DEFAULT_HEADERS,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ postal_code: postalCode }),
      },
    );

    const setCookies: string[] = [];
    if (typeof response.headers.getSetCookie === 'function') {
      setCookies.push(...response.headers.getSetCookie());
    } else {
      const single = response.headers.get('set-cookie');
      if (single) {
        setCookies.push(single);
      }
    }

    const cookieWarehouse = extractWarehouseFromCookies(setCookies);
    if (cookieWarehouse) {
      return {
        warehouse: cookieWarehouse,
        source: 'api_cookie',
        status: response.status,
      };
    }

    if (response.ok) {
      const text = await response.text();
      if (text.trim()) {
        try {
          const parsed = JSON.parse(text) as {
            warehouse?: unknown;
            wh?: unknown;
          };
          const candidate = parsed.warehouse ?? parsed.wh;
          if (typeof candidate === 'string' && candidate.trim()) {
            return {
              warehouse: candidate.trim().toLowerCase(),
              source: 'api_body',
              status: response.status,
            };
          }
        } catch {
          // Respuesta no JSON: continuar al fallback.
        }
      }
    }

    return {
      warehouse: resolveFallbackWarehouseByPostalCode(postalCode),
      source: 'fallback',
      status: response.status,
    };
  } catch {
    return {
      warehouse: resolveFallbackWarehouseByPostalCode(postalCode),
      source: 'fallback',
    };
  }
}

/**
 * Extrae las categorías hoja consultables en `/api/categories/{id}/`
 * a partir de la respuesta de `/api/categories/`.
 */
export function extractLeafCategories(
  payload: MercadonaCategoriesResponse,
  limit?: number,
): MercadonaLeafCategory[] {
  const roots = payload.results ?? payload.categories ?? [];
  const leaves: MercadonaLeafCategory[] = [];
  const seen = new Set<number>();

  for (const root of roots) {
    if (root.published === false) {
      continue;
    }

    if (Array.isArray(root.categories) && root.categories.length > 0) {
      for (const child of root.categories) {
        if (child.published === false || typeof child.id !== 'number') {
          continue;
        }
        if (seen.has(child.id)) {
          continue;
        }
        seen.add(child.id);
        leaves.push({
          id: child.id,
          name: (child.name ?? `Categoría ${child.id}`).trim(),
          parentName: root.name?.trim(),
        });
      }
    } else if (typeof root.id === 'number' && !seen.has(root.id)) {
      seen.add(root.id);
      leaves.push({
        id: root.id,
        name: (root.name ?? `Categoría ${root.id}`).trim(),
      });
    }
  }

  return typeof limit === 'number' ? leaves.slice(0, limit) : leaves;
}

/**
 * Extrae recursivamente los productos de una categoría hoja de Mercadona,
 * preservando el nombre de subcategoría y deduplicando por `external_sku`.
 */
export function extractCategoryProducts(
  detail: MercadonaCategoryNode,
  fallbackCategoryName?: string,
): Array<{ product: MercadonaRawProduct; categoryName: string }> {
  const collected: Array<{ product: MercadonaRawProduct; categoryName: string }> =
    [];
  const seenSkus = new Set<string>();

  const rootName = detail.name?.trim() || fallbackCategoryName || 'Mercadona';

  const visit = (node: MercadonaCategoryNode, trail: string[]): void => {
    const currentName = node.name?.trim();
    const nextTrail =
      currentName && trail[trail.length - 1] !== currentName
        ? [...trail, currentName]
        : trail;
    const categoryLabel =
      nextTrail.length > 0 ? nextTrail.join(' > ') : rootName;

    if (Array.isArray(node.products)) {
      for (const product of node.products) {
        if (product.id === undefined || product.id === null) {
          continue;
        }
        const sku = String(product.id).trim();
        if (!sku || seenSkus.has(sku)) {
          continue;
        }
        seenSkus.add(sku);
        collected.push({ product, categoryName: categoryLabel });
      }
    }

    if (Array.isArray(node.categories)) {
      for (const child of node.categories) {
        visit(child, nextTrail);
      }
    }
  };

  visit(detail, detail.name?.trim() ? [] : [rootName]);
  return collected;
}

/**
 * Convierte un producto crudo de la API de Mercadona al contrato común `RawSupermarketProduct`.
 * Devuelve `null` si faltan campos esenciales (`id`, `display_name` o precio válido).
 */
export function toRawMercadonaProduct(
  raw: MercadonaRawProduct,
  categoryName: string | null = null,
  postalCode = DEFAULT_POSTAL_CODE,
): RawSupermarketProduct | null {
  const externalId = String(raw.id ?? '').trim();
  const name = raw.display_name?.trim() ?? '';

  if (!externalId || !name) {
    return null;
  }

  const instructions = raw.price_instructions ?? undefined;
  const priceRaw =
    toPositiveNumber(instructions?.unit_price) ??
    toPositiveNumber(instructions?.bulk_price);

  if (priceRaw === null) {
    return null;
  }

  return {
    supermarketSlug: 'mercadona',
    externalId,
    ean:
      raw.ean !== undefined && raw.ean !== null && String(raw.ean).trim()
        ? String(raw.ean).trim()
        : null,
    name,
    brand: inferMercadonaBrand(raw, name),
    price: round2(priceRaw),
    referencePrice: toPositiveNumber(instructions?.reference_price),
    referenceFormat: instructions?.reference_format?.trim() || null,
    packSizeText: buildPackSizeText(instructions),
    categoryPath: categoryName,
    imageUrl: raw.thumbnail?.trim() || null,
    productUrl: raw.share_url?.trim() || null,
    postalCode,
  };
}

/**
 * Mapea un producto crudo de la API de Mercadona al modelo normalizado interno
 * delegando en `toRawMercadonaProduct` + `normalizeRawProduct`.
 */
export function mapMercadonaProduct(
  raw: MercadonaRawProduct,
  categoryName: string | null = null,
  postalCode = DEFAULT_POSTAL_CODE,
): MappedMercadonaProduct | null {
  const rawProduct = toRawMercadonaProduct(raw, categoryName, postalCode);
  if (!rawProduct) {
    return null;
  }

  const normalized = normalizeRawProduct(rawProduct);
  if (!normalized) {
    return null;
  }

  return {
    external_sku: normalized.external_sku,
    ean_barcode: normalized.ean_barcode,
    raw_name: normalized.raw_name,
    normalized_search_text: normalized.normalized_search_text,
    category_name: normalized.category_name,
    image_url: normalized.image_url,
    product_url: normalized.product_url,
    net_quantity: normalized.net_quantity,
    unit_type: normalized.unit_type,
    price: normalized.price,
    unit_price: normalized.unit_price,
    ...(normalized.unrecognizedReferenceFormat
      ? { unrecognizedReferenceFormat: normalized.unrecognizedReferenceFormat }
      : {}),
  };
}

/**
 * Descarga el catálogo de Mercadona y devuelve `RawSupermarketProduct[]`
 * listos para pasar al pipeline compartido `workers/lib/ingest.ts`.
 */
export async function fetchMercadonaProducts(
  options: Pick<
    MercadonaCliOptions,
    'postalCode' | 'warehouse' | 'limitCategories'
  >,
  deps: {
    fetchFn?: FetchLike;
    sleepFn?: SleepLike;
    logger?: Pick<Console, 'log' | 'warn'>;
    randomFn?: () => number;
  } = {},
): Promise<MercadonaFetchResult> {
  const fetchFn = deps.fetchFn ?? fetch;
  const sleepFn = deps.sleepFn ?? defaultSleep;
  const logger = deps.logger ?? console;
  const randomFn = deps.randomFn ?? Math.random;

  const warehouseRes: WarehouseResolution = options.warehouse
    ? { warehouse: options.warehouse, source: 'cli_override' }
    : await resolveMercadonaWarehouse(options.postalCode, fetchFn);
  logger.log(
    `[Mercadona] CP ${options.postalCode} -> warehouse="${warehouseRes.warehouse}" (origen: ${warehouseRes.source}${
      warehouseRes.status ? `, HTTP ${warehouseRes.status}` : ''
    })`,
  );

  await sleepFn(randomDelayMs(MIN_DELAY_MS, MAX_DELAY_MS, randomFn));

  const categoriesRes = await fetchWithRetry(
    `${MERCADONA_BASE_URL}/categories/?lang=es&wh=${encodeURIComponent(warehouseRes.warehouse)}`,
    { headers: DEFAULT_HEADERS },
    {
      fetchFn,
      sleepFn,
      randomFn,
      logger,
      maxAttempts: MAX_RETRY_ATTEMPTS,
      label: 'Mercadona /categories/',
    },
  );

  if (!categoriesRes.ok) {
    throw new Error(
      `Error obteniendo categorías de Mercadona (HTTP ${categoriesRes.status})`,
    );
  }

  const categoriesPayload =
    (await categoriesRes.json()) as MercadonaCategoriesResponse;
  const leafCategories = extractLeafCategories(
    categoriesPayload,
    options.limitCategories,
  );

  logger.log(
    `[Mercadona] Categorías hoja seleccionadas: ${leafCategories.length}${
      options.limitCategories ? ` (límite=${options.limitCategories})` : ''
    }`,
  );

  const rawByExternalId = new Map<string, RawSupermarketProduct>();
  const sampleProducts: MappedMercadonaProduct[] = [];
  const unrecognizedReferenceFormats: Record<string, number> = {};
  const failedCategories: MercadonaFailedCategory[] = [];
  let productsFetched = 0;
  let productsDiscarded = 0;

  for (const leaf of leafCategories) {
    await sleepFn(randomDelayMs(MIN_DELAY_MS, MAX_DELAY_MS, randomFn));

    let detailRes: Response;
    try {
      detailRes = await fetchWithRetry(
        `${MERCADONA_BASE_URL}/categories/${leaf.id}/?lang=es&wh=${encodeURIComponent(warehouseRes.warehouse)}`,
        { headers: DEFAULT_HEADERS },
        {
          fetchFn,
          sleepFn,
          randomFn,
          logger,
          maxAttempts: MAX_RETRY_ATTEMPTS,
          label: `Mercadona categoría ${leaf.id} (${leaf.name})`,
        },
      );
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      failedCategories.push({ id: leaf.id, name: leaf.name, reason });
      logger.warn(
        `[Mercadona] Categoría ${leaf.id} (${leaf.name}) falló tras ${MAX_RETRY_ATTEMPTS} intentos (${reason}); se omite.`,
      );
      continue;
    }

    if (!detailRes.ok) {
      failedCategories.push({
        id: leaf.id,
        name: leaf.name,
        reason: `HTTP ${detailRes.status}`,
      });
      logger.warn(
        `[Mercadona] Categoría ${leaf.id} (${leaf.name}) devolvió HTTP ${detailRes.status}; se omite.`,
      );
      continue;
    }

    let detail: MercadonaCategoryNode;
    try {
      detail = (await detailRes.json()) as MercadonaCategoryNode;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      failedCategories.push({
        id: leaf.id,
        name: leaf.name,
        reason: `JSON inválido: ${reason}`,
      });
      logger.warn(
        `[Mercadona] Categoría ${leaf.id} (${leaf.name}) devolvió JSON inválido; se omite.`,
      );
      continue;
    }

    const rawEntries = extractCategoryProducts(detail, leaf.name);
    productsFetched += rawEntries.length;

    for (const entry of rawEntries) {
      const rawProduct = toRawMercadonaProduct(
        entry.product,
        entry.categoryName,
        options.postalCode,
      );
      if (!rawProduct) {
        productsDiscarded += 1;
        continue;
      }

      const normalized = normalizeRawProduct(rawProduct);
      if (!normalized) {
        productsDiscarded += 1;
        continue;
      }

      if (normalized.unrecognizedReferenceFormat) {
        unrecognizedReferenceFormats[normalized.unrecognizedReferenceFormat] =
          (unrecognizedReferenceFormats[normalized.unrecognizedReferenceFormat] ??
            0) + 1;
      }

      rawByExternalId.set(rawProduct.externalId, rawProduct);

      if (sampleProducts.length < 5) {
        sampleProducts.push({
          external_sku: normalized.external_sku,
          ean_barcode: normalized.ean_barcode,
          raw_name: normalized.raw_name,
          normalized_search_text: normalized.normalized_search_text,
          category_name: normalized.category_name,
          image_url: normalized.image_url,
          product_url: normalized.product_url,
          net_quantity: normalized.net_quantity,
          unit_type: normalized.unit_type,
          price: normalized.price,
          unit_price: normalized.unit_price,
          ...(normalized.unrecognizedReferenceFormat
            ? {
                unrecognizedReferenceFormat:
                  normalized.unrecognizedReferenceFormat,
              }
            : {}),
        });
      }
    }

    logger.log(
      `[Mercadona] Categoría ${leaf.id} (${leaf.name}): ${rawEntries.length} productos leídos`,
    );
  }

  const categoriesFailed = failedCategories.length;
  const categoryFailureRate =
    leafCategories.length > 0 ? categoriesFailed / leafCategories.length : 0;

  if (Object.keys(unrecognizedReferenceFormats).length > 0) {
    logger.log(
      `[Mercadona] Formatos de referencia no estándar detectados: ${JSON.stringify(unrecognizedReferenceFormats)}`,
    );
  }

  return {
    postalCode: options.postalCode,
    warehouse: warehouseRes.warehouse,
    warehouseSource: warehouseRes.source,
    categoriesRequested: leafCategories.length,
    categoriesFailed,
    categoryFailureRate,
    failedCategories,
    productsFetched,
    productsDiscarded,
    unrecognizedReferenceFormats,
    rawProducts: Array.from(rawByExternalId.values()),
    sampleProducts,
  };
}

/**
 * Ejecuta la sincronización completa de Mercadona (descarga -> `RawSupermarketProduct[]`
 * y persistencia delegada a `workers/lib/ingest.ts`).
 */
export async function runMercadonaSync(
  options: MercadonaCliOptions,
  deps: {
    fetchFn?: FetchLike;
    sleepFn?: SleepLike;
    supabase?: TypedSupabaseClient;
    logger?: Pick<Console, 'log' | 'warn'>;
    randomFn?: () => number;
    now?: Date;
  } = {},
): Promise<MercadonaSyncSummary> {
  const logger = deps.logger ?? console;
  let fetched: MercadonaFetchResult;
  try {
    fetched = await fetchMercadonaProducts(options, {
      fetchFn: deps.fetchFn,
      sleepFn: deps.sleepFn,
      logger,
      randomFn: deps.randomFn,
    });
  } catch (error) {
    if (!options.dryRun) {
      const supabase =
        deps.supabase ??
        (isSupabaseAdminConfigured() ? getSupabaseAdminClient() : undefined);
      if (supabase) {
        try {
          await recordFailedSyncRun(supabase, {
            supermarketSlug: 'mercadona',
            postalCode: options.postalCode,
            errorMessage:
              error instanceof Error ? error.message : String(error),
            now: deps.now,
          });
        } catch {
          // No enmascarar el error original de descarga si también falla la auditoría.
        }
      }
    }
    throw error;
  }

  const exceededFailureThreshold =
    fetched.categoryFailureRate > MAX_CATEGORY_FAILURE_RATE;
  const partialErrorSummary = exceededFailureThreshold
    ? `Error parcial: fallaron ${fetched.categoriesFailed}/${fetched.categoriesRequested} categorías (${(
        fetched.categoryFailureRate * 100
      ).toFixed(1)}% > 10%): ${fetched.failedCategories
        .slice(0, 10)
        .map((c) => `${c.id}:${c.reason}`)
        .join(', ')}`
    : null;

  if (partialErrorSummary) {
    logger.warn(`[Mercadona] ${partialErrorSummary}`);
  }

  let ingest: IngestResult | undefined;
  let persistence: PersistMercadonaSummary | undefined;

  if (!options.dryRun) {
    const supabase = deps.supabase ?? getSupabaseAdminClient();
    ingest = await ingestProducts(supabase, fetched.rawProducts, {
      supermarketSlug: 'mercadona',
      postalCode: options.postalCode,
      externalStoreId: fetched.warehouse,
      productsFetched: fetched.productsFetched,
      forcePrices: options.forcePrices,
      now: deps.now,
      statusOverride: exceededFailureThreshold ? 'error' : 'ok',
      errorMessage: partialErrorSummary,
    });

    if (ingest.storeZoneId) {
      persistence = {
        storeZoneId: ingest.storeZoneId,
        productsUpserted: ingest.productsUpserted,
        priceRecordsInserted: ingest.pricesInserted,
        priceRecordsSkippedRecent: ingest.pricesSkippedUnchanged,
      };
    }

    logger.log(
      `[Mercadona] Ingesta Supabase (${ingest.status}) -> sync_run=${ingest.syncRunId}, store_zone=${
        ingest.storeZoneId ?? 'n/a'
      }, productos=${ingest.productsUpserted}, precios_insertados=${ingest.pricesInserted}, omitidos_sin_cambios=${ingest.pricesSkippedUnchanged}`,
    );
  } else {
    logger.log(
      `[Mercadona] Modo --dry-run activo: ${fetched.rawProducts.length} productos mapeados (sin escritura en Supabase).`,
    );
  }

  return {
    postalCode: fetched.postalCode,
    warehouse: fetched.warehouse,
    warehouseSource: fetched.warehouseSource,
    categoriesRequested: fetched.categoriesRequested,
    categoriesFailed: fetched.categoriesFailed,
    categoryFailureRate: fetched.categoryFailureRate,
    productsFetched: fetched.productsFetched,
    productsMapped: fetched.rawProducts.length,
    productsDiscarded: fetched.productsDiscarded,
    unrecognizedReferenceFormats: fetched.unrecognizedReferenceFormats,
    dryRun: options.dryRun,
    rawProducts: fetched.rawProducts,
    ingest,
    persistence,
    sampleProducts: fetched.sampleProducts,
  };
}

function loadLocalEnv(): void {
  if (existsSync('.env.local')) {
    process.loadEnvFile?.('.env.local');
  }
}

async function main(): Promise<void> {
  loadLocalEnv();
  const options = parseMercadonaCliArgs(process.argv.slice(2));
  const summary = await runMercadonaSync(options);

  if (summary.ingest?.status === 'error') {
    console.error(
      `[Mercadona] Sync finalizado con error: ${summary.ingest.errorMessage ?? 'desconocido'}`,
    );
    process.exitCode = 1;
  }

  if (options.dryRun && summary.sampleProducts.length > 0) {
    console.log('[Mercadona] Muestra de productos mapeados:');
    for (const item of summary.sampleProducts) {
      console.log(
        `  - [${item.external_sku}] ${item.raw_name} | ${item.price.toFixed(2)} € | ${
          item.unit_price !== null
            ? `${item.unit_price} €/${item.unit_type ?? '?'}`
            : 'sin unit_price'
        } | qty=${item.net_quantity ?? 'null'} ${item.unit_type ?? ''} | search="${item.normalized_search_text}"`,
      );
    }
  }
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[Mercadona] Error fatal: ${message}`);
    process.exitCode = 1;
  });
}
