import {
  isValidSupermarketSlug,
  normalizeSupermarketSlugInput,
} from '@/lib/receipt-abbreviations';
import {
  evaluatePriceOutlier,
  parseNumericPrice,
} from '@/lib/receipt-ocr-service';
import {
  DEFAULT_POSTAL_CODE,
  formatNetQuantity,
  formatUnitLabel,
  isOlderThanSevenDays,
  isPriceRecordValid,
  isValidPostalCode,
  selectLatestPriceRecords,
  type CanonicalMeta,
} from '@/lib/search-service';
import {
  getSupabaseAdminClient,
  getSupabaseClient,
  type DataOrigin,
  type DataSource,
  type ProductPriceTrendRow,
  type PromoType,
  type SupermarketSlug,
  type TypedSupabaseClient,
  type UnitType,
} from '@/lib/supabase';
import {
  sliceHistoryByDays,
  type PriceHistoryPoint,
} from '@/lib/trends-service';
import { ingestProducts } from '../../workers/lib/ingest';
import type { IngestResult, RawSupermarketProduct } from '../../workers/lib/types';

export class EanScannerServiceError extends Error {
  statusCode: number;
  code?: string;
  details?: Record<string, unknown>;

  constructor(
    message: string,
    statusCode = 400,
    code?: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'EanScannerServiceError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export type EanMatchOrigin = 'direct_ean' | 'canonical_ean' | 'both';

export type EanStoreOffer = {
  productId: string;
  externalSku: string;
  eanBarcode: string | null;
  isExactEanMatch: boolean;
  canonicalProductId: string | null;
  rawName: string;
  brand: string | null;
  categoryName: string | null;
  imageUrl: string | null;
  productUrl: string | null;
  netQuantity: number | null;
  unitType: UnitType | null;
  formattedFormat: string;
  supermarket: {
    id: string;
    slug: SupermarketSlug | string;
    name: string;
    dataSource: DataSource | string;
  };
  price: number;
  unitPrice: number | null;
  loyaltyPrice: number | null;
  promoType: PromoType | string | null;
  promoMinUnits: number | null;
  validUntil: string | null;
  dataOrigin?: DataOrigin | string | null;
  recordedAt: string | null;
  sourceUpdatedAt: string | null;
  effectiveUpdatedAt: string | null;
  isStale: boolean;
  previousPrice: number | null;
  previousUnitPrice: number | null;
  deltaPrevPct: number | null;
  delta30dAvgPct: number | null;
  avgUnitPrice30d: number | null;
  minUnitPrice30d: number | null;
  isRecentDrop: boolean;
  is30dLow: boolean;
  isShrinkflation: boolean;
  quantityDeltaPct: number | null;
  history30d: PriceHistoryPoint[];
};

export type AisleSummary = {
  supermarketCount: number;
  cheapestOffer: EanStoreOffer | null;
  mostExpensiveOffer: EanStoreOffer | null;
  maxSavingsPrice: number | null;
  maxSavingsUnitAmount: number | null;
  maxSavingsPercentage: number | null;
  any30dLow: boolean;
  anyRecentDrop: boolean;
  anyShrinkflation: boolean;
  verdict: string;
};

export type EanLookupNotFoundResult = {
  found: false;
  ean: string;
  postalCode: string;
  responseTimeMs: number;
};

export type EanLookupFoundResult = {
  found: true;
  ean: string;
  postalCode: string;
  matchedBy: EanMatchOrigin;
  canonicalProductId: string | null;
  title: string;
  brand: string | null;
  categoryName: string | null;
  imageUrl: string | null;
  baseUnit: UnitType | null;
  offers: EanStoreOffer[];
  aisleSummary: AisleSummary;
  responseTimeMs: number;
};

export type EanLookupResult = EanLookupFoundResult | EanLookupNotFoundResult;

type ProductQueryRow = {
  id: string;
  supermarket_id: string | null;
  external_sku: string;
  ean_barcode: string | null;
  brand: string | null;
  canonical_product_id: string | null;
  raw_name: string;
  category_name: string | null;
  image_url: string | null;
  product_url: string | null;
  net_quantity: number | null;
  unit_type: UnitType | null;
};

function toFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function formatPriceEs(value: number, maxDecimals = 2): string {
  return new Intl.NumberFormat('es-ES', {
    minimumFractionDigits: 2,
    maximumFractionDigits: maxDecimals,
  }).format(value);
}

/**
 * Normaliza un código EAN eliminando espacios y guiones.
 */
export function normalizeEanCode(raw: string): string {
  return raw.trim().replace(/[\s-]+/g, '');
}

/**
 * Valida que el EAN normalizado tenga entre 8 y 14 dígitos numéricos (EAN-8, UPC-A, EAN-13, GTIN-14).
 */
export function isValidEanCode(value: string): boolean {
  return /^\d{8,14}$/.test(normalizeEanCode(value));
}

/**
 * Devuelve las variantes de búsqueda para un EAN válido (incluyendo conversión UPC-A 12 ↔ EAN-13 con cero inicial).
 */
export function buildEanLookupCandidates(raw: string): string[] {
  const normalized = normalizeEanCode(raw);
  if (!isValidEanCode(normalized)) {
    throw new EanScannerServiceError(
      'Código EAN inválido. Introduce entre 8 y 14 dígitos numéricos (ej. 8411090617306).',
      400,
    );
  }

  const candidates = new Set<string>([normalized]);
  if (normalized.length === 12) {
    candidates.add(`0${normalized}`);
  } else if (normalized.length === 13 && normalized.startsWith('0')) {
    candidates.add(normalized.slice(1));
  }

  return Array.from(candidates);
}

/**
 * Ordena las ofertas de un EAN por precio unitario ascendente (`null` al final),
 * desempate por precio de envase y nombre.
 */
export function sortEanOffers(offers: EanStoreOffer[]): EanStoreOffer[] {
  return [...offers].sort((a, b) => {
    const aHas = a.unitPrice !== null && Number.isFinite(a.unitPrice);
    const bHas = b.unitPrice !== null && Number.isFinite(b.unitPrice);
    if (aHas && bHas && a.unitPrice !== b.unitPrice) {
      return (a.unitPrice as number) - (b.unitPrice as number);
    }
    if (aHas !== bHas) {
      return aHas ? -1 : 1;
    }
    if (a.price !== b.price) {
      return a.price - b.price;
    }
    return a.rawName.localeCompare(b.rawName, 'es');
  });
}

/**
 * Calcula el veredicto instantáneo "En el pasillo" comparando las ofertas vigentes en el CP.
 */
export function computeAisleSummary(offers: EanStoreOffer[]): AisleSummary {
  const sorted = sortEanOffers(offers);
  const distinctMarkets = new Set(sorted.map((o) => o.supermarket.slug));
  const supermarketCount = distinctMarkets.size;
  const cheapestOffer = sorted[0] ?? null;
  const mostExpensiveOffer =
    sorted.length >= 2 ? sorted[sorted.length - 1]! : null;

  const any30dLow = sorted.some((o) => o.is30dLow);
  const anyRecentDrop = sorted.some((o) => o.isRecentDrop);
  const anyShrinkflation = sorted.some((o) => o.isShrinkflation);

  if (!cheapestOffer) {
    return {
      supermarketCount: 0,
      cheapestOffer: null,
      mostExpensiveOffer: null,
      maxSavingsPrice: null,
      maxSavingsUnitAmount: null,
      maxSavingsPercentage: null,
      any30dLow: false,
      anyRecentDrop: false,
      anyShrinkflation: false,
      verdict:
        'Producto catalogado, pero sin precios activos registrados en este código postal.',
    };
  }

  let maxSavingsUnitAmount: number | null = null;
  let maxSavingsPercentage: number | null = null;
  let maxSavingsPrice: number | null = null;

  if (supermarketCount >= 2 && mostExpensiveOffer) {
    const validUnitPrices = sorted
      .map((o) => o.unitPrice)
      .filter((u): u is number => u !== null && Number.isFinite(u) && u > 0);

    if (validUnitPrices.length >= 2) {
      const bestUnit = Math.min(...validUnitPrices);
      const worstUnit = Math.max(...validUnitPrices);
      if (worstUnit > bestUnit) {
        maxSavingsUnitAmount = round4(worstUnit - bestUnit);
        maxSavingsPercentage = Math.round(
          ((worstUnit - bestUnit) / worstUnit) * 100,
        );
      }
    }

    const bestContainerPrice = Math.min(...sorted.map((o) => o.price));
    const worstContainerPrice = Math.max(...sorted.map((o) => o.price));
    if (worstContainerPrice > bestContainerPrice) {
      maxSavingsPrice = round2(worstContainerPrice - bestContainerPrice);
    }
  }

  const bestPriceLabel =
    cheapestOffer.unitPrice !== null
      ? `${formatPriceEs(cheapestOffer.unitPrice, 3)} ${formatUnitLabel(cheapestOffer.unitType)}`
      : `${formatPriceEs(cheapestOffer.price, 2)} €`;

  let verdict: string;
  if (supermarketCount >= 2 && mostExpensiveOffer) {
    if (maxSavingsPercentage !== null && maxSavingsPercentage > 0) {
      verdict = `Más barato en ${cheapestOffer.supermarket.name} (${bestPriceLabel}): ahorras hasta un ${maxSavingsPercentage}% frente a ${mostExpensiveOffer.supermarket.name}.`;
    } else {
      verdict = `Precio empatado entre ${supermarketCount} supermercados en tu CP (${bestPriceLabel}).`;
    }
  } else {
    verdict = `Disponible en ${cheapestOffer.supermarket.name} a ${bestPriceLabel}.`;
  }

  if (cheapestOffer.is30dLow) {
    verdict += ' Además está en su mínimo de los últimos 30 días.';
  } else if (cheapestOffer.isRecentDrop) {
    verdict += ' Ha bajado de precio recientemente.';
  }

  return {
    supermarketCount,
    cheapestOffer,
    mostExpensiveOffer,
    maxSavingsPrice,
    maxSavingsUnitAmount,
    maxSavingsPercentage,
    any30dLow,
    anyRecentDrop,
    anyShrinkflation,
    verdict,
  };
}

/**
 * Resuelve un código de barras EAN cruzando tanto `supermarket_products.ean_barcode`
 * como `canonical_products.ean` (herencia canónica multi-supermercado), adjunta
 * precios vigentes del CP y tendencias/sparkline de 30 días vía RPC `get_product_price_trends`.
 */
export async function lookupProductByEan(
  params: {
    ean: string;
    postalCode?: string;
  },
  deps: { supabase?: TypedSupabaseClient; now?: Date } = {},
): Promise<EanLookupResult> {
  const startedAt = performance.now();
  const candidates = buildEanLookupCandidates(params.ean);
  const normalizedEan = candidates[0]!;
  const postalCode = (params.postalCode ?? DEFAULT_POSTAL_CODE).trim();

  if (!isValidPostalCode(postalCode)) {
    throw new EanScannerServiceError(
      'Código postal inválido. Introduce exactamente 5 dígitos numéricos (ej. 28010).',
      400,
    );
  }

  const supabase = deps.supabase ?? getSupabaseClient();
  const now = deps.now ?? new Date();
  const nowIso = now.toISOString();

  const PRODUCT_SELECT =
    'id, supermarket_id, external_sku, ean_barcode, brand, canonical_product_id, raw_name, category_name, image_url, product_url, net_quantity, unit_type';

  // Ronda 1 en paralelo: supermercados, zonas del CP, cruce directo EAN y cruce canónico EAN
  const [supermarketsRes, zonesRes, directProductsRes, directCanonicalsRes] =
    await Promise.all([
      supabase.from('supermarkets').select('id, slug, name, data_source'),
      supabase
        .from('store_zones')
        .select('id, supermarket_id, postal_code, external_store_id')
        .eq('postal_code', postalCode),
      supabase
        .from('supermarket_products')
        .select(PRODUCT_SELECT)
        .in('ean_barcode', candidates)
        .limit(50),
      supabase
        .from('canonical_products')
        .select('id, canonical_key, canonical_name, brand, category, base_unit, ean')
        .in('ean', candidates)
        .limit(20),
    ]);

  if (supermarketsRes.error) {
    throw new EanScannerServiceError(
      `Error cargando supermercados: ${supermarketsRes.error.message}`,
      500,
    );
  }
  if (zonesRes.error) {
    throw new EanScannerServiceError(
      `Error cargando zonas del código postal ${postalCode}: ${zonesRes.error.message}`,
      500,
    );
  }
  if (directProductsRes.error) {
    throw new EanScannerServiceError(
      `Error buscando producto por EAN: ${directProductsRes.error.message}`,
      500,
    );
  }
  if (directCanonicalsRes.error) {
    throw new EanScannerServiceError(
      `Error buscando producto canónico por EAN: ${directCanonicalsRes.error.message}`,
      500,
    );
  }

  const directProducts = (directProductsRes.data ?? []) as ProductQueryRow[];
  const directCanonicals = (directCanonicalsRes.data ?? []) as CanonicalMeta[];

  const hasDirectMatch = directProducts.length > 0;
  const hasCanonicalMatch = directCanonicals.length > 0;

  if (!hasDirectMatch && !hasCanonicalMatch) {
    return {
      found: false,
      ean: normalizedEan,
      postalCode,
      responseTimeMs: Math.round(performance.now() - startedAt),
    };
  }

  const canonicalMetaById = new Map<string, CanonicalMeta>();
  for (const canon of directCanonicals) {
    canonicalMetaById.set(canon.id, canon);
  }

  const productsById = new Map<string, ProductQueryRow>();
  for (const product of directProducts) {
    productsById.set(product.id, product);
  }

  const allCanonicalIds = Array.from(
    new Set([
      ...directCanonicals.map((c) => c.id),
      ...directProducts
        .map((p) => p.canonical_product_id)
        .filter((id): id is string => Boolean(id)),
    ]),
  );

  // Ronda 2 en paralelo: ofertas hermanas en otros supermercados + metadatos canónicos faltantes
  if (allCanonicalIds.length > 0) {
    const missingCanonicalIds = allCanonicalIds.filter(
      (id) => !canonicalMetaById.has(id),
    );

    const [siblingsRes, missingCanonicalsRes] = await Promise.all([
      supabase
        .from('supermarket_products')
        .select(PRODUCT_SELECT)
        .in('canonical_product_id', allCanonicalIds)
        .limit(100),
      missingCanonicalIds.length > 0
        ? supabase
            .from('canonical_products')
            .select(
              'id, canonical_key, canonical_name, brand, category, base_unit, ean',
            )
            .in('id', missingCanonicalIds)
        : Promise.resolve({ data: [], error: null }),
    ]);

    if (siblingsRes.error) {
      throw new EanScannerServiceError(
        `Error cargando ofertas equivalentes por producto canónico: ${siblingsRes.error.message}`,
        500,
      );
    }
    if (missingCanonicalsRes.error) {
      throw new EanScannerServiceError(
        `Error cargando metadatos canónicos: ${missingCanonicalsRes.error.message}`,
        500,
      );
    }

    for (const sibling of (siblingsRes.data ?? []) as ProductQueryRow[]) {
      productsById.set(sibling.id, sibling);
    }
    for (const canon of (missingCanonicalsRes.data ?? []) as CanonicalMeta[]) {
      canonicalMetaById.set(canon.id, canon);
    }
  }

  const allProducts = Array.from(productsById.values());
  const allProductIds = allProducts.map((p) => p.id);

  const supermarketsById = new Map(
    (supermarketsRes.data ?? []).map((m) => [m.id, m]),
  );
  const zones = zonesRes.data ?? [];
  const activeZoneIds = zones.map((z) => z.id);
  const zoneBySupermarketId = new Map(
    zones
      .filter((z) => z.supermarket_id)
      .map((z) => [z.supermarket_id as string, z.id]),
  );

  // Ronda 3 en paralelo: precios vigentes, tendencias 30d vía RPC y serie histórica 30d
  const latestPrices = new Map<
    string,
    {
      id: string;
      supermarket_product_id: string | null;
      store_zone_id: string | null;
      price: number;
      unit_price: number | null;
      loyalty_price: number | null;
      promo_type: string | null;
      promo_min_units: number | null;
      valid_until: string | null;
      data_origin?: DataOrigin | string | null;
      source_updated_at: string | null;
      recorded_at: string | null;
    }
  >();
  const trendByProductZone = new Map<string, ProductPriceTrendRow>();
  const historyByProductId = new Map<string, PriceHistoryPoint[]>();

  if (allProductIds.length > 0 && activeZoneIds.length > 0) {
    const thirtyDaysAgoIso = new Date(
      now.getTime() - 30 * 24 * 60 * 60 * 1000,
    ).toISOString();

    const [pricesRes, trendsRes, historyRes] = await Promise.all([
      supabase
        .from('price_records')
        .select(
          'id, supermarket_product_id, store_zone_id, price, unit_price, loyalty_price, promo_type, promo_min_units, valid_until, data_origin, source_updated_at, recorded_at',
        )
        .in('store_zone_id', activeZoneIds)
        .in('supermarket_product_id', allProductIds)
        .or(`valid_until.is.null,valid_until.gte.${nowIso}`)
        .order('recorded_at', { ascending: false })
        .limit(500),
      supabase.rpc('get_product_price_trends', {
        target_postal_code: postalCode,
        only_drops: false,
        only_shrinkflation: false,
        max_rows: Math.min(Math.max(allProductIds.length * 2, 20), 500),
        product_ids: allProductIds,
      }),
      supabase
        .from('price_records')
        .select(
          'supermarket_product_id, price, unit_price, base_quantity, valid_until, recorded_at',
        )
        .in('supermarket_product_id', allProductIds)
        .in('store_zone_id', activeZoneIds)
        .gte('recorded_at', thirtyDaysAgoIso)
        .order('recorded_at', { ascending: true })
        .limit(300),
    ]);

    if (pricesRes.error) {
      throw new EanScannerServiceError(
        `Error cargando precios vigentes: ${pricesRes.error.message}`,
        500,
      );
    }

    const latestMap = selectLatestPriceRecords(pricesRes.data ?? [], now);
    for (const [key, row] of latestMap.entries()) {
      latestPrices.set(key, row);
    }

    if (!trendsRes.error && trendsRes.data) {
      for (const row of trendsRes.data as ProductPriceTrendRow[]) {
        trendByProductZone.set(
          `${row.supermarket_product_id}:${row.store_zone_id}`,
          row,
        );
      }
    }

    if (!historyRes.error && historyRes.data) {
      for (const row of historyRes.data) {
        if (
          !row.supermarket_product_id ||
          !row.recorded_at ||
          !isPriceRecordValid(row.valid_until, now)
        ) {
          continue;
        }
        const list = historyByProductId.get(row.supermarket_product_id) ?? [];
        list.push({
          recordedAt: row.recorded_at,
          price: Number(row.price),
          unitPrice: toFiniteNumber(row.unit_price),
          baseQuantity: toFiniteNumber(row.base_quantity),
        });
        historyByProductId.set(row.supermarket_product_id, list);
      }
    }
  }

  const candidateSet = new Set(candidates);
  const offers: EanStoreOffer[] = [];

  for (const product of allProducts) {
    if (!product.supermarket_id) {
      continue;
    }
    const market = supermarketsById.get(product.supermarket_id);
    const zoneId = zoneBySupermarketId.get(product.supermarket_id);
    if (!market || !zoneId) {
      continue;
    }

    const latest = latestPrices.get(`${product.id}:${zoneId}`);
    if (!latest) {
      continue;
    }

    const trend = trendByProductZone.get(`${product.id}:${zoneId}`);
    const netQuantity = toFiniteNumber(product.net_quantity);
    const effectiveUpdatedAt =
      latest.source_updated_at ?? latest.recorded_at ?? null;
    const rawHistory = historyByProductId.get(product.id) ?? [];
    const history30d = sliceHistoryByDays(rawHistory, 30, now);

    offers.push({
      productId: product.id,
      externalSku: product.external_sku,
      eanBarcode: product.ean_barcode,
      isExactEanMatch: Boolean(
        product.ean_barcode && candidateSet.has(product.ean_barcode),
      ),
      canonicalProductId: product.canonical_product_id,
      rawName: product.raw_name,
      brand: product.brand,
      categoryName: product.category_name,
      imageUrl: product.image_url,
      productUrl: product.product_url,
      netQuantity,
      unitType: product.unit_type,
      formattedFormat: formatNetQuantity(netQuantity, product.unit_type),
      supermarket: {
        id: market.id,
        slug: market.slug,
        name: market.name,
        dataSource: market.data_source,
      },
      price: Number(latest.price),
      unitPrice: toFiniteNumber(latest.unit_price),
      loyaltyPrice:
        toFiniteNumber(latest.loyalty_price) ??
        toFiniteNumber(trend?.loyalty_price),
      promoType: latest.promo_type ?? trend?.promo_type ?? 'none',
      promoMinUnits:
        toFiniteNumber(latest.promo_min_units) ??
        toFiniteNumber(trend?.promo_min_units),
      validUntil: latest.valid_until ?? trend?.valid_until ?? null,
      dataOrigin: latest.data_origin ?? trend?.data_origin ?? null,
      recordedAt: latest.recorded_at,
      sourceUpdatedAt: latest.source_updated_at,
      effectiveUpdatedAt,
      isStale: isOlderThanSevenDays(effectiveUpdatedAt, now),
      previousPrice: toFiniteNumber(trend?.previous_price),
      previousUnitPrice: toFiniteNumber(trend?.previous_unit_price),
      deltaPrevPct: toFiniteNumber(trend?.delta_prev_pct),
      delta30dAvgPct: toFiniteNumber(trend?.delta_30d_avg_pct),
      avgUnitPrice30d: toFiniteNumber(trend?.avg_unit_price_30d),
      minUnitPrice30d: toFiniteNumber(trend?.min_unit_price_30d),
      isRecentDrop: Boolean(trend?.is_recent_drop),
      is30dLow: Boolean(trend?.is_30d_low),
      isShrinkflation: Boolean(trend?.is_shrinkflation),
      quantityDeltaPct: toFiniteNumber(trend?.quantity_delta_pct),
      history30d,
    });
  }

  const sortedOffers = sortEanOffers(offers);
  const primaryCanonicalId = allCanonicalIds[0] ?? null;
  const primaryCanonical = primaryCanonicalId
    ? canonicalMetaById.get(primaryCanonicalId)
    : undefined;
  const matchedBy: EanMatchOrigin =
    hasDirectMatch && hasCanonicalMatch
      ? 'both'
      : hasCanonicalMatch
        ? 'canonical_ean'
        : 'direct_ean';

  const title =
    primaryCanonical?.canonical_name ??
    sortedOffers[0]?.rawName ??
    allProducts[0]?.raw_name ??
    normalizedEan;

  const brand =
    primaryCanonical?.brand ??
    sortedOffers.find((o) => o.brand)?.brand ??
    allProducts.find((p) => p.brand)?.brand ??
    null;

  const categoryName =
    primaryCanonical?.category ??
    sortedOffers.find((o) => o.categoryName)?.categoryName ??
    allProducts.find((p) => p.category_name)?.category_name ??
    null;

  const imageUrl =
    sortedOffers.find((o) => o.imageUrl)?.imageUrl ??
    allProducts.find((p) => p.image_url)?.image_url ??
    null;

  const baseUnit =
    primaryCanonical?.base_unit ??
    sortedOffers.find((o) => o.unitType)?.unitType ??
    allProducts.find((p) => p.unit_type)?.unit_type ??
    null;

  return {
    found: true,
    ean: normalizedEan,
    postalCode,
    matchedBy,
    canonicalProductId: primaryCanonicalId,
    title,
    brand,
    categoryName,
    imageUrl,
    baseUnit,
    offers: sortedOffers,
    aisleSummary: computeAisleSummary(sortedOffers),
    responseTimeMs: Math.round(performance.now() - startedAt),
  };
}

export type ReportAislePriceResult = {
  saved: true;
  ean: string;
  supermarketSlug: SupermarketSlug;
  postalCode: string;
  ingest: IngestResult;
  comparison: EanLookupResult;
};

function buildPackSizeTextFromMeta(
  netQuantity: number | null | undefined,
  unitType: UnitType | null | undefined,
): string | null {
  if (
    netQuantity === null ||
    netQuantity === undefined ||
    !Number.isFinite(netQuantity) ||
    netQuantity <= 0 ||
    !unitType
  ) {
    return null;
  }
  if (unitType === 'kg') {
    return netQuantity < 1
      ? `${Math.round(netQuantity * 1000 * 10) / 10} g`
      : `${netQuantity} kg`;
  }
  if (unitType === 'l') {
    return netQuantity < 1
      ? `${Math.round(netQuantity * 1000)} ml`
      : `${netQuantity} L`;
  }
  return `${Math.round(netQuantity)} ud`;
}

/**
 * Registra un precio visto en tienda en 1 toque desde `/escaner`:
 * - Valida EAN, CP, supermercado y anti-outliers (`0.2x..4.0x` respecto a la mediana del EAN).
 * - Persiste exclusivamente vía `ingestProducts()` con `data_origin = 'aisle_scanner'`.
 * - Vincula `canonical_product_id` si el EAN ya pertenece a un producto canónico.
 * - Devuelve la comparativa actualizada al instante.
 */
export async function reportAislePriceForEan(
  params: {
    ean: string;
    supermarketSlug: string;
    postalCode?: string;
    price: number | string;
    loyaltyPrice?: number | string | null;
    productName?: string | null;
    confirmOutlier?: boolean;
  },
  deps: { adminSupabase?: TypedSupabaseClient; now?: Date } = {},
): Promise<ReportAislePriceResult> {
  const candidates = buildEanLookupCandidates(params.ean);
  const normalizedEan = candidates[0]!;
  const postalCode = (params.postalCode ?? DEFAULT_POSTAL_CODE).trim();

  if (!isValidPostalCode(postalCode)) {
    throw new EanScannerServiceError(
      'Código postal inválido. Introduce exactamente 5 dígitos numéricos (ej. 28010).',
      400,
      'INVALID_POSTAL_CODE',
    );
  }

  const normalizedSlug = normalizeSupermarketSlugInput(params.supermarketSlug);
  if (!normalizedSlug || !isValidSupermarketSlug(normalizedSlug)) {
    throw new EanScannerServiceError(
      'Selecciona un supermercado válido de la lista.',
      400,
      'INVALID_SUPERMARKET',
    );
  }

  const price = parseNumericPrice(params.price);
  const loyaltyPrice = parseNumericPrice(params.loyaltyPrice);
  if (price === null) {
    throw new EanScannerServiceError(
      'Introduce un precio válido en euros (ej. 1,45).',
      400,
      'INVALID_PRICE',
    );
  }

  const adminSupabase = deps.adminSupabase ?? getSupabaseAdminClient();
  const now = deps.now ?? new Date();

  const existingLookup = await lookupProductByEan(
    { ean: normalizedEan, postalCode },
    { supabase: adminSupabase, now },
  );

  let referenceName = params.productName?.trim() || '';
  let referenceBrand: string | null = null;
  let referenceCategory: string | null = null;
  let referenceImageUrl: string | null = null;
  let referenceProductUrl: string | null = null;
  let referenceNetQuantity: number | null = null;
  let referenceUnitType: UnitType | null = null;
  let existingExternalSku: string | null = null;
  let canonicalProductId: string | null = null;

  if (existingLookup.found) {
    canonicalProductId = existingLookup.canonicalProductId;
    const sameChainOffer = existingLookup.offers.find(
      (offer) => offer.supermarket.slug === normalizedSlug,
    );
    const anyFormatOffer =
      sameChainOffer ??
      existingLookup.offers.find(
        (offer) => offer.netQuantity !== null && offer.unitType !== null,
      ) ??
      existingLookup.offers[0];

    existingExternalSku = sameChainOffer?.externalSku ?? null;
    referenceName =
      sameChainOffer?.rawName ??
      existingLookup.title ??
      referenceName;
    referenceBrand = sameChainOffer?.brand ?? existingLookup.brand;
    referenceCategory =
      sameChainOffer?.categoryName ?? existingLookup.categoryName;
    referenceImageUrl = sameChainOffer?.imageUrl ?? existingLookup.imageUrl;
    referenceProductUrl = sameChainOffer?.productUrl ?? null;
    referenceNetQuantity = anyFormatOffer?.netQuantity ?? null;
    referenceUnitType =
      anyFormatOffer?.unitType ?? existingLookup.baseUnit ?? null;

    // Si el supermercado no tenía precio en este CP pero sí ficha de producto con este EAN, reutilizar su SKU
    if (!existingExternalSku) {
      const { data: marketRow } = await adminSupabase
        .from('supermarkets')
        .select('id')
        .eq('slug', normalizedSlug)
        .single();
      if (marketRow?.id) {
        const { data: existingProd } = await adminSupabase
          .from('supermarket_products')
          .select('external_sku, raw_name, brand, category_name, image_url, product_url, net_quantity, unit_type')
          .eq('supermarket_id', marketRow.id)
          .in('ean_barcode', candidates)
          .limit(1);
        const match = existingProd?.[0];
        if (match) {
          existingExternalSku = match.external_sku;
          referenceName = match.raw_name || referenceName;
          referenceBrand = match.brand ?? referenceBrand;
          referenceCategory = match.category_name ?? referenceCategory;
          referenceImageUrl = match.image_url ?? referenceImageUrl;
          referenceProductUrl = match.product_url ?? referenceProductUrl;
          referenceNetQuantity =
            match.net_quantity !== null
              ? Number(match.net_quantity)
              : referenceNetQuantity;
          referenceUnitType = match.unit_type ?? referenceUnitType;
        }
      }
    }
  } else if (referenceName.length < 3) {
    throw new EanScannerServiceError(
      'Este EAN aún no está en el catálogo. Indica el nombre y formato del producto (ej. Café molido 250 g) para registrarlo.',
      400,
      'PRODUCT_NAME_REQUIRED',
    );
  }

  // Validación anti-outliers frente a las ofertas activas del EAN
  const benchmarkPrices = existingLookup.found
    ? existingLookup.offers.map((o) => o.price)
    : [];
  const benchmarkUnitPrices = existingLookup.found
    ? existingLookup.offers
        .map((o) => o.unitPrice)
        .filter((u): u is number => u !== null && Number.isFinite(u) && u > 0)
    : [];

  const outlierEval = evaluatePriceOutlier({
    price,
    loyaltyPrice,
    netQuantity: referenceNetQuantity,
    unitType: referenceUnitType,
    benchmarkPrices,
    benchmarkUnitPrices,
    benchmarkUnitType: existingLookup.found ? existingLookup.baseUnit : null,
  });

  if (!outlierEval.valid || outlierEval.hardError) {
    throw new EanScannerServiceError(
      outlierEval.hardError ?? 'El precio introducido no es válido.',
      400,
      'INVALID_PRICE',
    );
  }

  if (outlierEval.isOutlier && !params.confirmOutlier) {
    throw new EanScannerServiceError(
      outlierEval.reason ??
        'El precio introducido se desvía demasiado de la mediana actual de este producto.',
      422,
      'PRICE_OUTLIER',
      {
        benchmarkMedian: outlierEval.benchmarkMedian,
        minAllowed: outlierEval.minAllowed,
        maxAllowed: outlierEval.maxAllowed,
        comparedUnitType: outlierEval.comparedUnitType,
      },
    );
  }

  const externalId = existingExternalSku ?? `aisle:${normalizedEan}`;
  const packSizeText = buildPackSizeTextFromMeta(
    referenceNetQuantity,
    referenceUnitType,
  );

  const rawProduct: RawSupermarketProduct = {
    supermarketSlug: normalizedSlug,
    externalId,
    ean: normalizedEan,
    name: referenceName,
    brand: referenceBrand,
    price: round2(price),
    referencePrice: null,
    referenceFormat: null,
    packSizeText,
    categoryPath: referenceCategory,
    imageUrl: referenceImageUrl,
    productUrl: referenceProductUrl,
    postalCode,
    sourceUpdatedAt: now.toISOString(),
    dataOrigin: 'aisle_scanner',
    ...(loyaltyPrice !== null ? { loyaltyPrice: round2(loyaltyPrice) } : {}),
  };

  // Persistencia EXCLUSIVA vía `workers/lib/ingest.ts`
  const ingest = await ingestProducts(adminSupabase, [rawProduct], {
    supermarketSlug: normalizedSlug,
    postalCode,
    productsFetched: 1,
    defaultDataOrigin: 'aisle_scanner',
    now,
  });

  // Asegurar enlace inmediato con canonical_products si el EAN ya pertenecía a un grupo canónico
  if (canonicalProductId) {
    const { data: marketRow } = await adminSupabase
      .from('supermarkets')
      .select('id')
      .eq('slug', normalizedSlug)
      .single();

    if (marketRow?.id) {
      const { data: persisted } = await adminSupabase
        .from('supermarket_products')
        .select('id, canonical_product_id')
        .eq('supermarket_id', marketRow.id)
        .eq('external_sku', externalId)
        .limit(1);

      const prod = persisted?.[0];
      if (prod && prod.canonical_product_id !== canonicalProductId) {
        await adminSupabase.rpc('bulk_assign_canonical_products', {
          assignments: [
            {
              product_id: prod.id,
              canonical_product_id: canonicalProductId,
            },
          ],
        });
      }
    }
  }

  const comparison = await lookupProductByEan(
    { ean: normalizedEan, postalCode },
    { supabase: adminSupabase, now },
  );

  return {
    saved: true,
    ean: normalizedEan,
    supermarketSlug: normalizedSlug,
    postalCode,
    ingest,
    comparison,
  };
}
