import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  getSupabaseAdminClient,
  isSupabaseAdminConfigured,
  type TypedSupabaseClient,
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
import { parsePromoText } from './lib/promo-parser';
import type { IngestResult, RawSupermarketProduct } from './lib/types';

export type { FetchLike, SleepLike };

const DIA_ORIGIN = 'https://www.dia.es';
const DIA_MENU_URL = `${DIA_ORIGIN}/api/v1/common-aggregator/menu-data`;
const DIA_PLP_BASE_URL = `${DIA_ORIGIN}/api/v1/plp-back/reduced`;
const DEFAULT_POSTAL_CODE = '28010';
const MIN_DELAY_MS = 400;
const MAX_DELAY_MS = 700;
const MAX_RETRY_ATTEMPTS = 3;
const MAX_CATEGORY_FAILURE_RATE = 0.1;

/**
 * Agrupaciones promocionales o estacionales excluidas del recorrido de catálogo
 * para evitar duplicar productos de categorías regulares.
 */
export const EXCLUDED_DIA_CATEGORY_IDS = new Set<string>([
  'L124', // Navidad
  'L128', // Novedades y recomendados
  'L150', // Ofertas
]);

export const DEFAULT_DIA_HEADERS: Record<string, string> = {
  accept: 'application/json',
  'accept-language': 'es,es-ES;q=0.9',
  'x-locale': 'es',
  'x-requested-with': 'XMLHttpRequest',
  referer: `${DIA_ORIGIN}/`,
  'user-agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

export type DiaCliOptions = {
  postalCode: string;
  limitCategories?: number;
  dryRun: boolean;
  forcePrices: boolean;
};

export type DiaMenuCategoryNode = {
  id?: string;
  name?: string;
  link?: string;
  level?: number;
  children?: DiaMenuCategoryNode[];
};

export type DiaMenuResponse = {
  categories?: DiaMenuCategoryNode[];
  offer_category?: DiaMenuCategoryNode;
};

export type DiaLeafCategory = {
  id: string;
  name: string;
  parentName: string;
  link: string;
  categoryPath: string;
};

export type DiaPlpPrices = {
  price?: number | string | null;
  price_per_unit?: number | string | null;
  measure_unit?: string | null;
  strikethrough_price?: number | string | null;
  discount_percentage?: number | string | null;
  is_promo_price?: boolean | null;
  is_club_price?: boolean | null;
};

export type DiaPlpPromotion = {
  code?: number | string | null;
  description?: string | null;
  short_description?: string | null;
  only_club_dia?: boolean | null;
  url?: string | null;
};

export type DiaPlpItem = {
  sku_id?: string | number | null;
  object_id?: string | number | null;
  ean?: string | number | null;
  display_name?: string | null;
  brand?: string | null;
  image?: string | null;
  url?: string | null;
  weight?: number | string | null;
  units_in_stock?: number | null;
  prices?: DiaPlpPrices | null;
  promotions?: DiaPlpPromotion[] | null;
};

export type DiaPlpPagination = {
  page_number?: number;
  page_size?: number;
  total_pages?: number;
};

export type DiaPlpResponse = {
  current_category_url?: string;
  selected_category_id?: string;
  total_items?: number;
  pagination?: DiaPlpPagination;
  plp_items?: DiaPlpItem[];
  seo?: {
    current_category_name?: string;
    title?: string;
  };
};

export type DiaFailedCategory = {
  id: string;
  name: string;
  page: number;
  reason: string;
};

export type DiaFetchResult = {
  postalCode: string;
  categoriesRequested: number;
  categoriesFailed: number;
  categoryFailureRate: number;
  failedCategories: DiaFailedCategory[];
  pagesFetched: number;
  productsFetched: number;
  productsDiscarded: number;
  unrecognizedReferenceFormats: Record<string, number>;
  rawProducts: RawSupermarketProduct[];
};

export type DiaSyncSummary = {
  postalCode: string;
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

function toAbsoluteDiaUrl(pathOrUrl: string | null | undefined): string | null {
  const trimmed = pathOrUrl?.trim();
  if (!trimmed) {
    return null;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return trimmed.startsWith('/') ? `${DIA_ORIGIN}${trimmed}` : `${DIA_ORIGIN}/${trimmed}`;
}

export function randomDiaDelayMs(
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
 * Parsea los argumentos CLI para `workers/sync-dia.ts`.
 * Acepta `--cp=28010`, `--postal-code=28010`, `--limit-categories=N`, `--dry-run`, `--force-prices`.
 */
export function parseDiaCliArgs(argv: string[]): DiaCliOptions {
  let postalCode = DEFAULT_POSTAL_CODE;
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
    limitCategories,
    dryRun,
    forcePrices,
  };
}

/**
 * Extrae las subcategorías hoja (`L2xxx`) del árbol `menu-data` de Dia:
 * - Excluye agrupaciones promocionales (`L124` Navidad, `L128` Novedades, `L150` Ofertas).
 * - Ignora los nodos autorreferenciales `"Todo ..."` donde `child.id === parent.id`.
 * - Deduplica por `id` y aplica `--limit-categories=N` si se indica.
 */
export function extractDiaLeafCategories(
  payload: DiaMenuResponse,
  limit?: number,
): DiaLeafCategory[] {
  const roots = payload.categories ?? [];
  const leaves: DiaLeafCategory[] = [];
  const seen = new Set<string>();

  const visit = (
    node: DiaMenuCategoryNode,
    parentId: string | null,
    trail: string[],
  ): void => {
    const id = node.id?.trim();
    const name = node.name?.trim();
    const link = node.link?.trim();

    if (!id || EXCLUDED_DIA_CATEGORY_IDS.has(id)) {
      return;
    }

    // Ignorar el primer hijo "Todo ..." que repite el ID de su padre
    if (parentId !== null && id === parentId) {
      return;
    }

    const nextTrail = name ? [...trail, name] : trail;
    const validChildren = (node.children ?? []).filter((ch) => {
      const chId = ch.id?.trim();
      return Boolean(chId && chId !== id && !EXCLUDED_DIA_CATEGORY_IDS.has(chId));
    });

    if (validChildren.length > 0) {
      for (const child of validChildren) {
        visit(child, id, nextTrail);
      }
      return;
    }

    if (!link || seen.has(id)) {
      return;
    }

    seen.add(id);
    const parentName = trail[trail.length - 1] ?? name ?? 'Dia';
    leaves.push({
      id,
      name: name ?? id,
      parentName,
      link,
      categoryPath: nextTrail.length > 0 ? nextTrail.join(' > ') : name ?? id,
    });
  };

  for (const root of roots) {
    visit(root, null, []);
  }

  return typeof limit === 'number' ? leaves.slice(0, limit) : leaves;
}

/**
 * Construye la URL paginada del endpoint `plp-back/reduced` de Dia.
 */
export function buildDiaCategoryPageUrl(
  category: Pick<DiaLeafCategory, 'id' | 'link'>,
  page: number,
): string {
  const normalizedLink = category.link.startsWith('/')
    ? category.link
    : `/${category.link}`;
  const encodedId = encodeURIComponent(category.id);
  return `${DIA_PLP_BASE_URL}${normalizedLink}?filters=categories:${encodedId}:es&locale=es&navigation=${encodedId}&page=${page}&seo=`;
}

/**
 * Extrae un código EAN válido (8 a 14 dígitos numéricos) si está presente en el payload o URL de imagen,
 * evitando confundir SKUs internos cortos de Dia (`"50973"`, `"304738P6"`) con un EAN.
 */
export function extractDiaEan(
  ...candidates: Array<string | number | null | undefined>
): string | null {
  for (const candidate of candidates) {
    if (candidate === null || candidate === undefined) {
      continue;
    }
    const text = String(candidate).trim();
    if (/^\d{8,14}$/.test(text)) {
      return text;
    }
    const embedded = /(?:^|[^0-9])(\d{13}|\d{8}|\d{14})(?:[^0-9]|$)/.exec(text);
    if (embedded?.[1]) {
      return embedded[1];
    }
  }
  return null;
}

/**
 * Convierte un elemento `plp_items` de `plp-back/reduced` de Dia al contrato común `RawSupermarketProduct`.
 */
export function toRawDiaProduct(
  item: DiaPlpItem,
  categoryPath: string | null = null,
  postalCode = DEFAULT_POSTAL_CODE,
): RawSupermarketProduct | null {
  const externalId = String(item.sku_id ?? item.object_id ?? '').trim();
  const name = item.display_name?.trim() ?? '';
  const priceRaw = toPositiveNumber(item.prices?.price);

  if (!externalId || !name || priceRaw === null) {
    return null;
  }

  const referencePriceRaw = toPositiveNumber(item.prices?.price_per_unit);
  const referenceFormat = item.prices?.measure_unit?.trim() || null;
  const promotions = Array.isArray(item.promotions) ? item.promotions : [];
  const promoText = promotions
    .map((p) => [p.description, p.short_description].filter(Boolean).join(' '))
    .filter(Boolean)
    .join(' ');
  const parsedPromo = parsePromoText(promoText);

  const isClubPrice =
    Boolean(item.prices?.is_club_price) ||
    promotions.some((p) => p.only_club_dia === true);
  const isPromoPrice = Boolean(item.prices?.is_promo_price);
  const strikethroughPrice = toPositiveNumber(item.prices?.strikethrough_price);

  let effectivePrice = round2(priceRaw);
  let effectiveReferencePrice = referencePriceRaw;
  let loyaltyPrice: number | undefined;
  let promoType: RawSupermarketProduct['promoType'] | undefined;
  let promoMinUnits: number | undefined;

  if (isClubPrice && strikethroughPrice !== null && strikethroughPrice > priceRaw) {
    effectivePrice = round2(strikethroughPrice);
    if (referencePriceRaw !== null) {
      effectiveReferencePrice = round2(
        referencePriceRaw * (strikethroughPrice / priceRaw),
      );
    }
    loyaltyPrice = round2(priceRaw);
    if (parsedPromo) {
      promoType = parsedPromo.promoType;
      promoMinUnits = parsedPromo.promoMinUnits;
    }
  } else if (!isClubPrice) {
    if (parsedPromo) {
      promoType = parsedPromo.promoType;
      promoMinUnits = parsedPromo.promoMinUnits;
    } else if (
      isPromoPrice &&
      strikethroughPrice !== null &&
      strikethroughPrice > priceRaw
    ) {
      promoType = 'pack_discount';
      promoMinUnits = 1;
    }
  } else if (parsedPromo) {
    promoType = parsedPromo.promoType;
    promoMinUnits = parsedPromo.promoMinUnits;
  }

  return {
    supermarketSlug: 'dia',
    externalId,
    ean: extractDiaEan(item.ean, item.image),
    name,
    brand: item.brand?.trim() || null,
    price: effectivePrice,
    referencePrice: effectiveReferencePrice,
    referenceFormat,
    packSizeText: null,
    categoryPath,
    imageUrl: toAbsoluteDiaUrl(item.image),
    productUrl: toAbsoluteDiaUrl(item.url),
    postalCode,
    ...(loyaltyPrice !== undefined ? { loyaltyPrice } : {}),
    ...(promoType !== undefined ? { promoType } : {}),
    ...(promoMinUnits !== undefined ? { promoMinUnits } : {}),
  };
}

function buildDiaRequestHeaders(sessionCookie?: string): Record<string, string> {
  const cookie = sessionCookie?.trim() || process.env.DIA_SESSION_COOKIE?.trim();
  return cookie
    ? { ...DEFAULT_DIA_HEADERS, cookie }
    : { ...DEFAULT_DIA_HEADERS };
}

/**
 * Recorre el árbol de categorías y páginas de Dia, devolviendo `RawSupermarketProduct[]`
 * deduplicados por `externalId`.
 */
export async function fetchDiaProducts(
  options: Pick<DiaCliOptions, 'postalCode' | 'limitCategories'>,
  deps: {
    fetchFn?: FetchLike;
    sleepFn?: SleepLike;
    logger?: Pick<Console, 'log' | 'warn'>;
    randomFn?: () => number;
    sessionCookie?: string;
  } = {},
): Promise<DiaFetchResult> {
  const fetchFn = deps.fetchFn ?? fetch;
  const sleepFn = deps.sleepFn ?? defaultSleep;
  const logger = deps.logger ?? console;
  const randomFn = deps.randomFn ?? Math.random;
  const headers = buildDiaRequestHeaders(deps.sessionCookie);

  const menuRes = await fetchWithRetry(
    DIA_MENU_URL,
    { headers },
    {
      fetchFn,
      sleepFn,
      randomFn,
      logger,
      maxAttempts: MAX_RETRY_ATTEMPTS,
      label: 'Dia menu-data',
    },
  );

  if (!menuRes.ok) {
    throw new Error(
      `Error obteniendo menú de categorías de Dia (HTTP ${menuRes.status})`,
    );
  }

  const menuPayload = (await menuRes.json()) as DiaMenuResponse;
  const leafCategories = extractDiaLeafCategories(
    menuPayload,
    options.limitCategories,
  );

  logger.log(
    `[Dia] CP ${options.postalCode} -> Subcategorías hoja seleccionadas: ${leafCategories.length}${
      options.limitCategories ? ` (límite=${options.limitCategories})` : ''
    }`,
  );

  const rawByExternalId = new Map<string, RawSupermarketProduct>();
  const unrecognizedReferenceFormats: Record<string, number> = {};
  const failedCategories: DiaFailedCategory[] = [];
  let pagesFetched = 0;
  let productsFetched = 0;
  let productsDiscarded = 0;

  for (const leaf of leafCategories) {
    let page = 1;
    let totalPages = 1;
    let categoryItemsRead = 0;
    const seenInCategory = new Set<string>();

    while (page <= totalPages) {
      await sleepFn(randomDiaDelayMs(MIN_DELAY_MS, MAX_DELAY_MS, randomFn));

      const pageUrl = buildDiaCategoryPageUrl(leaf, page);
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
            maxAttempts: MAX_RETRY_ATTEMPTS,
            label: `Dia ${leaf.id} (${leaf.name}) p.${page}`,
          },
        );
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        failedCategories.push({ id: leaf.id, name: leaf.name, page, reason });
        logger.warn(
          `[Dia] Categoría ${leaf.id} (${leaf.name}) p.${page} falló tras ${MAX_RETRY_ATTEMPTS} intentos (${reason}); se omite.`,
        );
        break;
      }

      if (!pageRes.ok) {
        failedCategories.push({
          id: leaf.id,
          name: leaf.name,
          page,
          reason: `HTTP ${pageRes.status}`,
        });
        logger.warn(
          `[Dia] Categoría ${leaf.id} (${leaf.name}) p.${page} devolvió HTTP ${pageRes.status}; se omite.`,
        );
        break;
      }

      let payload: DiaPlpResponse;
      try {
        payload = (await pageRes.json()) as DiaPlpResponse;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        failedCategories.push({
          id: leaf.id,
          name: leaf.name,
          page,
          reason: `JSON inválido: ${reason}`,
        });
        logger.warn(
          `[Dia] Categoría ${leaf.id} (${leaf.name}) p.${page} devolvió JSON inválido; se omite.`,
        );
        break;
      }

      pagesFetched += 1;
      const items = Array.isArray(payload.plp_items) ? payload.plp_items : [];
      if (items.length === 0) {
        break;
      }

      const reportedTotalPages = payload.pagination?.total_pages;
      if (
        typeof reportedTotalPages === 'number' &&
        Number.isInteger(reportedTotalPages) &&
        reportedTotalPages >= 1
      ) {
        totalPages = reportedTotalPages;
      }

      let newInPage = 0;
      productsFetched += items.length;
      categoryItemsRead += items.length;

      for (const item of items) {
        const rawProduct = toRawDiaProduct(
          item,
          leaf.categoryPath,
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

      if (newInPage === 0) {
        break;
      }

      page += 1;
    }

    logger.log(
      `[Dia] Categoría ${leaf.id} (${leaf.categoryPath}): ${categoryItemsRead} productos leídos (${Math.min(page, totalPages)} pág.)`,
    );
  }

  const categoriesFailed = new Set(failedCategories.map((c) => c.id)).size;
  const categoryFailureRate =
    leafCategories.length > 0 ? categoriesFailed / leafCategories.length : 0;

  if (Object.keys(unrecognizedReferenceFormats).length > 0) {
    logger.log(
      `[Dia] Formatos de referencia no estándar detectados: ${JSON.stringify(unrecognizedReferenceFormats)}`,
    );
  }

  return {
    postalCode: options.postalCode,
    categoriesRequested: leafCategories.length,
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
 * Ejecuta la sincronización completa de Dia y delega la persistencia en `workers/lib/ingest.ts`.
 */
export async function runDiaSync(
  options: DiaCliOptions,
  deps: {
    fetchFn?: FetchLike;
    sleepFn?: SleepLike;
    supabase?: TypedSupabaseClient;
    logger?: Pick<Console, 'log' | 'warn'>;
    randomFn?: () => number;
    now?: Date;
    sessionCookie?: string;
  } = {},
): Promise<DiaSyncSummary> {
  const logger = deps.logger ?? console;
  let fetched: DiaFetchResult;
  try {
    fetched = await fetchDiaProducts(options, {
      fetchFn: deps.fetchFn,
      sleepFn: deps.sleepFn,
      logger,
      randomFn: deps.randomFn,
      sessionCookie: deps.sessionCookie,
    });
  } catch (error) {
    if (!options.dryRun) {
      const supabase =
        deps.supabase ??
        (isSupabaseAdminConfigured() ? getSupabaseAdminClient() : undefined);
      if (supabase) {
        try {
          await recordFailedSyncRun(supabase, {
            supermarketSlug: 'dia',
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
    ? `Error parcial Dia: fallaron ${fetched.categoriesFailed}/${fetched.categoriesRequested} categorías (${(
        fetched.categoryFailureRate * 100
      ).toFixed(1)}% > 10%): ${fetched.failedCategories
        .slice(0, 10)
        .map((c) => `${c.id}p${c.page}:${c.reason}`)
        .join(', ')}`
    : null;

  if (partialErrorSummary) {
    logger.warn(`[Dia] ${partialErrorSummary}`);
  }

  let ingest: IngestResult | undefined;

  if (!options.dryRun) {
    const supabase = deps.supabase ?? getSupabaseAdminClient();
    ingest = await ingestProducts(supabase, fetched.rawProducts, {
      supermarketSlug: 'dia',
      postalCode: options.postalCode,
      productsFetched: fetched.productsFetched,
      forcePrices: options.forcePrices,
      now: deps.now,
      statusOverride: exceededFailureThreshold ? 'error' : 'ok',
      errorMessage: partialErrorSummary,
    });

    logger.log(
      `[Dia] Ingesta Supabase (${ingest.status}) -> sync_run=${ingest.syncRunId}, store_zone=${
        ingest.storeZoneId ?? 'n/a'
      }, productos=${ingest.productsUpserted}, precios_insertados=${ingest.pricesInserted}, omitidos_sin_cambios=${ingest.pricesSkippedUnchanged}`,
    );
  } else {
    logger.log(
      `[Dia] Modo --dry-run activo: ${fetched.rawProducts.length} productos mapeados (sin escritura en Supabase).`,
    );
  }

  return {
    postalCode: fetched.postalCode,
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

function loadLocalEnv(): void {
  if (existsSync('.env.local')) {
    process.loadEnvFile?.('.env.local');
  }
}

async function main(): Promise<void> {
  loadLocalEnv();
  const options = parseDiaCliArgs(process.argv.slice(2));
  const summary = await runDiaSync(options);

  if (summary.ingest?.status === 'error') {
    console.error(
      `[Dia] Sync finalizado con error: ${summary.ingest.errorMessage ?? 'desconocido'}`,
    );
    process.exitCode = 1;
  }
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[Dia] Error fatal: ${message}`);
    process.exitCode = 1;
  });
}
