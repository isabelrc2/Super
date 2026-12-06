import { extractQuantityAndUnit } from '../../src/lib/normalizer';
import type { TypedSupabaseClient } from '../../src/lib/supabase';
import {
  fetchWithRetry,
  type FetchLike,
  type SleepLike,
} from './http';
import {
  ingestProducts,
  normalizeRawProduct,
  recordFailedSyncRun,
} from './ingest';
import { isClubLoyaltyText, parsePromoText } from './promo-parser';
import type { IngestResult, RawSupermarketProduct } from './types';

export type { FetchLike, SleepLike };

const DEFAULT_MIN_DELAY_MS = 300;
const DEFAULT_MAX_DELAY_MS = 500;
const DEFAULT_PAGE_LIMIT = 100;
const DEFAULT_MAX_RETRY_ATTEMPTS = 3;
const DEFAULT_MAX_CATEGORY_FAILURE_RATE = 0.1;

export type TolMenuNode = {
  id?: number;
  name?: string;
  nombre?: string;
  level?: number;
  subcategories?: TolMenuNode[];
};

export type TolCategoryTarget = {
  id: number;
  name: string;
  rootName: string;
  categoryPath: string;
};

export type TolPriceEntry = {
  id?: string;
  value?: {
    centAmount?: number | string | null;
    centUnitAmount?: number | string | null;
  } | null;
};

export type TolOfferEntry = {
  id?: number | string | null;
  from?: string | null;
  to?: string | null;
  shortDescription?: string | null;
  longDescription?: string | null;
  minDescription?: string | null;
  amount?: number | string | null;
};

export type TolProductItem = {
  id?: number | string | null;
  productType?: number | null;
  code?: string | number | null;
  ean?: string | number | null;
  productData?: {
    name?: string | null;
    description?: string | null;
    brand?: {
      id?: string | null;
      name?: string | null;
    } | null;
    url?: string | null;
    imageURL?: string | null;
    format?: string | null;
    availability?: string | null;
  } | null;
  media?: Array<{ url?: string | null; order?: number | null }> | null;
  priceData?: {
    prices?: TolPriceEntry[] | null;
    unitPriceUnitType?: string | null;
    priceUnitType?: string | null;
    minimumUnit?: number | string | null;
    intervalUnit?: number | string | null;
  } | null;
  categories?: Array<{ id?: number; name?: string | null }> | null;
  offers?: TolOfferEntry[] | null;
};

export type TolCatalogResponse = {
  totalCount?: number;
  hasMore?: boolean;
  products?: TolProductItem[];
};

export type TolConnectorConfig = {
  supermarketSlug: string;
  label: string;
  baseUrl: string;
  zone: string;
  channel?: string;
  locale?: string;
  excludedRootIds?: ReadonlySet<number>;
  pageLimit?: number;
  minDelayMs?: number;
  maxDelayMs?: number;
  maxRetryAttempts?: number;
  maxCategoryFailureRate?: number;
};

export type TolSyncOptions = {
  postalCode: string;
  limitCategories?: number;
  dryRun: boolean;
  forcePrices: boolean;
};

export type TolFailedCategory = {
  id: number;
  name: string;
  offset: number;
  reason: string;
};

export type TolFetchResult = {
  supermarketSlug: string;
  postalCode: string;
  zone: string;
  categoriesRequested: number;
  categoriesFailed: number;
  categoryFailureRate: number;
  failedCategories: TolFailedCategory[];
  pagesFetched: number;
  productsFetched: number;
  productsDiscarded: number;
  unrecognizedReferenceFormats: Record<string, number>;
  rawProducts: RawSupermarketProduct[];
};

export type TolSyncSummary = {
  supermarketSlug: string;
  postalCode: string;
  zone: string;
  categoriesRequested: number;
  categoriesFailed: number;
  categoryFailureRate: number;
  pagesFetched: number;
  productsFetched: number;
  productsMapped: number;
  productsDiscarded: number;
  unrecognizedReferenceFormats: Record<string, number>;
  dryRun: boolean;
  rawProducts: RawSupermarketProduct[];
  ingest?: IngestResult;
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

export function randomTolDelayMs(
  minMs = DEFAULT_MIN_DELAY_MS,
  maxMs = DEFAULT_MAX_DELAY_MS,
  randomFn: () => number = Math.random,
): number {
  const span = Math.max(0, maxMs - minMs);
  return Math.floor(minMs + randomFn() * (span + 1));
}

export const defaultTolSleep: SleepLike = (ms) =>
  new Promise((resolve) => setTimeout(resolve, ms));

export function buildTolHeaders(
  config: Pick<TolConnectorConfig, 'zone' | 'channel' | 'locale'>,
): Record<string, string> {
  return {
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'es-ES,es;q=0.9',
    'X-TOL-LOCALE': config.locale ?? 'es',
    'X-TOL-CHANNEL': config.channel ?? '1',
    'X-TOL-ZONE': config.zone,
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  };
}

/**
 * Extrae las subcategorías de nivel 2 de un menú TOL (`/shopping/category/menu`),
 * excluyendo raíces no alimentarias/promocionales (`excludedRootIds`).
 */
export function extractTolCategories(
  menu: TolMenuNode[],
  excludedRootIds: ReadonlySet<number> = new Set(),
  limit?: number,
): TolCategoryTarget[] {
  const targets: TolCategoryTarget[] = [];
  const seen = new Set<number>();

  for (const root of menu ?? []) {
    if (typeof root.id !== 'number' || excludedRootIds.has(root.id)) {
      continue;
    }

    const rootName = (root.name ?? root.nombre ?? `Categoría ${root.id}`).trim();
    const subs = Array.isArray(root.subcategories) ? root.subcategories : [];

    if (subs.length > 0) {
      for (const sub of subs) {
        if (
          typeof sub.id !== 'number' ||
          excludedRootIds.has(sub.id) ||
          seen.has(sub.id)
        ) {
          continue;
        }
        seen.add(sub.id);
        const subName = (sub.name ?? sub.nombre ?? `Subcategoría ${sub.id}`).trim();
        targets.push({
          id: sub.id,
          name: subName,
          rootName,
          categoryPath: `${rootName} > ${subName}`,
        });
      }
    } else if (!seen.has(root.id)) {
      seen.add(root.id);
      targets.push({
        id: root.id,
        name: rootName,
        rootName,
        categoryPath: rootName,
      });
    }
  }

  return typeof limit === 'number' ? targets.slice(0, limit) : targets;
}

export function buildTolCatalogPageUrl(
  baseUrl: string,
  categoryId: number,
  offset: number,
  limit = DEFAULT_PAGE_LIMIT,
): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  return `${cleanBase}/catalog/product?limit=${limit}&offset=${offset}&categories=${categoryId}&showRecommendations=false`;
}

function resolveActiveTolPrice(prices: TolPriceEntry[] | null | undefined): {
  price: number | null;
  unitPrice: number | null;
  regularPrice: number | null;
  hasOfferPriceDiscount: boolean;
} {
  if (!Array.isArray(prices) || prices.length === 0) {
    return {
      price: null,
      unitPrice: null,
      regularPrice: null,
      hasOfferPriceDiscount: false,
    };
  }

  const offer = prices.find(
    (p) => p.id === 'OFFER_PRICE' && toPositiveNumber(p.value?.centAmount) !== null,
  );
  const regular = prices.find(
    (p) => p.id === 'PRICE' && toPositiveNumber(p.value?.centAmount) !== null,
  );
  const chosen = offer ?? regular ?? prices[0];

  const offerAmount = toPositiveNumber(offer?.value?.centAmount);
  const regularAmount = toPositiveNumber(regular?.value?.centAmount);
  const hasOfferPriceDiscount =
    offerAmount !== null &&
    regularAmount !== null &&
    offerAmount < regularAmount;

  return {
    price: toPositiveNumber(chosen?.value?.centAmount),
    unitPrice: toPositiveNumber(chosen?.value?.centUnitAmount),
    regularPrice: regularAmount,
    hasOfferPriceDiscount,
  };
}

function resolveTolOfferValidUntil(
  offers: TolOfferEntry[] | null | undefined,
): string | undefined {
  if (!Array.isArray(offers)) {
    return undefined;
  }
  for (const offer of offers) {
    const rawTo = offer.to?.trim();
    if (!rawTo) {
      continue;
    }
    const parsedMs = Date.parse(rawTo);
    if (!Number.isFinite(parsedMs)) {
      continue;
    }
    const year = new Date(parsedMs).getUTCFullYear();
    if (year < 2090) {
      return rawTo;
    }
  }
  return undefined;
}

function cleanTolEan(rawEan: string | number | null | undefined): string | null {
  if (rawEan === null || rawEan === undefined) {
    return null;
  }
  const trimmed = String(rawEan).trim();
  return /^\d{8,14}$/.test(trimmed) ? trimmed : null;
}

/**
 * Convierte un producto crudo de la API TOL (`/catalog/product`) al contrato común `RawSupermarketProduct`.
 */
export function toRawTolProduct(
  item: TolProductItem,
  supermarketSlug: string,
  fallbackCategoryPath: string | null = null,
  postalCode = '28010',
): RawSupermarketProduct | null {
  const externalId = String(item.code ?? item.id ?? '').trim();
  const name =
    item.productData?.description?.trim() ||
    item.productData?.name?.trim() ||
    '';
  const {
    price: priceRaw,
    unitPrice,
    hasOfferPriceDiscount,
  } = resolveActiveTolPrice(item.priceData?.prices);

  if (!externalId || !name || priceRaw === null) {
    return null;
  }

  const offers = Array.isArray(item.offers) ? item.offers : [];
  const offerText = offers
    .map((o) =>
      [o.shortDescription, o.longDescription, o.minDescription]
        .filter(Boolean)
        .join(' '),
    )
    .filter(Boolean)
    .join(' ');
  const parsedPromo = parsePromoText(offerText);
  const validUntil = resolveTolOfferValidUntil(offers);

  let loyaltyPrice: number | undefined;
  let promoType: RawSupermarketProduct['promoType'] | undefined;
  let promoMinUnits: number | undefined;

  if (hasOfferPriceDiscount) {
    promoType = parsedPromo?.promoType ?? 'pack_discount';
    promoMinUnits = parsedPromo?.promoMinUnits ?? 1;
  } else if (offers.length > 0) {
    if (parsedPromo) {
      promoType = parsedPromo.promoType;
      promoMinUnits = parsedPromo.promoMinUnits;
    }
    const firstOffer = offers[0];
    const firstOfferAmount = toPositiveNumber(firstOffer?.amount);
    if (
      isClubLoyaltyText(offerText) &&
      firstOfferAmount !== null &&
      firstOfferAmount < priceRaw
    ) {
      loyaltyPrice = round2(firstOfferAmount);
    }
  }

  const leafCategoryName = item.categories?.[0]?.name?.trim();
  const categoryPath =
    fallbackCategoryPath &&
    leafCategoryName &&
    !fallbackCategoryPath.toLowerCase().endsWith(leafCategoryName.toLowerCase())
      ? `${fallbackCategoryPath} > ${leafCategoryName}`
      : fallbackCategoryPath ?? leafCategoryName ?? null;

  const imageUrl =
    item.productData?.imageURL?.trim() ||
    item.media?.[0]?.url?.trim() ||
    null;

  let effectivePrice = round2(priceRaw);
  if (
    item.productType === 2 &&
    unitPrice !== null &&
    Math.abs(priceRaw - unitPrice) < 0.001
  ) {
    const intervalFactor = toPositiveNumber(
      item.priceData?.intervalUnit ?? item.priceData?.minimumUnit,
    );
    const nameQuantity = extractQuantityAndUnit(name);
    if (
      intervalFactor !== null &&
      Math.abs(intervalFactor - 1) > 1e-4 &&
      nameQuantity !== null &&
      (nameQuantity.unit === 'kg' || nameQuantity.unit === 'l') &&
      Math.abs(nameQuantity.quantity - intervalFactor) < 0.02
    ) {
      effectivePrice = round2(priceRaw * intervalFactor);
      if (loyaltyPrice !== undefined) {
        loyaltyPrice = round2(loyaltyPrice * intervalFactor);
      }
    }
  }

  return {
    supermarketSlug,
    externalId,
    ean: cleanTolEan(item.ean),
    name,
    brand: item.productData?.brand?.name?.trim() || null,
    price: effectivePrice,
    referencePrice: unitPrice,
    referenceFormat: item.priceData?.unitPriceUnitType?.trim() || null,
    packSizeText: item.productData?.format?.trim() || null,
    categoryPath,
    imageUrl,
    productUrl: item.productData?.url?.trim() || null,
    postalCode,
    ...(loyaltyPrice !== undefined ? { loyaltyPrice } : {}),
    ...(promoType !== undefined ? { promoType } : {}),
    ...(promoMinUnits !== undefined ? { promoMinUnits } : {}),
    ...(validUntil !== undefined ? { validUntil } : {}),
  };
}

/**
 * Recorre el catálogo completo de un supermercado TOL (Consum, BM, etc.)
 * categoría a categoría con paginación `limit`/`offset`, jitter y backoff exponencial.
 */
export async function fetchTolProducts(
  config: TolConnectorConfig,
  options: Pick<TolSyncOptions, 'postalCode' | 'limitCategories'>,
  deps: {
    fetchFn?: FetchLike;
    sleepFn?: SleepLike;
    logger?: Pick<Console, 'log' | 'warn'>;
    randomFn?: () => number;
  } = {},
): Promise<TolFetchResult> {
  const fetchFn = deps.fetchFn ?? fetch;
  const sleepFn = deps.sleepFn ?? defaultTolSleep;
  const logger = deps.logger ?? console;
  const randomFn = deps.randomFn ?? Math.random;
  const headers = buildTolHeaders(config);
  const pageLimit = config.pageLimit ?? DEFAULT_PAGE_LIMIT;
  const minDelayMs = config.minDelayMs ?? DEFAULT_MIN_DELAY_MS;
  const maxDelayMs = config.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
  const maxRetryAttempts =
    config.maxRetryAttempts ?? DEFAULT_MAX_RETRY_ATTEMPTS;
  const cleanBase = config.baseUrl.replace(/\/+$/, '');

  const menuRes = await fetchWithRetry(
    `${cleanBase}/shopping/category/menu`,
    { headers },
    {
      fetchFn,
      sleepFn,
      randomFn,
      logger,
      maxAttempts: maxRetryAttempts,
      label: `${config.label} menu`,
    },
  );

  if (!menuRes.ok) {
    throw new Error(
      `Error obteniendo menú de categorías de ${config.label} (HTTP ${menuRes.status})`,
    );
  }

  const menuPayload = (await menuRes.json()) as TolMenuNode[];
  const categories = extractTolCategories(
    menuPayload,
    config.excludedRootIds,
    options.limitCategories,
  );

  logger.log(
    `[${config.label}] CP ${options.postalCode} (zone=${config.zone}) -> Subcategorías seleccionadas: ${categories.length}${
      options.limitCategories ? ` (límite=${options.limitCategories})` : ''
    }`,
  );

  const rawByExternalId = new Map<string, RawSupermarketProduct>();
  const unrecognizedReferenceFormats: Record<string, number> = {};
  const failedCategories: TolFailedCategory[] = [];
  let pagesFetched = 0;
  let productsFetched = 0;
  let productsDiscarded = 0;

  for (const cat of categories) {
    let offset = 0;
    let categoryItemsRead = 0;
    const seenInCategory = new Set<string>();

    while (true) {
      await sleepFn(randomTolDelayMs(minDelayMs, maxDelayMs, randomFn));

      const pageUrl = buildTolCatalogPageUrl(
        cleanBase,
        cat.id,
        offset,
        pageLimit,
      );
      let pageRes: Response;
      try {
        pageRes = await fetchWithRetry(
          pageUrl,
          { headers },
          {
            fetchFn,
            sleepFn,
            randomFn,
            logger,
            maxAttempts: maxRetryAttempts,
            label: `${config.label} cat ${cat.id} (${cat.name}) offset=${offset}`,
          },
        );
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        failedCategories.push({ id: cat.id, name: cat.name, offset, reason });
        logger.warn(
          `[${config.label}] Categoría ${cat.id} (${cat.name}) offset=${offset} falló tras ${maxRetryAttempts} intentos (${reason}); se omite.`,
        );
        break;
      }

      if (!pageRes.ok) {
        failedCategories.push({
          id: cat.id,
          name: cat.name,
          offset,
          reason: `HTTP ${pageRes.status}`,
        });
        logger.warn(
          `[${config.label}] Categoría ${cat.id} (${cat.name}) offset=${offset} devolvió HTTP ${pageRes.status}; se omite.`,
        );
        break;
      }

      let payload: TolCatalogResponse;
      try {
        payload = (await pageRes.json()) as TolCatalogResponse;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        failedCategories.push({
          id: cat.id,
          name: cat.name,
          offset,
          reason: `JSON inválido: ${reason}`,
        });
        logger.warn(
          `[${config.label}] Categoría ${cat.id} (${cat.name}) offset=${offset} devolvió JSON inválido; se omite.`,
        );
        break;
      }

      pagesFetched += 1;
      const items = Array.isArray(payload.products) ? payload.products : [];
      if (items.length === 0) {
        break;
      }

      let newInPage = 0;
      productsFetched += items.length;
      categoryItemsRead += items.length;

      for (const item of items) {
        const rawProduct = toRawTolProduct(
          item,
          config.supermarketSlug,
          cat.categoryPath,
          options.postalCode,
        );
        if (!rawProduct) {
          productsDiscarded += 1;
          continue;
        }

        if (!seenInCategory.has(rawProduct.externalId)) {
          seenInCategory.add(rawProduct.externalId);
          newInPage += 1;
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
      }

      offset += items.length;
      const totalCount =
        typeof payload.totalCount === 'number' ? payload.totalCount : 0;
      const hasMore =
        payload.hasMore === true || (totalCount > 0 && offset < totalCount);

      if (!hasMore || newInPage === 0) {
        break;
      }
    }

    logger.log(
      `[${config.label}] Categoría ${cat.id} (${cat.categoryPath}): ${categoryItemsRead} productos leídos`,
    );
  }

  const categoriesFailed = new Set(failedCategories.map((c) => c.id)).size;
  const categoryFailureRate =
    categories.length > 0 ? categoriesFailed / categories.length : 0;

  if (Object.keys(unrecognizedReferenceFormats).length > 0) {
    logger.log(
      `[${config.label}] Formatos de referencia no estándar detectados: ${JSON.stringify(unrecognizedReferenceFormats)}`,
    );
  }

  return {
    supermarketSlug: config.supermarketSlug,
    postalCode: options.postalCode,
    zone: config.zone,
    categoriesRequested: categories.length,
    categoriesFailed,
    categoryFailureRate,
    failedCategories,
    pagesFetched,
    productsFetched,
    productsDiscarded,
    unrecognizedReferenceFormats,
    rawProducts: Array.from(rawByExternalId.values()),
  };
}

/**
 * Ejecuta descarga TOL + persistencia delegada a `workers/lib/ingest.ts`.
 */
export async function runTolSync(
  config: TolConnectorConfig,
  options: TolSyncOptions,
  deps: {
    fetchFn?: FetchLike;
    sleepFn?: SleepLike;
    supabase?: TypedSupabaseClient;
    logger?: Pick<Console, 'log' | 'warn'>;
    randomFn?: () => number;
    now?: Date;
  } = {},
): Promise<TolSyncSummary> {
  const logger = deps.logger ?? console;
  let fetched: TolFetchResult;
  try {
    fetched = await fetchTolProducts(config, options, {
      fetchFn: deps.fetchFn,
      sleepFn: deps.sleepFn,
      logger,
      randomFn: deps.randomFn,
    });
  } catch (error) {
    if (!options.dryRun && deps.supabase) {
      try {
        await recordFailedSyncRun(deps.supabase, {
          supermarketSlug: config.supermarketSlug,
          postalCode: options.postalCode,
          errorMessage: error instanceof Error ? error.message : String(error),
          now: deps.now,
        });
      } catch {
        // No enmascarar el error original de descarga si también falla la auditoría.
      }
    }
    throw error;
  }

  const maxFailureRate =
    config.maxCategoryFailureRate ?? DEFAULT_MAX_CATEGORY_FAILURE_RATE;
  const exceededFailureThreshold = fetched.categoryFailureRate > maxFailureRate;
  const partialErrorSummary = exceededFailureThreshold
    ? `Error parcial ${config.label}: fallaron ${fetched.categoriesFailed}/${fetched.categoriesRequested} categorías (${(
        fetched.categoryFailureRate * 100
      ).toFixed(1)}% > ${(maxFailureRate * 100).toFixed(0)}%): ${fetched.failedCategories
        .slice(0, 10)
        .map((c) => `${c.id}@${c.offset}:${c.reason}`)
        .join(', ')}`
    : null;

  if (partialErrorSummary) {
    logger.warn(`[${config.label}] ${partialErrorSummary}`);
  }

  let ingest: IngestResult | undefined;

  if (!options.dryRun) {
    if (!deps.supabase) {
      throw new Error('Se requiere cliente Supabase para persistir ingesta TOL.');
    }
    ingest = await ingestProducts(deps.supabase, fetched.rawProducts, {
      supermarketSlug: config.supermarketSlug,
      postalCode: options.postalCode,
      externalStoreId: `tol-zone-${config.zone}`,
      productsFetched: fetched.productsFetched,
      forcePrices: options.forcePrices,
      now: deps.now,
      statusOverride: exceededFailureThreshold ? 'error' : 'ok',
      errorMessage: partialErrorSummary,
    });

    logger.log(
      `[${config.label}] Ingesta Supabase (${ingest.status}) -> sync_run=${ingest.syncRunId}, store_zone=${
        ingest.storeZoneId ?? 'n/a'
      }, productos=${ingest.productsUpserted}, precios_insertados=${ingest.pricesInserted}, omitidos_sin_cambios=${ingest.pricesSkippedUnchanged}`,
    );
  } else {
    logger.log(
      `[${config.label}] Modo --dry-run activo: ${fetched.rawProducts.length} productos mapeados (sin escritura en Supabase).`,
    );
  }

  return {
    supermarketSlug: fetched.supermarketSlug,
    postalCode: fetched.postalCode,
    zone: fetched.zone,
    categoriesRequested: fetched.categoriesRequested,
    categoriesFailed: fetched.categoriesFailed,
    categoryFailureRate: fetched.categoryFailureRate,
    pagesFetched: fetched.pagesFetched,
    productsFetched: fetched.productsFetched,
    productsMapped: fetched.rawProducts.length,
    productsDiscarded: fetched.productsDiscarded,
    unrecognizedReferenceFormats: fetched.unrecognizedReferenceFormats,
    dryRun: options.dryRun,
    rawProducts: fetched.rawProducts,
    ingest,
  };
}
