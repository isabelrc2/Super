import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import * as cheerio from 'cheerio';
import {
  extractQuantityAndUnit,
  stripAccents,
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
import type { IngestResult, RawSupermarketProduct } from './lib/types';
import { cleanValidEan } from './match-products';

export type { FetchLike, SleepLike };

export const LIDL_ORIGIN = 'https://www.lidl.es';
export const LIDL_FOOD_HUB_PATH = '/c/alimentacion/s10068374';
const DEFAULT_POSTAL_CODE = '28010';
const MIN_DELAY_MS = 450;
const MAX_DELAY_MS = 750;
const MAX_RETRY_ATTEMPTS = 3;
const MAX_CAMPAIGN_FAILURE_RATE = 0.25;

/**
 * Campañas y secciones de alimentación base en `lidl.es` (enriquecidas dinámicamente
 * con enlaces descubiertos en `/c/alimentacion/s10068374`).
 */
export const LIDL_SEED_CAMPAIGN_PATHS: readonly string[] = [
  '/c/store/ofertas-semanales/a10089449',
  '/c/store/tus-otras-marcas-de-siempre/a10089613',
  '/c/store/descubre-las-ofertas/a10105984',
  '/c/store/super-finde/a10089450',
  '/c/store/navidad/a10104903',
  '/c/frescos-frutas-y-verduras/s10089404',
  '/c/frescos-carne/s10089402',
  '/c/frescos-pescado/s10089403',
  '/c/panaderia/s10094507',
  '/c/despensa-cafe/s10089293',
];

const EXCLUDED_LIDL_PATH_FRAGMENTS = [
  'jardin',
  'parkside',
  'crivit',
  'silvercrest',
  'bricolaje',
  'moda',
  'deporte',
  'hogar-y-decoracion',
  'bebe-infantil-y-juguetes',
  'regalos-de-navidad',
  'juguetes',
  'consejos',
  'newsletter',
  'informacion',
  'politica',
  'aviso-legal',
  'compliance',
  'cookies',
  'terminos',
  'registro',
  'encuesta',
  'ganadores',
  'premiados',
  'puntos-lidl-plus',
  'afiliacion',
  'tarjeta-regalo',
  'baterias',
  'accesibilidad',
  'folletos',
  'lidl-plus',
  'cocina-y-cuidado-del-hogar',
  'arguinano',
  'marcas-lidl',
  'megaprecios',
];

const EXCLUDED_LIDL_BRANDS = new Set<string>([
  'parkside',
  'crivit',
  'silvercrest',
  'esmara',
  'livergy',
  'livarno',
  'livarno home',
  'playtive',
  'sensiplast',
  'auriol',
  'ernesto',
  'meradiso',
  'tronic',
  'ultimatespeed',
  'zoofari',
]);

const KNOWN_LIDL_PREFIX_BRANDS = [
  'Trattoria Alfredo',
  'Chef Select',
  'Ocean Sea',
  'Fin Carré',
  'Realvalle',
  'Crownfield',
  'Gelatelli',
  'Solevita',
  'Freshona',
  'Bellarom',
  'Floralys',
  'Dentalux',
  'Milbona',
  'Combino',
  'Vemondo',
  'Maribel',
  'Baresa',
  'Alesto',
  'Formil',
  'Sondey',
  'Dulano',
  'Doussy',
  'Lupilu',
  'Kania',
  'Pikok',
  'Pilos',
  'Argus',
  'Cien',
  'Nixe',
  'W5',
];

const ANTI_BOT_HTML_MARKERS = [
  'cf-turnstile',
  'challenge-platform',
  'edge.captcha-sdk.awswaf.com',
  'g-recaptcha',
  'hcaptcha',
  'geo.captcha-delivery.com',
  'datadome',
];

export const DEFAULT_LIDL_HEADERS: Record<string, string> = {
  accept:
    'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.7',
  'accept-language': 'es-ES,es;q=0.9',
  'user-agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

export class LidlAntiBotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LidlAntiBotError';
  }
}

export type LidlCliOptions = {
  postalCode: string;
  limitCategories?: number;
  dryRun: boolean;
  forcePrices: boolean;
};

export interface LidlPriceDetail {
  price?: number | string | null;
  oldPrice?: number | string | null;
  startDate?: string | null;
  endDate?: string | null;
  endDateExclusive?: string | null;
  packaging?: {
    text?: string | null;
  } | null;
  discount?: {
    deletedPrice?: number | string | null;
    percentageDiscount?: number | null;
  } | null;
}

export interface LidlPlusPriceWrapper {
  price?: LidlPriceDetail | null;
  lidlPlusText?: string | null;
}

export interface LidlRegionalPricesEntry {
  currentPrice?: LidlPriceDetail | null;
  currentLidlPlusPrice?: LidlPlusPriceWrapper | null;
  futurePrices?: Array<{
    startDate?: string | null;
    endDateExclusive?: string | null;
    price?: LidlPriceDetail | null;
  }> | null;
  futureLidlPlusPrices?: Array<{
    startDate?: string | null;
    endDateExclusive?: string | null;
    price?: LidlPlusPriceWrapper | null;
  }> | null;
}

export interface LidlGridProductData {
  productId?: number | string | null;
  erpNumber?: string | null;
  ians?: string[] | null;
  title?: string | null;
  fullTitle?: string | null;
  brand?: {
    name?: string | null;
  } | null;
  canonicalUrl?: string | null;
  image?: string | null;
  imageList_V1?: Array<{ image?: string | null }> | null;
  store?: boolean | null;
  productType?: string | null;
  isLidlGiftCard?: boolean | null;
  isUsedProduct?: boolean | null;
  storeStartDate?: number | null;
  storeEndDate?: number | null;
  price?: LidlPriceDetail | null;
  lidlPlus?: LidlPlusPriceWrapper[] | null;
  keyfacts?: {
    title?: string | null;
    fullTitle?: string | null;
    analyticsCategory?: string | null;
    wonCategoryPrimary?: string | null;
  } | null;
  regionsV2?: Record<
    string,
    {
      regionName?: string | null;
      regionPriceId?: string | number | null;
      status?: string | null;
    }
  > | null;
  regionsPrices?: Record<string, LidlRegionalPricesEntry> | null;
}

export interface LidlSyncSummary {
  postalCode: string;
  externalStoreId: string;
  campaignsTotal: number;
  campaignsProcessed: number;
  campaignsFailed: number;
  productsFetched: number;
  productsDeduplicated: number;
  lidlPlusOffersCount: number;
  unrecognizedReferenceFormats: Record<string, number>;
  dryRun: boolean;
  ingest?: IngestResult;
}

/**
 * Parsea los argumentos CLI para `workers/sync-lidl.ts`.
 */
export function parseLidlCliArgs(argv: string[]): LidlCliOptions {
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

function randomDelayMs(): number {
  return Math.round(
    MIN_DELAY_MS + Math.random() * (MAX_DELAY_MS - MIN_DELAY_MS),
  );
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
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

export function detectLidlAntiBotChallenge(
  status: number,
  html: string,
  url: string,
): void {
  if (status === 403 || status === 429 || status === 503) {
    throw new LidlAntiBotError(
      `Bloqueo o límite anti-bot detectado en Lidl (${url}, HTTP ${status}); se detiene sin evadir controles.`,
    );
  }
  const lower = html.toLowerCase();
  for (const marker of ANTI_BOT_HTML_MARKERS) {
    if (lower.includes(marker)) {
      throw new LidlAntiBotError(
        `Reto anti-bot/CAPTCHA ("${marker}") detectado en Lidl (${url}); se detiene sin intentar evadirlo.`,
      );
    }
  }
}

function normalizeLidlPath(href: string): string | null {
  const trimmed = href.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const url = trimmed.startsWith('http')
      ? new URL(trimmed)
      : new URL(trimmed, LIDL_ORIGIN);
    if (!url.hostname.endsWith('lidl.es')) {
      return null;
    }
    return url.pathname.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

function isAllowedLidlFoodCampaignPath(path: string): boolean {
  const lower = path.toLowerCase();
  if (EXCLUDED_LIDL_PATH_FRAGMENTS.some((frag) => lower.includes(frag))) {
    return false;
  }
  if (/^\/c\/store\/[^/]+\/a\d+$/i.test(path)) {
    return true;
  }
  if (
    /^\/c\/(frescos-[^/]+|panaderia|despensa-[^/]+)\/s\d+$/i.test(path)
  ) {
    return true;
  }
  return false;
}

/**
 * Extrae las URLs de campañas y secciones de alimentación desde el hub `/c/alimentacion/s10068374`,
 * combinándolas con las campañas semilla y excluyendo bazar/no alimentación.
 */
export function extractLidlCampaignPaths(
  hubHtml: string,
  includeSeeds = true,
): string[] {
  const $ = cheerio.load(hubHtml);
  const paths: string[] = [];
  const seen = new Set<string>();

  const pushIfAllowed = (raw: string) => {
    const normalized = normalizeLidlPath(raw);
    if (!normalized || !isAllowedLidlFoodCampaignPath(normalized)) {
      return;
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      paths.push(normalized);
    }
  };

  $('a[href]').each((_, el) => {
    const href = $(el).attr('href');
    if (href) {
      pushIfAllowed(href);
    }
  });

  if (includeSeeds) {
    for (const seed of LIDL_SEED_CAMPAIGN_PATHS) {
      pushIfAllowed(seed);
    }
  }

  return paths;
}

/**
 * Resuelve el `regionPriceId` regional de Lidl para un código postal español
 * (los 2 primeros dígitos del CP coinciden con el código de provincia de `regionsV2`).
 */
export function resolveLidlRegionPriceId(
  item: LidlGridProductData,
  postalCode: string,
): string {
  const provinceKey = String(Number(postalCode.slice(0, 2)));
  const regionEntry = item.regionsV2?.[provinceKey];
  if (regionEntry?.regionPriceId !== undefined && regionEntry?.regionPriceId !== null) {
    const candidate = String(regionEntry.regionPriceId);
    if (item.regionsPrices?.[candidate]) {
      return candidate;
    }
  }
  if (item.regionsPrices?.['1']) {
    return '1';
  }
  const firstKey = Object.keys(item.regionsPrices ?? {})[0];
  return firstKey ?? '1';
}

function parseIsoMs(value: string | null | undefined): number | null {
  if (!value) {
    return null;
  }
  const ms = Date.parse(value.trim());
  return Number.isFinite(ms) ? ms : null;
}

function isPriceWindowActive(
  startDate: string | null | undefined,
  endDate: string | null | undefined,
  nowMs: number,
): boolean {
  const startMs = parseIsoMs(startDate);
  if (startMs !== null && startMs > nowMs) {
    return false;
  }
  const endMs = parseIsoMs(endDate);
  if (endMs !== null && endMs < nowMs) {
    return false;
  }
  return true;
}

function resolveValidUntilIso(
  detail: LidlPriceDetail | null | undefined,
  fallbackEndExclusive: string | null | undefined,
  storeEndDateSec: number | null | undefined,
): string | null {
  const endMs =
    parseIsoMs(detail?.endDate) ??
    parseIsoMs(detail?.endDateExclusive) ??
    parseIsoMs(fallbackEndExclusive);
  if (endMs !== null) {
    return new Date(endMs).toISOString();
  }
  if (
    typeof storeEndDateSec === 'number' &&
    Number.isFinite(storeEndDateSec) &&
    storeEndDateSec > 0
  ) {
    return new Date(storeEndDateSec * 1000).toISOString();
  }
  return null;
}

/**
 * Limpia textos de formato reales del CMS de Lidl (`"5 / l"`, `"Aprox.350 g"`,
 * `"aprox.. 500-600 g"`, `"Paquete"`) antes de pasar por `src/lib/normalizer.ts`.
 */
export function cleanLidlPackagingText(
  rawPackaging: string | null | undefined,
): string | null {
  if (!rawPackaging) {
    return null;
  }
  let cleaned = rawPackaging.replace(/\s+/g, ' ').trim();
  if (!cleaned) {
    return null;
  }

  // Errata real de Lidl CMS: "5 / l" -> "5 l"
  cleaned = cleaned.replace(
    /(\d+(?:[.,]\d+)?)\s*\/\s*(kg|kilos?|g|gr|l|lt|litros?|ml|cl|ud|uds)\b/gi,
    '$1 $2',
  );

  // Rangos aproximados: "aprox.. 500-600 g" -> punto medio "550 g"
  cleaned = cleaned.replace(
    /(?:aprox\.+\s*)?(\d+(?:[.,]\d+)?)\s*-\s*(\d+(?:[.,]\d+)?)\s*(kg|g|gr|l|ml|cl)\b/gi,
    (_, a: string, b: string, unit: string) => {
      const n1 = Number(a.replace(',', '.'));
      const n2 = Number(b.replace(',', '.'));
      if (Number.isFinite(n1) && Number.isFinite(n2)) {
        const mid = Math.round(((n1 + n2) / 2) * 100) / 100;
        return `${mid} ${unit}`;
      }
      return `${b} ${unit}`;
    },
  );

  // "Aprox.350 g" / "aprox.. 200 g" -> "350 g" / "200 g"
  cleaned = cleaned.replace(/\baprox\.+\s*/gi, '').trim();

  if (/^(?:paquete|envase|unidad)$/i.test(cleaned)) {
    return '1 ud';
  }

  return cleaned || null;
}

function isBareWeightOrVolumeUnit(text: string | null): 'kg' | 'l' | null {
  if (!text) {
    return null;
  }
  const normalized = text.trim().toLowerCase().replace(/\.+$/, '');
  if (normalized === 'kg' || normalized === 'kilo') {
    return 'kg';
  }
  if (normalized === 'l' || normalized === 'litro') {
    return 'l';
  }
  return null;
}

function cleanLidlTitleAndBrand(item: LidlGridProductData): {
  title: string;
  brand: string | null;
} {
  let rawBrand = item.brand?.name?.trim() || null;
  if (rawBrand === '-' || rawBrand === '—') {
    rawBrand = null;
  }

  let rawTitle =
    item.fullTitle?.trim() ||
    item.keyfacts?.fullTitle?.trim() ||
    item.title?.trim() ||
    item.keyfacts?.title?.trim() ||
    '';

  rawTitle = rawTitle.replace(/^[-–—]\s+/, '').replace(/\s+/g, ' ').trim();

  if (!rawBrand && rawTitle) {
    const titleLower = stripAccents(rawTitle.toLowerCase());
    for (const known of KNOWN_LIDL_PREFIX_BRANDS) {
      const knownLower = stripAccents(known.toLowerCase());
      if (
        titleLower === knownLower ||
        titleLower.startsWith(`${knownLower} `)
      ) {
        rawBrand = known;
        break;
      }
    }
  }

  return { title: rawTitle, brand: rawBrand };
}

function isSupermarketLidlItem(
  item: LidlGridProductData,
  brand: string | null,
): boolean {
  if (item.isLidlGiftCard === true || item.isUsedProduct === true) {
    return false;
  }
  if (item.store === false) {
    return false;
  }
  if (brand && EXCLUDED_LIDL_BRANDS.has(stripAccents(brand.toLowerCase()))) {
    return false;
  }
  const analytics = item.keyfacts?.analyticsCategory?.trim().toLowerCase() ?? '';
  if (analytics === 'nonfood') {
    return false;
  }
  const won = stripAccents(
    item.keyfacts?.wonCategoryPrimary?.trim().toLowerCase() ?? '',
  );
  if (
    won &&
    !won.includes('comida') &&
    !won.includes('vino, cerveza') &&
    !won.includes('bebidas') &&
    !won.includes('drogueria') &&
    !won.includes('detergentes') &&
    !won.includes('papel higienico') &&
    !won.includes('mascotas')
  ) {
    return false;
  }
  return true;
}

function formatLidlCategoryPath(wonCategoryPrimary: string | null | undefined): string | null {
  if (!wonCategoryPrimary) {
    return null;
  }
  const parts = wonCategoryPrimary
    .split('/')
    .map((p) => p.trim())
    .filter(
      (p) =>
        p &&
        p.toLowerCase() !== 'mundos de necesidad' &&
        p.toLowerCase() !== 'comida y cerca de la comida',
    );
  return parts.length > 0 ? parts.join(' > ') : null;
}

/**
 * Mapea una tarjeta `[data-grid-data]` de `lidl.es` al contrato común `RawSupermarketProduct`,
 * respetando estrictamente la vigencia (`validUntil` obligatorio y `startDate <= now <= endDate`)
 * y separando el PVP estándar (`price`) del precio exclusivo **Lidl Plus** (`loyaltyPrice`).
 */
export function mapLidlGridItemToRawProduct(
  item: LidlGridProductData,
  params: { postalCode: string; now?: Date },
): { product: RawSupermarketProduct; regionPriceId: string } | null {
  const now = params.now ?? new Date();
  const nowMs = now.getTime();

  const { title, brand } = cleanLidlTitleAndBrand(item);
  if (!title || !isSupermarketLidlItem(item, brand)) {
    return null;
  }

  const externalId =
    item.erpNumber?.trim() ||
    (item.productId !== null && item.productId !== undefined
      ? String(item.productId).trim()
      : '');
  if (!externalId) {
    return null;
  }

  const regionPriceId = resolveLidlRegionPriceId(item, params.postalCode);
  const regional = item.regionsPrices?.[regionPriceId];

  // 1. Resolver precio estándar activo
  let activeStandard: LidlPriceDetail | null = null;
  let activeStandardEndExclusive: string | null = null;
  if (
    regional?.currentPrice &&
    isPriceWindowActive(
      regional.currentPrice.startDate,
      regional.currentPrice.endDate ?? regional.currentPrice.endDateExclusive,
      nowMs,
    )
  ) {
    activeStandard = regional.currentPrice;
    activeStandardEndExclusive = regional.currentPrice.endDateExclusive ?? null;
  } else if (regional?.futurePrices?.length) {
    const match = regional.futurePrices.find(
      (fp) =>
        fp.price &&
        isPriceWindowActive(
          fp.startDate ?? fp.price.startDate,
          fp.price.endDate ?? fp.endDateExclusive ?? fp.price.endDateExclusive,
          nowMs,
        ),
    );
    if (match?.price) {
      activeStandard = match.price;
      activeStandardEndExclusive =
        match.endDateExclusive ?? match.price.endDateExclusive ?? null;
    }
  }

  // 2. Resolver precio Lidl Plus activo
  let activeLidlPlus: LidlPriceDetail | null = null;
  let activeLidlPlusEndExclusive: string | null = null;
  if (
    regional?.currentLidlPlusPrice?.price &&
    isPriceWindowActive(
      regional.currentLidlPlusPrice.price.startDate,
      regional.currentLidlPlusPrice.price.endDate ??
        regional.currentLidlPlusPrice.price.endDateExclusive,
      nowMs,
    )
  ) {
    activeLidlPlus = regional.currentLidlPlusPrice.price;
    activeLidlPlusEndExclusive =
      regional.currentLidlPlusPrice.price.endDateExclusive ?? null;
  } else if (regional?.futureLidlPlusPrices?.length) {
    const match = regional.futureLidlPlusPrices.find(
      (fp) =>
        fp.price?.price &&
        isPriceWindowActive(
          fp.startDate ?? fp.price.price.startDate,
          fp.price.price.endDate ??
            fp.endDateExclusive ??
            fp.price.price.endDateExclusive,
          nowMs,
        ),
    );
    if (match?.price?.price) {
      activeLidlPlus = match.price.price;
      activeLidlPlusEndExclusive =
        match.endDateExclusive ?? match.price.price.endDateExclusive ?? null;
    }
  }

  // Si no hay ningún precio activo en el momento `now` (p. ej. campaña futura Súper Finde o caducada), descartar.
  if (!activeStandard && !activeLidlPlus) {
    return null;
  }

  let regularPrice: number | null = null;
  let loyaltyPrice: number | null = null;
  let activeDetailForMeta: LidlPriceDetail | null = null;
  let validUntil: string | null = null;

  if (activeStandard && activeLidlPlus) {
    regularPrice = toPositiveFinite(activeStandard.price);
    const lpPrice = toPositiveFinite(activeLidlPlus.price);
    if (regularPrice !== null && lpPrice !== null && lpPrice < regularPrice) {
      loyaltyPrice = lpPrice;
    }
    activeDetailForMeta = activeStandard;
    validUntil =
      resolveValidUntilIso(
        activeStandard,
        activeStandardEndExclusive,
        item.storeEndDate,
      ) ??
      resolveValidUntilIso(
        activeLidlPlus,
        activeLidlPlusEndExclusive,
        item.storeEndDate,
      );
  } else if (activeStandard) {
    regularPrice = toPositiveFinite(activeStandard.price);
    activeDetailForMeta = activeStandard;
    validUntil = resolveValidUntilIso(
      activeStandard,
      activeStandardEndExclusive,
      item.storeEndDate,
    );
  } else if (activeLidlPlus) {
    // Tarjeta exclusiva Lidl Plus: `oldPrice` / `deletedPrice` es el PVP general sin app y `price` es el precio Lidl Plus.
    const lpPrice = toPositiveFinite(activeLidlPlus.price);
    const standardFallback =
      toPositiveFinite(activeLidlPlus.oldPrice) ??
      toPositiveFinite(activeLidlPlus.discount?.deletedPrice);
    if (lpPrice === null || standardFallback === null) {
      return null;
    }
    if (standardFallback > lpPrice) {
      regularPrice = standardFallback;
      loyaltyPrice = lpPrice;
    } else {
      regularPrice = standardFallback;
      loyaltyPrice = null;
    }
    activeDetailForMeta = activeLidlPlus;
    validUntil = resolveValidUntilIso(
      activeLidlPlus,
      activeLidlPlusEndExclusive,
      item.storeEndDate,
    );
  }

  if (regularPrice === null || !validUntil || Date.parse(validUntil) < nowMs) {
    return null;
  }

  const rawPackagingText =
    activeDetailForMeta?.packaging?.text ??
    activeLidlPlus?.packaging?.text ??
    item.price?.packaging?.text ??
    item.lidlPlus?.[0]?.price?.packaging?.text ??
    null;

  let packSizeText = cleanLidlPackagingText(rawPackagingText);
  let referencePrice: number | null = null;
  let referenceFormat: string | null = null;

  // Caso borde real de Lidl: malla con peso en el título ("Naranja nacional malla 3 kg") y `packaging.text = "kg"`
  // donde el precio de la etiqueta es por kg (`1,39 €/kg` normal, `0,95 €/kg` Lidl Plus).
  const bareUnit = isBareWeightOrVolumeUnit(packSizeText);
  if (bareUnit) {
    const titleQty = extractQuantityAndUnit(title);
    if (titleQty && titleQty.unit === bareUnit && titleQty.quantity > 1) {
      referencePrice = regularPrice;
      referenceFormat = bareUnit;
      regularPrice = round2(regularPrice * titleQty.quantity);
      if (loyaltyPrice !== null) {
        loyaltyPrice = round2(loyaltyPrice * titleQty.quantity);
      }
      packSizeText = null;
    } else {
      packSizeText = `1 ${bareUnit}`;
    }
  }

  const oldPriceVal =
    toPositiveFinite(activeStandard?.oldPrice) ??
    toPositiveFinite(activeStandard?.discount?.deletedPrice);
  const promoType: PromoType | null =
    activeStandard && oldPriceVal !== null && oldPriceVal > regularPrice
      ? 'pack_discount'
      : null;

  const validEan =
    (item.ians ?? []).map((code) => cleanValidEan(code)).find(Boolean) ?? null;

  const productUrl = item.canonicalUrl?.trim()
    ? new URL(item.canonicalUrl.trim(), LIDL_ORIGIN).toString()
    : null;
  const imageUrl =
    item.image?.trim() || item.imageList_V1?.[0]?.image?.trim() || null;

  return {
    regionPriceId,
    product: {
      supermarketSlug: 'lidl',
      externalId,
      ean: validEan,
      name: title,
      brand,
      price: regularPrice,
      referencePrice,
      referenceFormat,
      packSizeText,
      categoryPath: formatLidlCategoryPath(item.keyfacts?.wonCategoryPrimary),
      imageUrl,
      productUrl,
      postalCode: params.postalCode,
      sourceUpdatedAt: now.toISOString(),
      loyaltyPrice,
      promoType,
      promoMinUnits: promoType ? 1 : null,
      validUntil,
      dataOrigin: 'weekly_offer',
    },
  };
}

/**
 * Parsea todas las tarjetas `[data-grid-data]` de una página de campaña de Lidl.
 */
export function parseLidlCampaignHtml(
  html: string,
  params: { postalCode: string; now?: Date },
): { products: RawSupermarketProduct[]; regionPriceId: string } {
  const $ = cheerio.load(html);
  const products: RawSupermarketProduct[] = [];
  let resolvedRegionId = '1';

  $('[data-grid-data]').each((_, el) => {
    const rawAttr = $(el).attr('data-grid-data');
    if (!rawAttr) {
      return;
    }
    try {
      const parsed = JSON.parse(rawAttr) as LidlGridProductData;
      const mapped = mapLidlGridItemToRawProduct(parsed, params);
      if (mapped) {
        resolvedRegionId = mapped.regionPriceId;
        products.push(mapped.product);
      }
    } catch {
      // Ignorar bloques malformados individuales sin tumbar toda la campaña
    }
  });

  return { products, regionPriceId: resolvedRegionId };
}

async function fetchLidlHtml(
  url: string,
  fetchFn: FetchLike,
  sleepFn: SleepLike,
): Promise<string> {
  const response = await fetchWithRetry(
    url,
    {
      headers: DEFAULT_LIDL_HEADERS,
    },
    {
      fetchFn,
      sleepFn,
      maxAttempts: MAX_RETRY_ATTEMPTS,
    },
  );
  const html = await response.text();
  detectLidlAntiBotChallenge(response.status, html, url);
  if (!response.ok) {
    throw new Error(`Lidl HTTP ${response.status} al descargar ${url}`);
  }
  return html;
}

/**
 * Descubre y descarga las campañas activas de alimentación en `lidl.es`.
 */
export async function fetchLidlProducts(
  options: Pick<LidlCliOptions, 'postalCode' | 'limitCategories'>,
  deps: {
    fetchFn?: FetchLike;
    sleepFn?: SleepLike;
    logger?: Pick<Console, 'log' | 'warn'>;
    now?: Date;
  } = {},
): Promise<{
  products: RawSupermarketProduct[];
  externalStoreId: string;
  campaignsTotal: number;
  campaignsProcessed: number;
  campaignsFailed: number;
  productsFetched: number;
}> {
  const fetchFn = deps.fetchFn ?? fetch;
  const sleepFn = deps.sleepFn ?? defaultSleep;
  const logger = deps.logger ?? console;
  const now = deps.now ?? new Date();

  const hubUrl = `${LIDL_ORIGIN}${LIDL_FOOD_HUB_PATH}`;
  const hubHtml = await fetchLidlHtml(hubUrl, fetchFn, sleepFn);
  const allCampaignPaths = extractLidlCampaignPaths(hubHtml, true);
  const targetPaths =
    options.limitCategories !== undefined
      ? allCampaignPaths.slice(0, options.limitCategories)
      : allCampaignPaths;

  const productsById = new Map<string, RawSupermarketProduct>();
  let campaignsProcessed = 0;
  let campaignsFailed = 0;
  let productsFetched = 0;
  let regionPriceId = '1';

  for (let i = 0; i < targetPaths.length; i += 1) {
    const campaignPath = targetPaths[i]!;
    const campaignUrl = `${LIDL_ORIGIN}${campaignPath}`;
    await sleepFn(randomDelayMs());

    try {
      const html = await fetchLidlHtml(campaignUrl, fetchFn, sleepFn);
      const parsed = parseLidlCampaignHtml(html, {
        postalCode: options.postalCode,
        now,
      });
      if (parsed.products.length > 0) {
        regionPriceId = parsed.regionPriceId;
      }
      campaignsProcessed += 1;
      for (const product of parsed.products) {
        productsFetched += 1;
        const existing = productsById.get(product.externalId);
        // Si aparece repetido en varias campañas, conservar el que aporte loyaltyPrice o precio más bajo
        if (
          !existing ||
          (product.loyaltyPrice && !existing.loyaltyPrice) ||
          product.price < existing.price
        ) {
          productsById.set(product.externalId, product);
        }
      }
    } catch (error) {
      if (error instanceof LidlAntiBotError) {
        throw error;
      }
      campaignsFailed += 1;
      logger.warn(
        `[sync-lidl] Error en campaña ${campaignPath}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  return {
    products: Array.from(productsById.values()),
    externalStoreId: `lidl:region-${regionPriceId}`,
    campaignsTotal: targetPaths.length,
    campaignsProcessed,
    campaignsFailed,
    productsFetched,
  };
}

/**
 * Ejecuta la sincronización de ofertas semanales de Lidl España y persiste vía `ingestProducts()`.
 */
export async function syncLidl(
  options: LidlCliOptions,
  deps: {
    supabase?: TypedSupabaseClient;
    fetchFn?: FetchLike;
    sleepFn?: SleepLike;
    logger?: Pick<Console, 'log' | 'warn'>;
    now?: Date;
  } = {},
): Promise<LidlSyncSummary> {
  const logger = deps.logger ?? console;
  const now = deps.now ?? new Date();
  const supabase = options.dryRun
    ? undefined
    : (deps.supabase ?? getSupabaseAdminClient());

  let fetched: Awaited<ReturnType<typeof fetchLidlProducts>>;
  try {
    fetched = await fetchLidlProducts(options, {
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
          supermarketSlug: 'lidl',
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
  let lidlPlusOffersCount = 0;

  for (const product of fetched.products) {
    if (
      typeof product.loyaltyPrice === 'number' &&
      product.loyaltyPrice > 0 &&
      product.loyaltyPrice < product.price
    ) {
      lidlPlusOffersCount += 1;
    }
    const normalized = normalizeRawProduct(product);
    if (normalized?.unrecognizedReferenceFormat) {
      const key = normalized.unrecognizedReferenceFormat;
      unrecognizedReferenceFormats[key] =
        (unrecognizedReferenceFormats[key] ?? 0) + 1;
    }
  }

  const summary: LidlSyncSummary = {
    postalCode: options.postalCode,
    externalStoreId: fetched.externalStoreId,
    campaignsTotal: fetched.campaignsTotal,
    campaignsProcessed: fetched.campaignsProcessed,
    campaignsFailed: fetched.campaignsFailed,
    productsFetched: fetched.productsFetched,
    productsDeduplicated: fetched.products.length,
    lidlPlusOffersCount,
    unrecognizedReferenceFormats,
    dryRun: options.dryRun,
  };

  if (options.dryRun) {
    logger.log(
      `[sync-lidl] DRY-RUN CP=${options.postalCode} (${fetched.externalStoreId}): campañas=${fetched.campaignsProcessed}/${fetched.campaignsTotal}, ofertas_activas=${fetched.products.length}, lidl_plus=${lidlPlusOffersCount}`,
    );
    return summary;
  }

  const failureRate =
    fetched.campaignsTotal > 0
      ? fetched.campaignsFailed / fetched.campaignsTotal
      : 0;
  const partialFailure = failureRate > MAX_CAMPAIGN_FAILURE_RATE;

  const ingest = await ingestProducts(supabase!, fetched.products, {
    supermarketSlug: 'lidl',
    postalCode: options.postalCode,
    externalStoreId: fetched.externalStoreId,
    productsFetched: fetched.productsFetched,
    forcePrices: options.forcePrices,
    defaultDataOrigin: 'weekly_offer',
    now,
    ...(partialFailure
      ? {
          statusOverride: 'error' as const,
          errorMessage: `Tasa de fallo de campañas Lidl superior al 25% (${fetched.campaignsFailed}/${fetched.campaignsTotal}).`,
        }
      : {}),
  });

  summary.ingest = ingest;
  logger.log(
    `[sync-lidl] CP=${options.postalCode} (${fetched.externalStoreId}) status=${ingest.status}: campañas=${fetched.campaignsProcessed}/${fetched.campaignsTotal}, ofertas_unicas=${fetched.products.length}, lidl_plus=${lidlPlusOffersCount}, upserted=${ingest.productsUpserted}, precios_nuevos=${ingest.pricesInserted}, omitidos_24h=${ingest.pricesSkippedUnchanged}`,
  );
  if (Object.keys(unrecognizedReferenceFormats).length > 0) {
    logger.warn(
      `[sync-lidl] Formatos de referencia no estándar: ${JSON.stringify(unrecognizedReferenceFormats)}`,
    );
  }

  return summary;
}

async function runCli(): Promise<void> {
  const options = parseLidlCliArgs(process.argv.slice(2));
  if (!options.dryRun && !isSupabaseAdminConfigured()) {
    throw new Error(
      'Faltan NEXT_PUBLIC_SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY en el entorno para ejecutar sync:lidl.',
    );
  }
  await syncLidl(options);
}

const isDirectRun =
  process.argv[1] &&
  existsSync(process.argv[1]) &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  runCli().catch((error: unknown) => {
    console.error(
      `[sync-lidl] Error fatal: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    process.exit(1);
  });
}
