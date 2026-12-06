import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import * as cheerio from 'cheerio';
import {
  extractQuantityAndUnit,
  normalizeUnitType,
} from '../src/lib/normalizer';
import {
  getSupabaseAdminClient,
  isSupabaseAdminConfigured,
  type PromoType,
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

export const AHORRAMAS_ORIGIN = 'https://www.ahorramas.com';
const AHORRAMAS_DW_BASE = `${AHORRAMAS_ORIGIN}/on/demandware.store/Sites-Ahorramas-Site/es`;
const DEFAULT_POSTAL_CODE = '28010';
const PAGE_SIZE = 200;
const MIN_DELAY_MS = 350;
const MAX_DELAY_MS = 650;
const MAX_RETRY_ATTEMPTS = 3;
const MAX_CATEGORY_FAILURE_RATE = 0.1;

/**
 * Raíces del menú principal de Ahorramas excluidas para evitar duplicados
 * promocionales/estacionales o enlaces informativos que no son categorías de catálogo.
 */
export const EXCLUDED_AHORRAMAS_ROOT_IDS = new Set<string>([
  'ofertas',
  'navidad',
  'listas-rapidas',
  'attcliente',
  'corporativa',
  'storelocator',
  'folleto',
  'trabajo',
]);

const GENERIC_BRAND_VALUES = new Set<string>([
  'sin marca',
  'multimarca',
  'generico',
  'genérico',
]);

export const DEFAULT_AHORRAMAS_HEADERS: Record<string, string> = {
  accept:
    'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.7',
  'accept-language': 'es-ES,es;q=0.9',
  'user-agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

export type AhorramasCliOptions = {
  postalCode: string;
  limitCategories?: number;
  dryRun: boolean;
  forcePrices: boolean;
};

export type AhorramasCategory = {
  id: string;
  name: string;
  parentId: string;
  parentName: string;
  categoryPath: string;
};

export type AhorramasStoreInfo = {
  ID?: string | null;
  name?: string | null;
  city?: string | null;
  postalCode?: string | null;
  facilityId?: string | null;
};

export type AhorramasStoresFindResponse = {
  stores?: AhorramasStoreInfo[] | null;
};

export type ParsedAhorramasTile = {
  externalId: string;
  isCitrusAd: boolean;
  product: RawSupermarketProduct;
};

export type ParsedAhorramasGridPage = {
  categoryId: string | null;
  tiles: ParsedAhorramasTile[];
  hasMore: boolean;
  nextMoreUrl: string | null;
};

export type AhorramasSyncSummary = {
  postalCode: string;
  externalStoreId: string | null;
  categoriesTotal: number;
  categoriesProcessed: number;
  categoriesFailed: number;
  productsFetched: number;
  productsDeduplicated: number;
  unrecognizedReferenceFormats: Record<string, number>;
  dryRun: boolean;
  ingest?: IngestResult;
};

/**
 * Parsea los argumentos CLI para `workers/sync-ahorramas.ts`.
 * Acepta `--cp=28010`, `--postal-code=28010`, `--limit-categories=N`, `--dry-run`, `--force-prices`.
 */
export function parseAhorramasCliArgs(argv: string[]): AhorramasCliOptions {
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

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomDelayMs(randomFn: () => number): number {
  return Math.floor(MIN_DELAY_MS + randomFn() * (MAX_DELAY_MS - MIN_DELAY_MS));
}

function absorbResponseCookies(res: Response, jar: Map<string, string>): void {
  const headersWithGetSetCookie = res.headers as Headers & {
    getSetCookie?: () => string[];
  };

  let rawCookies: string[] = [];
  if (typeof headersWithGetSetCookie.getSetCookie === 'function') {
    rawCookies = headersWithGetSetCookie.getSetCookie();
  } else {
    const single = res.headers.get('set-cookie');
    if (single) {
      rawCookies = [single];
    }
  }

  for (const raw of rawCookies) {
    const pair = raw.split(';')[0]?.trim();
    if (!pair) {
      continue;
    }
    const eqIdx = pair.indexOf('=');
    if (eqIdx <= 0) {
      continue;
    }
    const name = pair.slice(0, eqIdx).trim();
    const value = pair.slice(eqIdx + 1).trim();
    if (name) {
      jar.set(name, value);
    }
  }
}

function serializeCookieJar(jar: Map<string, string>): string {
  return Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function parsePositiveNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const normalized =
    typeof value === 'string'
      ? value
          .replace(/\u00a0/g, ' ')
          .replace(/€/g, '')
          .trim()
          .replace(',', '.')
      : value;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function absolutizeAhorramasUrl(rawUrl: string | undefined | null): string | null {
  const trimmed = rawUrl?.trim();
  if (!trimmed || trimmed === 'null' || trimmed === '#') {
    return null;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  if (trimmed.startsWith('/')) {
    return `${AHORRAMAS_ORIGIN}${trimmed}`;
  }
  return `${AHORRAMAS_ORIGIN}/${trimmed}`;
}

function cleanBrandName(rawBrand: string | undefined | null): string | null {
  const trimmed = rawBrand?.replace(/\s+/g, ' ').trim();
  if (!trimmed) {
    return null;
  }
  if (GENERIC_BRAND_VALUES.has(trimmed.toLowerCase())) {
    return null;
  }
  return trimmed;
}

function cleanValidEan(raw: string | undefined | null): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return null;
  }
  return /^\d{8,14}$/.test(trimmed) ? trimmed : null;
}

/**
 * Parsea textos como `"0,99€/LITRO"`, `"16,99€/Kg"` o `"2,00€/KG.PESO ESC"`.
 */
export function parseAhorramasUnitPriceText(text: string | null | undefined): {
  referencePrice: number | null;
  referenceFormat: string | null;
} {
  if (!text) {
    return { referencePrice: null, referenceFormat: null };
  }
  const cleaned = text.replace(/\s+/g, ' ').trim();
  const match = /(\d+(?:[.,]\d+)?)\s*€?\s*\/\s*(.+)$/i.exec(cleaned);
  if (!match) {
    return { referencePrice: null, referenceFormat: null };
  }
  const referencePrice = parsePositiveNumber(match[1]);
  const referenceFormat = match[2]?.trim() || null;
  return { referencePrice, referenceFormat };
}

/**
 * Parsea la fecha final de un rango promocional de Ahorramas:
 * ej. `"(26/11/26 - 06/01/27)"` -> `"2027-01-06T22:59:59.000Z"`.
 */
export function parseAhorramasPromoValidUntil(
  text: string | null | undefined,
): string | null {
  if (!text) {
    return null;
  }
  const matches = Array.from(text.matchAll(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/g));
  if (matches.length === 0) {
    return null;
  }
  const last = matches[matches.length - 1]!;
  const day = Number(last[1]);
  const month = Number(last[2]);
  const rawYear = Number(last[3]);
  const year = rawYear < 100 ? 2000 + rawYear : rawYear;

  if (
    !Number.isInteger(day) ||
    !Number.isInteger(month) ||
    !Number.isInteger(year) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return null;
  }

  const date = new Date(Date.UTC(year, month - 1, day, 22, 59, 59, 0));
  if (
    Number.isNaN(date.getTime()) ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }

  return date.toISOString();
}

/**
 * Extrae las subcategorías de nivel 2 válidas del menú principal HTML de Ahorramas
 * usando siempre el atributo `id` real de SFCC (`cgid`), excluyendo raíces
 * promocionales/estacionales (`ofertas`, `navidad`, etc.) y enlaces `ver_todo_*`.
 */
export function extractAhorramasCategories(
  menuHtml: string,
  limit?: number,
): AhorramasCategory[] {
  const $ = cheerio.load(menuHtml);
  const categories: AhorramasCategory[] = [];
  const seenIds = new Set<string>();

  $('.nav-item.dropdown').each((_, item) => {
    const $item = $(item);
    const $rootLink = $item.children('a.nav-link.dropdown-toggle').first();
    const rootId = $rootLink.attr('id')?.trim() ?? '';
    if (!rootId || EXCLUDED_AHORRAMAS_ROOT_IDS.has(rootId.toLowerCase())) {
      return;
    }

    const rootName =
      $rootLink.find('.menu-category-name').first().text().replace(/\s+/g, ' ').trim() ||
      $rootLink.text().replace(/\s+/g, ' ').trim() ||
      rootId;

    const $l2Anchors = $item
      .children('.dropdown-menu')
      .children('ul.dropdown-menu-list')
      .children('li.dropdown-item')
      .children('a.dropdown-link');

    let addedChildren = 0;

    $l2Anchors.each((__, anchor) => {
      const $anchor = $(anchor);
      const cgid = $anchor.attr('id')?.trim() ?? '';
      if (!cgid || cgid.toLowerCase().startsWith('ver_todo_')) {
        return;
      }

      const dedupeKey = cgid.toLowerCase();
      if (seenIds.has(dedupeKey)) {
        return;
      }
      seenIds.add(dedupeKey);

      const subName = $anchor.text().replace(/\s+/g, ' ').trim() || cgid;
      categories.push({
        id: cgid,
        name: subName,
        parentId: rootId,
        parentName: rootName,
        categoryPath: `${rootName} > ${subName}`,
      });
      addedChildren += 1;
    });

    if (addedChildren === 0 && !seenIds.has(rootId.toLowerCase())) {
      seenIds.add(rootId.toLowerCase());
      categories.push({
        id: rootId,
        name: rootName,
        parentId: rootId,
        parentName: rootName,
        categoryPath: rootName,
      });
    }
  });

  return limit !== undefined ? categories.slice(0, limit) : categories;
}

/**
 * Parsea un fragmento HTML de `Search-UpdateGrid` de Ahorramas con `cheerio`
 * devolviendo los productos normalizables al contrato `RawSupermarketProduct`,
 * el `category-id` oculto confirmado por SFCC y si existe página siguiente.
 */
export function parseAhorramasGridHtml(
  gridHtml: string,
  fallbackCategoryPath: string | null = null,
  postalCode = DEFAULT_POSTAL_CODE,
): ParsedAhorramasGridPage {
  const $ = cheerio.load(gridHtml);
  const categoryId =
    $('input.category-id').first().attr('value')?.trim() || null;
  const nextMoreUrl =
    $('.show-more button.more[data-url]').first().attr('data-url')?.trim() ||
    null;

  const tiles: ParsedAhorramasTile[] = [];

  $('.product[data-pid]').each((_, el) => {
    const $product = $(el);
    const externalId = $product.attr('data-pid')?.trim() ?? '';
    if (!externalId) {
      return;
    }

    const $tile = $product.find('.product-tile').first();
    const isCitrusAd =
      $tile.hasClass('citrusAdPrint') ||
      ($tile.attr('data-citrusad') ?? '').toLowerCase() === 'true';

    const name =
      $product.find('h2.product-name-gtm').first().text().replace(/\s+/g, ' ').trim() ||
      $product.find('a.product-pdp-link').first().attr('data-creative')?.replace(/\s+/g, ' ').trim() ||
      $product.find('img.tile-image').first().attr('alt')?.replace(/\s+/g, ' ').trim() ||
      '';

    if (!name) {
      return;
    }

    const salesPrice =
      parsePositiveNumber(
        $product.find('.price .sales .value').first().attr('content'),
      ) ??
      parsePositiveNumber(
        $product.find('.add-to-cart').first().attr('data-price'),
      ) ??
      parsePositiveNumber(
        $product.find('.price .sales').first().text(),
      );

    if (salesPrice === null) {
      return;
    }

    const strikethroughPrice = parsePositiveNumber(
      $product
        .find('.price del .strike-through .value')
        .first()
        .attr('content'),
    );

    const rawBrand =
      $tile.attr('data-brand') ??
      $product.find('h2.product-name-gtm').first().attr('data-brand');
    const brand = cleanBrandName(rawBrand);

    const unitPriceText = $product
      .find('.unit-price-per-unit.grey')
      .first()
      .text();
    const { referencePrice, referenceFormat } =
      parseAhorramasUnitPriceText(unitPriceText);

    // En productos frescos a granel sin cantidad en el nombre (ej. "Tomate rojo rama" 2,19 € / 2,19 €/Kg),
    // inferir 1 unidad base para poblar net_quantity y base_quantity.
    let packSizeText: string | null = null;
    if (!extractQuantityAndUnit(name) && referencePrice !== null) {
      const directUnit = normalizeUnitType(referenceFormat);
      if (directUnit && Math.abs(salesPrice - referencePrice) <= 0.02) {
        packSizeText = `1 ${directUnit}`;
      }
    }

    const tileCategories = [
      $tile.attr('data-category1')?.trim(),
      $tile.attr('data-category2')?.trim(),
      $tile.attr('data-category3')?.trim(),
    ].filter((c): c is string => Boolean(c && c.toLowerCase() !== 'marcas'));

    const categoryPath =
      tileCategories.length > 0
        ? tileCategories.join(' > ')
        : fallbackCategoryPath;

    const imageUrl = absolutizeAhorramasUrl(
      $product.find('img.tile-image').first().attr('src') ??
        $product.find('img.tile-image').first().attr('data-src'),
    );

    const rawProductHref = $product
      .find('a.product-pdp-link')
      .first()
      .attr('href');
    const productUrl = absolutizeAhorramasUrl(
      rawProductHref ? rawProductHref.split('?')[0] : null,
    );

    const ean = cleanValidEan(
      $product.attr('data-ean') ??
        $tile.attr('data-ean') ??
        $product.attr('data-gtin') ??
        null,
    );

    const promoLabelText = $product
      .find('.tile-promotions .promo-info-label')
      .first()
      .text()
      .replace(/\s+/g, ' ')
      .trim();
    const promoDateRangeText = $product
      .find('.tile-promotions .promo-date-range')
      .first()
      .text()
      .replace(/\s+/g, ' ')
      .trim();

    let promoType: PromoType | undefined;
    let promoMinUnits: number | undefined;
    const parsedPromo = parsePromoText(promoLabelText);

    if (parsedPromo) {
      promoType = parsedPromo.promoType;
      promoMinUnits = parsedPromo.promoMinUnits;
    } else if (
      (strikethroughPrice !== null && strikethroughPrice > salesPrice) ||
      /bajada\s+de\s+precio/i.test(promoLabelText)
    ) {
      promoType = 'pack_discount';
      promoMinUnits = 1;
    } else if (/compra\s+2\s+unidades\s+y\s+paga\s+1/i.test(promoLabelText)) {
      promoType = 'pack_discount';
      promoMinUnits = 2;
    }

    const validUntil = parseAhorramasPromoValidUntil(
      promoDateRangeText || promoLabelText,
    );

    tiles.push({
      externalId,
      isCitrusAd,
      product: {
        supermarketSlug: 'ahorramas',
        externalId,
        ean,
        name,
        brand,
        price: salesPrice,
        referencePrice,
        referenceFormat,
        packSizeText,
        categoryPath,
        imageUrl,
        productUrl,
        postalCode,
        ...(promoType !== undefined ? { promoType } : {}),
        ...(promoMinUnits !== undefined ? { promoMinUnits } : {}),
        ...(validUntil ? { validUntil } : {}),
      },
    });
  });

  return {
    categoryId,
    tiles,
    hasMore: Boolean(nextMoreUrl),
    nextMoreUrl,
  };
}

/**
 * Inicializa la sesión SFCC en Ahorramas descargando la portada (cookies + menú)
 * y fijando el código postal vía `Stores-Find?postalCode=...`.
 */
export async function initAhorramasSession(
  postalCode: string,
  deps: {
    fetchFn?: FetchLike;
    sleepFn?: SleepLike;
    logger?: Pick<Console, 'log' | 'warn'>;
    randomFn?: () => number;
  } = {},
): Promise<{
  cookieJar: Map<string, string>;
  menuHtml: string;
  externalStoreId: string | null;
}> {
  const fetchFn = deps.fetchFn ?? fetch;
  const sleepFn = deps.sleepFn ?? defaultSleep;
  const logger = deps.logger ?? console;
  const randomFn = deps.randomFn ?? Math.random;
  const cookieJar = new Map<string, string>();

  const homeRes = await fetchWithRetry(
    `${AHORRAMAS_ORIGIN}/`,
    { headers: DEFAULT_AHORRAMAS_HEADERS },
    {
      fetchFn,
      sleepFn,
      randomFn,
      logger,
      maxAttempts: MAX_RETRY_ATTEMPTS,
      label: 'Ahorramas portada y menú',
    },
  );

  if (!homeRes.ok) {
    throw new Error(
      `Error cargando portada/menú de Ahorramas (HTTP ${homeRes.status})`,
    );
  }

  absorbResponseCookies(homeRes, cookieJar);
  const menuHtml = await homeRes.text();

  const storeUrl = `${AHORRAMAS_DW_BASE}/Stores-Find?postalCode=${encodeURIComponent(
    postalCode,
  )}&update=true&showMap=false`;

  let externalStoreId: string | null = null;
  try {
    const storeRes = await fetchWithRetry(
      storeUrl,
      {
        headers: {
          ...DEFAULT_AHORRAMAS_HEADERS,
          accept: 'application/json, text/javascript, */*; q=0.01',
          'x-requested-with': 'XMLHttpRequest',
          referer: `${AHORRAMAS_ORIGIN}/`,
          ...(cookieJar.size > 0
            ? { cookie: serializeCookieJar(cookieJar) }
            : {}),
        },
      },
      {
        fetchFn,
        sleepFn,
        randomFn,
        logger,
        maxAttempts: MAX_RETRY_ATTEMPTS,
        label: `Ahorramas Stores-Find (${postalCode})`,
      },
    );

    if (storeRes.ok) {
      absorbResponseCookies(storeRes, cookieJar);
      const storePayload = (await storeRes.json()) as AhorramasStoresFindResponse;
      const firstStore = storePayload.stores?.[0];
      const storeCode =
        firstStore?.facilityId?.trim() || firstStore?.ID?.trim() || null;
      if (storeCode) {
        externalStoreId = `ahorramas:${storeCode}`;
      }
    } else {
      logger.warn(
        `[Ahorramas] Stores-Find para CP ${postalCode} devolvió HTTP ${storeRes.status}; se continúa con la sesión base.`,
      );
    }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(
      `[Ahorramas] Aviso fijando CP ${postalCode} en Stores-Find: ${message}`,
    );
  }

  return { cookieJar, menuHtml, externalStoreId };
}

/**
 * Recorre las subcategorías L2 de Ahorramas paginando `Search-UpdateGrid` (`sz=200`)
 * con jitter respetuoso y deduplicación por `externalId` (`data-pid`).
 */
export async function fetchAhorramasProducts(
  options: Pick<AhorramasCliOptions, 'postalCode' | 'limitCategories'>,
  deps: {
    fetchFn?: FetchLike;
    sleepFn?: SleepLike;
    logger?: Pick<Console, 'log' | 'warn'>;
    randomFn?: () => number;
  } = {},
): Promise<{
  externalStoreId: string | null;
  categoriesTotal: number;
  categoriesProcessed: number;
  categoriesFailed: number;
  failedCategoryLabels: string[];
  productsFetched: number;
  products: RawSupermarketProduct[];
}> {
  const fetchFn = deps.fetchFn ?? fetch;
  const sleepFn = deps.sleepFn ?? defaultSleep;
  const logger = deps.logger ?? console;
  const randomFn = deps.randomFn ?? Math.random;

  const { cookieJar, menuHtml, externalStoreId } = await initAhorramasSession(
    options.postalCode,
    { fetchFn, sleepFn, logger, randomFn },
  );

  const categories = extractAhorramasCategories(
    menuHtml,
    options.limitCategories,
  );

  if (categories.length === 0) {
    throw new Error(
      'No se encontraron categorías válidas en el menú HTML de Ahorramas.',
    );
  }

  const dedupedBySku = new Map<
    string,
    { isCitrusAd: boolean; product: RawSupermarketProduct }
  >();
  let productsFetched = 0;
  let categoriesProcessed = 0;
  const failedCategoryLabels: string[] = [];

  for (let i = 0; i < categories.length; i += 1) {
    const cat = categories[i]!;
    if (i > 0) {
      await sleepFn(randomDelayMs(randomFn));
    }

    try {
      let start = 0;
      const seenInCategory = new Set<string>();
      const maxPagesPerCategory = 25;

      for (let pageIdx = 0; pageIdx < maxPagesPerCategory; pageIdx += 1) {
        if (pageIdx > 0) {
          await sleepFn(randomDelayMs(randomFn));
        }

        const gridUrl = `${AHORRAMAS_DW_BASE}/Search-UpdateGrid?cgid=${encodeURIComponent(
          cat.id,
        )}&pmin=0.01&start=${start}&sz=${PAGE_SIZE}`;

        const res = await fetchWithRetry(
          gridUrl,
          {
            headers: {
              ...DEFAULT_AHORRAMAS_HEADERS,
              'x-requested-with': 'XMLHttpRequest',
              referer: `${AHORRAMAS_ORIGIN}/`,
              ...(cookieJar.size > 0
                ? { cookie: serializeCookieJar(cookieJar) }
                : {}),
            },
          },
          {
            fetchFn,
            sleepFn,
            randomFn,
            logger,
            maxAttempts: MAX_RETRY_ATTEMPTS,
            label: `Ahorramas categoría ${cat.id} (start=${start})`,
          },
        );

        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }

        absorbResponseCookies(res, cookieJar);
        const gridHtml = await res.text();
        const parsed = parseAhorramasGridHtml(
          gridHtml,
          cat.categoryPath,
          options.postalCode,
        );

        // Salvaguarda SFCC: si un cgid no es reconocido, SFCC omite category-id y devuelve el catálogo global.
        if (
          parsed.categoryId &&
          parsed.categoryId.toLowerCase() !== cat.id.toLowerCase()
        ) {
          logger.warn(
            `[Ahorramas] Categoría "${cat.id}" devolvió category-id="${parsed.categoryId}" inesperado; se omite para evitar volcado sin filtro.`,
          );
          break;
        }
        if (
          pageIdx === 0 &&
          !parsed.categoryId &&
          parsed.tiles.length >= PAGE_SIZE
        ) {
          logger.warn(
            `[Ahorramas] Categoría "${cat.id}" sin input.category-id y con ${parsed.tiles.length} resultados genéricos; se omite.`,
          );
          break;
        }

        if (parsed.tiles.length === 0) {
          break;
        }

        let newInCategory = 0;
        for (const tile of parsed.tiles) {
          productsFetched += 1;
          if (!seenInCategory.has(tile.externalId)) {
            seenInCategory.add(tile.externalId);
            newInCategory += 1;
          }

          const existing = dedupedBySku.get(tile.externalId);
          if (!existing || (existing.isCitrusAd && !tile.isCitrusAd)) {
            dedupedBySku.set(tile.externalId, {
              isCitrusAd: tile.isCitrusAd,
              product: tile.product,
            });
          }
        }

        if (!parsed.hasMore || newInCategory === 0) {
          break;
        }

        start += PAGE_SIZE;
      }

      categoriesProcessed += 1;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      failedCategoryLabels.push(`${cat.id} (${message})`);
      logger.warn(
        `[Ahorramas] Error descargando categoría ${cat.id} (${cat.categoryPath}): ${message}`,
      );
    }
  }

  return {
    externalStoreId,
    categoriesTotal: categories.length,
    categoriesProcessed,
    categoriesFailed: failedCategoryLabels.length,
    failedCategoryLabels,
    productsFetched,
    products: Array.from(dedupedBySku.values()).map((entry) => entry.product),
  };
}

/**
 * Ejecuta la sincronización completa de Ahorramas y persiste exclusivamente
 * a través del pipeline común `workers/lib/ingest.ts`.
 */
export async function runAhorramasSync(
  options: AhorramasCliOptions,
  deps: {
    fetchFn?: FetchLike;
    sleepFn?: SleepLike;
    supabase?: TypedSupabaseClient;
    logger?: Pick<Console, 'log' | 'warn'>;
    randomFn?: () => number;
    now?: Date;
  } = {},
): Promise<AhorramasSyncSummary> {
  const logger = deps.logger ?? console;
  const supabase = options.dryRun
    ? undefined
    : deps.supabase ??
      (isSupabaseAdminConfigured() ? getSupabaseAdminClient() : undefined);

  if (!options.dryRun && !supabase) {
    throw new Error(
      'Faltan credenciales de administración de Supabase (NEXT_PUBLIC_SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY).',
    );
  }

  let fetched: Awaited<ReturnType<typeof fetchAhorramasProducts>>;
  try {
    fetched = await fetchAhorramasProducts(options, {
      fetchFn: deps.fetchFn,
      sleepFn: deps.sleepFn,
      logger,
      randomFn: deps.randomFn,
    });
  } catch (error: unknown) {
    if (!options.dryRun && supabase) {
      try {
        await recordFailedSyncRun(supabase, {
          supermarketSlug: 'ahorramas',
          postalCode: options.postalCode,
          errorMessage: error instanceof Error ? error.message : String(error),
          now: deps.now,
        });
      } catch {
        // No enmascarar el error original si falla la auditoría.
      }
    }
    throw error;
  }

  const unrecognizedReferenceFormats: Record<string, number> = {};
  for (const raw of fetched.products) {
    const normalized = normalizeRawProduct(raw);
    if (normalized?.unrecognizedReferenceFormat) {
      const fmt = normalized.unrecognizedReferenceFormat;
      unrecognizedReferenceFormats[fmt] =
        (unrecognizedReferenceFormats[fmt] ?? 0) + 1;
    }
  }

  const failureRate =
    fetched.categoriesTotal > 0
      ? fetched.categoriesFailed / fetched.categoriesTotal
      : 0;
  const tooManyFailures = failureRate > MAX_CATEGORY_FAILURE_RATE;
  const partialErrorMessage = tooManyFailures
    ? `Tasa de fallo de categorías Ahorramas superior al 10%: ${fetched.categoriesFailed}/${fetched.categoriesTotal} fallidas (${fetched.failedCategoryLabels.slice(0, 5).join(', ')}).`
    : null;

  logger.log(
    `[Ahorramas] CP=${options.postalCode} tienda=${fetched.externalStoreId ?? 'n/a'} categorias=${fetched.categoriesProcessed}/${fetched.categoriesTotal} fallidas=${fetched.categoriesFailed} leidos=${fetched.productsFetched} unicos=${fetched.products.length}`,
  );

  if (Object.keys(unrecognizedReferenceFormats).length > 0) {
    logger.log(
      `[Ahorramas] Formatos de referencia no estándar detectados: ${JSON.stringify(unrecognizedReferenceFormats)}`,
    );
  }

  if (options.dryRun) {
    return {
      postalCode: options.postalCode,
      externalStoreId: fetched.externalStoreId,
      categoriesTotal: fetched.categoriesTotal,
      categoriesProcessed: fetched.categoriesProcessed,
      categoriesFailed: fetched.categoriesFailed,
      productsFetched: fetched.productsFetched,
      productsDeduplicated: fetched.products.length,
      unrecognizedReferenceFormats,
      dryRun: true,
    };
  }

  const ingest = await ingestProducts(supabase!, fetched.products, {
    supermarketSlug: 'ahorramas',
    postalCode: options.postalCode,
    externalStoreId: fetched.externalStoreId,
    productsFetched: fetched.productsFetched,
    forcePrices: options.forcePrices,
    now: deps.now,
    statusOverride: tooManyFailures ? 'error' : 'ok',
    errorMessage: partialErrorMessage,
  });

  logger.log(
    `[Ahorramas] Ingesta finalizada: status=${ingest.status} upserted=${ingest.productsUpserted} precios_insertados=${ingest.pricesInserted} omitidos_sin_cambios=${ingest.pricesSkippedUnchanged}`,
  );

  return {
    postalCode: options.postalCode,
    externalStoreId: fetched.externalStoreId,
    categoriesTotal: fetched.categoriesTotal,
    categoriesProcessed: fetched.categoriesProcessed,
    categoriesFailed: fetched.categoriesFailed,
    productsFetched: fetched.productsFetched,
    productsDeduplicated: fetched.products.length,
    unrecognizedReferenceFormats,
    dryRun: false,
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
  const options = parseAhorramasCliArgs(process.argv.slice(2));
  const summary = await runAhorramasSync(options);

  if (summary.ingest?.status === 'error') {
    console.error(
      `[Ahorramas] Sync finalizado con error: ${summary.ingest.errorMessage ?? 'desconocido'}`,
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
    console.error(`[Ahorramas] Error fatal: ${message}`);
    process.exitCode = 1;
  });
}
