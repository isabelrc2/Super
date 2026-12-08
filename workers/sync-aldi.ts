import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import * as cheerio from 'cheerio';
import { stripAccents } from '../src/lib/normalizer';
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

export const ALDI_ORIGIN = 'https://www.aldi.es';
const DEFAULT_POSTAL_CODE = '28010';
const MIN_DELAY_MS = 350;
const MAX_DELAY_MS = 650;
const MAX_RETRY_ATTEMPTS = 3;
const MAX_CATEGORY_FAILURE_RATE = 0.1;

/**
 * Raíces y claves de categoría de Aldi excluidas por ser bazar, juguetes,
 * campañas de marca duplicadas o estacionales no alimentarias.
 */
export const EXCLUDED_ALDI_CATEGORY_KEYS = new Set<string>([
  'juguetes',
  'bazar',
  'marcas',
  'verano',
]);

const EXCLUDED_ALDI_LVL0_NAMES = new Set<string>(['juguetes', 'bazar']);

const ANTI_BOT_HTML_MARKERS = [
  'cf-turnstile',
  'challenge-platform',
  'edge.captcha-sdk.awswaf.com',
  'g-recaptcha',
  'hcaptcha',
  'geo.captcha-delivery.com',
  'datadome',
];

export const DEFAULT_ALDI_HEADERS: Record<string, string> = {
  accept:
    'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.7',
  'accept-language': 'es-ES,es;q=0.9',
  'user-agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

export class AldiAntiBotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AldiAntiBotError';
  }
}

export type AldiCliOptions = {
  postalCode: string;
  limitCategories?: number;
  skipOffers: boolean;
  onlyOffers: boolean;
  dryRun: boolean;
  forcePrices: boolean;
};

export interface AldiCategoryChild {
  categoryKey?: string | null;
  navigationTitle?: string | null;
  title?: string | null;
  reference?: {
    type?: string | null;
    path?: string | null;
  } | null;
}

export interface AldiBasePriceEntry {
  basePriceValue?: number | string | null;
  basePriceScale?: string | null;
}

export interface AldiPriceInfo {
  priceValue?: number | string | null;
  strikePrice?: {
    strikePriceValue?: number | string | null;
  } | null;
  basePrice?: AldiBasePriceEntry[] | null;
  priceTagLabels?: {
    promoText1?: string | null;
    promoText2?: string | null;
  } | null;
  validFrom?: number | null;
  validUntil?: number | null;
  validFromLocalDate?: string | null;
  validUntilLocalDate?: string | null;
}

export interface AldiAlgoliaHit {
  objectID?: string | number | null;
  name?: string | null;
  brandName?: string | null;
  salesUnit?: string | null;
  productSlug?: string | null;
  isAvailable?: boolean | null;
  isRecall?: boolean | null;
  isComingSoon?: boolean | null;
  mainCategoryID?: string | null;
  categoryIDs?: string[] | null;
  hierarchicalCategories?: {
    lvl0?: string[] | null;
    lvl1?: string[] | null;
    lvl2?: string[] | null;
  } | null;
  currentPrice?: AldiPriceInfo | null;
  promotionPrices?: AldiPriceInfo[] | null;
  assets?: Array<{
    type?: string | null;
    url?: string | null;
  }> | null;
}

export interface ParsedAldiNextData {
  apiEntries: Array<[string, { req?: Record<string, unknown>; res?: unknown }]>;
  algoliaHits: AldiAlgoliaHit[];
}

export interface AldiSyncSummary {
  postalCode: string;
  region: 'pen' | 'bal' | 'can';
  externalStoreId: string;
  categoriesVisited: number;
  categoriesFailed: number;
  catalogProductsFetched: number;
  offerProductsFetched: number;
  productsDeduplicated: number;
  unrecognizedReferenceFormats: Record<string, number>;
  dryRun: boolean;
  ingest?: IngestResult;
}

/**
 * Parsea los argumentos CLI para `workers/sync-aldi.ts`.
 */
export function parseAldiCliArgs(argv: string[]): AldiCliOptions {
  let postalCode = DEFAULT_POSTAL_CODE;
  let limitCategories: number | undefined;
  let skipOffers = false;
  let onlyOffers = false;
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
    if (arg === '--skip-offers') {
      skipOffers = true;
      continue;
    }
    if (arg === '--only-offers') {
      onlyOffers = true;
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
    skipOffers,
    onlyOffers,
    dryRun,
    forcePrices,
  };
}

export function resolveAldiRegion(postalCode: string): 'pen' | 'bal' | 'can' {
  const prefix = postalCode.slice(0, 2);
  if (prefix === '07') {
    return 'bal';
  }
  if (prefix === '35' || prefix === '38') {
    return 'can';
  }
  return 'pen';
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomDelayMs(): number {
  return Math.round(
    MIN_DELAY_MS + Math.random() * (MAX_DELAY_MS - MIN_DELAY_MS),
  );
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

export function cleanAldiBrandName(
  rawBrand: string | null | undefined,
): string | null {
  if (!rawBrand) {
    return null;
  }
  const cleaned = rawBrand
    .replace(/[®™©]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || null;
}

export function cleanAldiSalesUnit(
  rawUnit: string | null | undefined,
): string | null {
  if (!rawUnit) {
    return null;
  }
  const cleaned = rawUnit.replace(/\s+/g, ' ').trim();
  if (!cleaned) {
    return null;
  }
  if (/^(?:aprox\.?\s*\/?\s*)?unidad$/i.test(cleaned)) {
    return '1 ud';
  }
  return cleaned;
}

function buildAldiDisplayName(
  rawName: string,
  cleanBrand: string | null,
): string {
  const baseName = rawName.replace(/\s+/g, ' ').trim();
  if (!cleanBrand) {
    return baseName;
  }
  const normalizedBrand = stripAccents(cleanBrand.toLowerCase()).trim();
  if (
    !normalizedBrand ||
    normalizedBrand === 'bio' ||
    normalizedBrand === 'special'
  ) {
    return baseName;
  }
  const normalizedName = stripAccents(baseName.toLowerCase());
  if (normalizedName.includes(normalizedBrand)) {
    return baseName;
  }
  return `${baseName} ${cleanBrand}`;
}

export function detectAldiAntiBotChallenge(
  status: number,
  html: string,
  url: string,
): void {
  if (status === 403 || status === 429 || status === 503) {
    throw new AldiAntiBotError(
      `Bloqueo o límite anti-bot detectado en Aldi (${url}, HTTP ${status}); se detiene sin evadir controles.`,
    );
  }
  const lower = html.toLowerCase();
  for (const marker of ANTI_BOT_HTML_MARKERS) {
    if (lower.includes(marker)) {
      throw new AldiAntiBotError(
        `Reto anti-bot/CAPTCHA ("${marker}") detectado en Aldi (${url}); se detiene sin intentar evadirlo.`,
      );
    }
  }
}

/**
 * Extrae `apiData` y los `hits` de `algoliaState` del bloque `<script id="__NEXT_DATA__">`.
 */
export function parseAldiNextData(html: string): ParsedAldiNextData {
  const $ = cheerio.load(html);
  const rawNextData = $('#__NEXT_DATA__').text().trim();
  if (!rawNextData) {
    throw new Error(
      'No se encontró el bloque #__NEXT_DATA__ en la página de Aldi.',
    );
  }

  const parsed = JSON.parse(rawNextData) as {
    props?: {
      pageProps?: {
        apiData?: unknown;
        algoliaState?: {
          initialResults?: Record<
            string,
            { results?: Array<{ hits?: AldiAlgoliaHit[] }> }
          >;
        };
      };
    };
  };

  const pageProps = parsed.props?.pageProps;
  let rawApiEntries: unknown = pageProps?.apiData;
  if (typeof rawApiEntries === 'string') {
    rawApiEntries = JSON.parse(rawApiEntries);
  }

  const apiEntries: Array<
    [string, { req?: Record<string, unknown>; res?: unknown }]
  > = [];
  if (Array.isArray(rawApiEntries)) {
    for (const entry of rawApiEntries) {
      if (
        Array.isArray(entry) &&
        typeof entry[0] === 'string' &&
        entry[1] &&
        typeof entry[1] === 'object'
      ) {
        apiEntries.push([
          entry[0],
          entry[1] as { req?: Record<string, unknown>; res?: unknown },
        ]);
      }
    }
  }

  const algoliaHits: AldiAlgoliaHit[] = [];
  const initialResults = pageProps?.algoliaState?.initialResults;
  if (initialResults && typeof initialResults === 'object') {
    for (const bucket of Object.values(initialResults)) {
      for (const result of bucket?.results ?? []) {
        for (const hit of result?.hits ?? []) {
          if (hit && typeof hit === 'object') {
            algoliaHits.push(hit);
          }
        }
      }
    }
  }

  return { apiEntries, algoliaHits };
}

function isExcludedCategoryPath(categoryPath: string): boolean {
  const segments = categoryPath
    .toLowerCase()
    .replace(/^\/+|\/+$/g, '')
    .split('/');
  return segments.some((seg) => EXCLUDED_ALDI_CATEGORY_KEYS.has(seg));
}

/**
 * Extrae rutas de subcategorías (`/productos/...`) desde `PRODUCT_MGNL_CATEGORY_CHILDREN_GET`,
 * omitiendo raíces excluidas (`juguetes`, `bazar`, `marcas`, `verano`).
 */
export function extractAldiCategoryPaths(
  nextData: ParsedAldiNextData,
): string[] {
  const paths: string[] = [];
  const seen = new Set<string>();

  for (const [key, payload] of nextData.apiEntries) {
    if (key !== 'PRODUCT_MGNL_CATEGORY_CHILDREN_GET') {
      continue;
    }
    const parentPath =
      typeof payload.req?.categoryPath === 'string'
        ? payload.req.categoryPath.replace(/\/+$/, '')
        : '/productos';
    const children = Array.isArray(payload.res)
      ? (payload.res as AldiCategoryChild[])
      : [];

    for (const child of children) {
      const rawPath =
        child.reference?.path?.trim() ||
        (child.categoryKey?.trim()
          ? `${parentPath}/${child.categoryKey.trim()}`
          : null);
      if (!rawPath) {
        continue;
      }
      const normalizedPath = rawPath.startsWith('/')
        ? rawPath.replace(/\.html$/i, '')
        : `/${rawPath.replace(/\.html$/i, '')}`;
      if (!normalizedPath.startsWith('/productos/')) {
        continue;
      }
      if (isExcludedCategoryPath(normalizedPath)) {
        continue;
      }
      if (!seen.has(normalizedPath)) {
        seen.add(normalizedPath);
        paths.push(normalizedPath);
      }
    }
  }

  return paths;
}

/**
 * Extrae el mapa de ofertas semanales desde `OFFER_GET -> res.algoliaDataMap`.
 */
export function extractAldiOffersHits(
  nextData: ParsedAldiNextData,
): AldiAlgoliaHit[] {
  const hits: AldiAlgoliaHit[] = [];

  for (const [key, payload] of nextData.apiEntries) {
    if (key !== 'OFFER_GET') {
      continue;
    }
    const resObj = payload.res as
      | { algoliaDataMap?: Record<string, AldiAlgoliaHit> }
      | undefined;
    const dataMap = resObj?.algoliaDataMap;
    if (dataMap && typeof dataMap === 'object') {
      for (const hit of Object.values(dataMap)) {
        if (hit && typeof hit === 'object') {
          hits.push(hit);
        }
      }
    }
  }

  return hits;
}

function isSupermarketOfferHit(hit: AldiAlgoliaHit): boolean {
  const lvl0 = hit.hierarchicalCategories?.lvl0 ?? [];
  if (lvl0.length === 0) {
    return false;
  }
  return !lvl0.some((cat) =>
    EXCLUDED_ALDI_LVL0_NAMES.has(stripAccents(cat.trim().toLowerCase())),
  );
}

function resolveOfferValidity(
  hit: AldiAlgoliaHit,
): { validFromMs: number | null; validUntilIso: string | null } {
  const price = hit.currentPrice;
  const promo = hit.promotionPrices?.[0];

  const validFromSec = price?.validFrom ?? promo?.validFrom ?? null;
  let validFromMs: number | null =
    typeof validFromSec === 'number' && Number.isFinite(validFromSec)
      ? validFromSec * 1000
      : null;
  if (validFromMs === null && promo?.validFromLocalDate) {
    const parsed = Date.parse(`${promo.validFromLocalDate}T00:00:00.000Z`);
    if (Number.isFinite(parsed)) {
      validFromMs = parsed;
    }
  }

  const validUntilSec = price?.validUntil ?? promo?.validUntil ?? null;
  let validUntilIso: string | null = null;
  if (typeof validUntilSec === 'number' && Number.isFinite(validUntilSec)) {
    validUntilIso = new Date(validUntilSec * 1000).toISOString();
  } else if (promo?.validUntilLocalDate) {
    const candidate = `${promo.validUntilLocalDate}T22:59:59.000Z`;
    if (Number.isFinite(Date.parse(candidate))) {
      validUntilIso = candidate;
    }
  }

  return { validFromMs, validUntilIso };
}

/**
 * Convierte un hit de Algolia de Aldi al contrato común `RawSupermarketProduct`.
 * - En modo `'web_catalog'`, `validUntil` se mantiene en `null` (surtido permanente).
 * - En modo `'weekly_offer'`, exige categoría de supermercado y vigencia activa (`validFrom <= now <= validUntil`).
 */
export function mapAldiHitToRawProduct(
  hit: AldiAlgoliaHit,
  params: {
    postalCode: string;
    mode: 'web_catalog' | 'weekly_offer';
    now?: Date;
  },
): RawSupermarketProduct | null {
  const now = params.now ?? new Date();
  const nowMs = now.getTime();

  const externalId =
    hit.objectID !== null && hit.objectID !== undefined
      ? String(hit.objectID).trim()
      : '';
  const baseName = hit.name?.trim() ?? '';
  if (!externalId || !baseName) {
    return null;
  }

  if (hit.isAvailable === false || hit.isRecall === true || hit.isComingSoon === true) {
    return null;
  }

  const priceValue = toPositiveFinite(hit.currentPrice?.priceValue);
  if (priceValue === null) {
    return null;
  }

  let validUntil: string | null = null;
  let promoType: PromoType | null = null;
  let promoMinUnits: number | null = null;

  if (params.mode === 'weekly_offer') {
    if (!isSupermarketOfferHit(hit)) {
      return null;
    }
    const { validFromMs, validUntilIso } = resolveOfferValidity(hit);
    if (validFromMs !== null && validFromMs > nowMs) {
      return null;
    }
    if (!validUntilIso || Date.parse(validUntilIso) < nowMs) {
      return null;
    }
    validUntil = validUntilIso;

    const strikePrice = toPositiveFinite(
      hit.currentPrice?.strikePrice?.strikePriceValue,
    );
    const promoLabel =
      hit.currentPrice?.priceTagLabels?.promoText1?.trim() ||
      hit.currentPrice?.priceTagLabels?.promoText2?.trim() ||
      null;
    if (promoLabel) {
      const parsedPromo = parsePromoText(promoLabel);
      if (parsedPromo && parsedPromo.promoType !== 'none') {
        promoType = parsedPromo.promoType;
        promoMinUnits = parsedPromo.promoMinUnits;
      } else if (strikePrice !== null && strikePrice > priceValue) {
        promoType = 'pack_discount';
        promoMinUnits = 1;
      }
    } else if (strikePrice !== null && strikePrice > priceValue) {
      promoType = 'pack_discount';
      promoMinUnits = 1;
    }
  }

  const cleanBrand = cleanAldiBrandName(hit.brandName);
  const displayName = buildAldiDisplayName(baseName, cleanBrand);

  const primaryBasePrice = hit.currentPrice?.basePrice?.[0];
  const referencePrice = toPositiveFinite(primaryBasePrice?.basePriceValue);
  const referenceFormat = primaryBasePrice?.basePriceScale?.trim() || null;

  const categoryPath =
    hit.hierarchicalCategories?.lvl2?.[0]?.trim() ||
    hit.hierarchicalCategories?.lvl1?.[0]?.trim() ||
    hit.hierarchicalCategories?.lvl0?.[0]?.trim() ||
    null;

  const primaryImage =
    hit.assets?.find((a) => a.type === 'primary' && a.url)?.url?.trim() ||
    hit.assets?.find((a) => a.url)?.url?.trim() ||
    null;

  const productUrl = hit.productSlug?.trim()
    ? `${ALDI_ORIGIN}/producto/${hit.productSlug.trim().replace(/\.html$/i, '')}.html`
    : null;

  return {
    supermarketSlug: 'aldi',
    externalId,
    ean: null,
    name: displayName,
    brand: cleanBrand,
    price: priceValue,
    referencePrice,
    referenceFormat,
    packSizeText: cleanAldiSalesUnit(hit.salesUnit),
    categoryPath,
    imageUrl: primaryImage,
    productUrl,
    postalCode: params.postalCode,
    sourceUpdatedAt: now.toISOString(),
    promoType,
    promoMinUnits,
    validUntil,
    dataOrigin: params.mode,
  };
}

async function fetchAldiHtml(
  url: string,
  fetchFn: FetchLike,
  sleepFn: SleepLike,
): Promise<string> {
  const response = await fetchWithRetry(
    url,
    {
      headers: DEFAULT_ALDI_HEADERS,
    },
    {
      fetchFn,
      sleepFn,
      maxAttempts: MAX_RETRY_ATTEMPTS,
    },
  );
  const html = await response.text();
  detectAldiAntiBotChallenge(response.status, html, url);
  if (!response.ok) {
    throw new Error(`Aldi HTTP ${response.status} al descargar ${url}`);
  }
  return html;
}

/**
 * Descarga el surtido fijo (`/productos.html` y subcategorías) y las ofertas semanales (`/ofertas.html`)
 * de Aldi España sin evadir ningún control anti-bot.
 */
export async function fetchAldiProducts(
  options: Pick<
    AldiCliOptions,
    'postalCode' | 'limitCategories' | 'skipOffers' | 'onlyOffers'
  >,
  deps: {
    fetchFn?: FetchLike;
    sleepFn?: SleepLike;
    logger?: Pick<Console, 'log' | 'warn'>;
    now?: Date;
  } = {},
): Promise<{
  products: RawSupermarketProduct[];
  region: 'pen' | 'bal' | 'can';
  externalStoreId: string;
  categoriesVisited: number;
  categoriesFailed: number;
  catalogProductsFetched: number;
  offerProductsFetched: number;
}> {
  const fetchFn = deps.fetchFn ?? fetch;
  const sleepFn = deps.sleepFn ?? defaultSleep;
  const logger = deps.logger ?? console;
  const now = deps.now ?? new Date();
  const region = resolveAldiRegion(options.postalCode);
  const externalStoreId = `aldi:${region}`;

  const productsById = new Map<string, RawSupermarketProduct>();
  let categoriesVisited = 0;
  let categoriesFailed = 0;
  let catalogProductsFetched = 0;
  let offerProductsFetched = 0;

  // 1. Surtido fijo web (`/productos.html` -> BFS categorías y subcategorías)
  if (!options.onlyOffers) {
    const rootUrl = `${ALDI_ORIGIN}/productos.html`;
    const rootHtml = await fetchAldiHtml(rootUrl, fetchFn, sleepFn);
    const rootNextData = parseAldiNextData(rootHtml);
    const queue = extractAldiCategoryPaths(rootNextData);
    const queuedOrVisited = new Set<string>(queue);
    let leafCategoriesWithProducts = 0;

    while (queue.length > 0) {
      if (
        options.limitCategories !== undefined &&
        leafCategoriesWithProducts >= options.limitCategories
      ) {
        break;
      }

      const categoryPath = queue.shift()!;
      const categoryUrl = `${ALDI_ORIGIN}${categoryPath}.html`;

      if (categoriesVisited > 0) {
        await sleepFn(randomDelayMs());
      }
      categoriesVisited += 1;

      try {
        const html = await fetchAldiHtml(categoryUrl, fetchFn, sleepFn);
        const nextData = parseAldiNextData(html);

        let hitsInCategory = 0;
        for (const hit of nextData.algoliaHits) {
          const raw = mapAldiHitToRawProduct(hit, {
            postalCode: options.postalCode,
            mode: 'web_catalog',
            now,
          });
          if (raw) {
            hitsInCategory += 1;
            catalogProductsFetched += 1;
            productsById.set(raw.externalId, raw);
          }
        }
        if (hitsInCategory > 0) {
          leafCategoriesWithProducts += 1;
        }

        const childPaths = extractAldiCategoryPaths(nextData);
        const newChildren: string[] = [];
        for (const childPath of childPaths) {
          if (!queuedOrVisited.has(childPath)) {
            queuedOrVisited.add(childPath);
            newChildren.push(childPath);
          }
        }
        if (newChildren.length > 0) {
          queue.unshift(...newChildren);
        }
      } catch (error) {
        if (error instanceof AldiAntiBotError) {
          throw error;
        }
        categoriesFailed += 1;
        logger.warn(
          `[sync-aldi] Error en categoría ${categoryPath}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  }

  // 2. Ofertas semanales activas (`/ofertas.html` -> `OFFER_GET`)
  if (!options.skipOffers) {
    if (categoriesVisited > 0) {
      await sleepFn(randomDelayMs());
    }
    const offersUrl = `${ALDI_ORIGIN}/ofertas.html`;
    const offersHtml = await fetchAldiHtml(offersUrl, fetchFn, sleepFn);
    const offersNextData = parseAldiNextData(offersHtml);
    const offerHits = extractAldiOffersHits(offersNextData);

    for (const hit of offerHits) {
      const raw = mapAldiHitToRawProduct(hit, {
        postalCode: options.postalCode,
        mode: 'weekly_offer',
        now,
      });
      if (raw) {
        offerProductsFetched += 1;
        // La oferta semanal activa prevalece sobre el precio fijo del catálogo mientras esté vigente.
        productsById.set(raw.externalId, raw);
      }
    }
  }

  return {
    products: Array.from(productsById.values()),
    region,
    externalStoreId,
    categoriesVisited,
    categoriesFailed,
    catalogProductsFetched,
    offerProductsFetched,
  };
}

/**
 * Ejecuta la sincronización completa de Aldi España y persiste mediante `ingestProducts()`.
 */
export async function syncAldi(
  options: AldiCliOptions,
  deps: {
    supabase?: TypedSupabaseClient;
    fetchFn?: FetchLike;
    sleepFn?: SleepLike;
    logger?: Pick<Console, 'log' | 'warn'>;
    now?: Date;
  } = {},
): Promise<AldiSyncSummary> {
  const logger = deps.logger ?? console;
  const now = deps.now ?? new Date();
  const supabase = options.dryRun
    ? undefined
    : (deps.supabase ?? getSupabaseAdminClient());

  let fetched: Awaited<ReturnType<typeof fetchAldiProducts>>;
  try {
    fetched = await fetchAldiProducts(options, {
      fetchFn: deps.fetchFn,
      sleepFn: deps.sleepFn,
      logger,
      now,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (supabase) {
      try {
        await recordFailedSyncRun(supabase, {
          supermarketSlug: 'aldi',
          postalCode: options.postalCode,
          errorMessage: message,
          now,
        });
      } catch {
        // No enmascarar el error original
      }
    }
    throw error;
  }

  const unrecognizedReferenceFormats: Record<string, number> = {};
  for (const product of fetched.products) {
    const normalized = normalizeRawProduct(product);
    if (normalized?.unrecognizedReferenceFormat) {
      const key = normalized.unrecognizedReferenceFormat;
      unrecognizedReferenceFormats[key] =
        (unrecognizedReferenceFormats[key] ?? 0) + 1;
    }
  }

  const summary: AldiSyncSummary = {
    postalCode: options.postalCode,
    region: fetched.region,
    externalStoreId: fetched.externalStoreId,
    categoriesVisited: fetched.categoriesVisited,
    categoriesFailed: fetched.categoriesFailed,
    catalogProductsFetched: fetched.catalogProductsFetched,
    offerProductsFetched: fetched.offerProductsFetched,
    productsDeduplicated: fetched.products.length,
    unrecognizedReferenceFormats,
    dryRun: options.dryRun,
  };

  if (options.dryRun) {
    logger.log(
      `[sync-aldi] DRY-RUN CP=${options.postalCode} (${fetched.externalStoreId}): categorías=${fetched.categoriesVisited} (fallidas=${fetched.categoriesFailed}), catálogo=${fetched.catalogProductsFetched}, ofertas=${fetched.offerProductsFetched}, únicos=${fetched.products.length}`,
    );
    return summary;
  }

  const failureRate =
    fetched.categoriesVisited > 0
      ? fetched.categoriesFailed / fetched.categoriesVisited
      : 0;
  const partialFailure = failureRate > MAX_CATEGORY_FAILURE_RATE;

  const ingest = await ingestProducts(supabase!, fetched.products, {
    supermarketSlug: 'aldi',
    postalCode: options.postalCode,
    externalStoreId: fetched.externalStoreId,
    productsFetched:
      fetched.catalogProductsFetched + fetched.offerProductsFetched,
    forcePrices: options.forcePrices,
    defaultDataOrigin: 'web_catalog',
    now,
    ...(partialFailure
      ? {
          statusOverride: 'error' as const,
          errorMessage: `Tasa de fallo de categorías Aldi superior al 10% (${fetched.categoriesFailed}/${fetched.categoriesVisited}).`,
        }
      : {}),
  });

  summary.ingest = ingest;
  logger.log(
    `[sync-aldi] CP=${options.postalCode} (${fetched.externalStoreId}) status=${ingest.status}: categorías=${fetched.categoriesVisited}, catálogo=${fetched.catalogProductsFetched}, ofertas=${fetched.offerProductsFetched}, upserted=${ingest.productsUpserted}, precios_nuevos=${ingest.pricesInserted}, omitidos_24h=${ingest.pricesSkippedUnchanged}`,
  );
  if (Object.keys(unrecognizedReferenceFormats).length > 0) {
    logger.warn(
      `[sync-aldi] Formatos de referencia no estándar: ${JSON.stringify(unrecognizedReferenceFormats)}`,
    );
  }

  return summary;
}

async function runCli(): Promise<void> {
  const options = parseAldiCliArgs(process.argv.slice(2));
  if (!options.dryRun && !isSupabaseAdminConfigured()) {
    throw new Error(
      'Faltan NEXT_PUBLIC_SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY en el entorno para ejecutar sync:aldi.',
    );
  }
  await syncAldi(options);
}

const isDirectRun =
  process.argv[1] &&
  existsSync(process.argv[1]) &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  runCli().catch((error: unknown) => {
    console.error(
      `[sync-aldi] Error fatal: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    process.exit(1);
  });
}
