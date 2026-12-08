import { normalizeSearchText, stripAccents } from '@/lib/normalizer';
import {
  computePricePer100gProtein,
  hasActiveNutritionFilters,
  matchesNutritionFilters,
  resolveNutritionFilters,
  resolveNutritionForProducts,
  type ProductNutritionSummary,
  type ResolvedNutritionFilters,
} from '@/lib/nutrition-service';
import {
  getSupabaseClient,
  type DataOrigin,
  type DataSource,
  type PriceRecord,
  type SupermarketSlug,
  type SyncRunStatus,
  type TypedSupabaseClient,
  type UnitType,
} from '@/lib/supabase';

export const DEFAULT_POSTAL_CODE = '28010';
export const STALE_DATA_MS = 7 * 24 * 60 * 60 * 1000;

const SUPERMARKET_ORDER: Record<string, number> = {
  mercadona: 0,
  dia: 1,
  bm: 2,
  ahorramas: 3,
  consum: 4,
  carrefour: 5,
  alcampo: 6,
  eci: 7,
  lidl: 8,
  aldi: 9,
};

/**
 * Etiqueta discreta en español para el origen de un registro de precio (`price_records.data_origin`).
 */
export function formatDataOriginLabel(
  origin: DataOrigin | string | null | undefined,
): string | null {
  switch (origin?.trim().toLowerCase()) {
    case 'ecommerce_api':
      return 'Tienda online';
    case 'aggregator_apify':
      return 'Catálogo web';
    case 'open_prices':
      return 'Open Prices';
    case 'web_catalog':
      return 'Catálogo web';
    case 'weekly_offer':
      return 'Oferta semanal';
    case 'receipt_ocr':
      return 'Ticket verificado';
    case 'aisle_scanner':
      return 'Precio en tienda';
    default:
      return null;
  }
}

/**
 * Etiqueta comercial del programa de fidelización para mostrar `loyalty_price`.
 */
export function formatLoyaltyCardLabel(
  supermarketSlug: string | null | undefined,
): string {
  switch (supermarketSlug?.trim().toLowerCase()) {
    case 'lidl':
      return 'Lidl Plus';
    case 'dia':
      return 'Club Dia';
    case 'consum':
      return 'Mundo Consum';
    case 'carrefour':
      return 'Club Carrefour';
    case 'bm':
      return 'Cuenta BM';
    case 'alcampo':
      return 'Club Alcampo';
    case 'eci':
      return 'Tarjeta ECI';
    default:
      return 'Precio Club';
  }
}

export type SearchMode = 'empty' | 'ean' | 'text' | 'raw_name';

export type FreshnessItem = {
  slug: SupermarketSlug | string;
  name: string;
  dataSource: DataSource | string;
  postalCode: string;
  hasZone: boolean;
  lastRecordedAt: string | null;
  lastSyncRunAt?: string | null;
  lastSyncStatus?: SyncRunStatus | null;
  productsSynced?: number | null;
};

export type SyncRunSummaryRow = {
  supermarket_slug: string;
  status: SyncRunStatus;
  started_at: string;
  finished_at: string | null;
  products_upserted: number;
};

export type SearchProductItem = {
  id: string;
  externalSku: string;
  eanBarcode: string | null;
  brand?: string | null;
  canonicalProductId?: string | null;
  rawName: string;
  categoryName: string | null;
  imageUrl: string | null;
  productUrl: string | null;
  netQuantity: number | null;
  unitType: UnitType | null;
  formattedFormat: string;
  price: number;
  unitPrice: number | null;
  loyaltyPrice?: number | null;
  validUntil?: string | null;
  recordedAt: string | null;
  sourceUpdatedAt: string | null;
  effectiveUpdatedAt: string | null;
  isStale: boolean;
  dataOrigin?: DataOrigin | string | null;
  nutrition?: ProductNutritionSummary | null;
  pricePer100gProtein?: number | null;
  supermarket: {
    slug: SupermarketSlug | string;
    name: string;
    dataSource: DataSource | string;
  };
};

export type CanonicalMeta = {
  id: string;
  canonical_key: string;
  canonical_name: string;
  brand: string | null;
  category: string | null;
  base_unit: UnitType | null;
  ean: string | null;
};

export type SearchCanonicalGroup = {
  groupId: string;
  canonicalProductId: string | null;
  canonicalName: string;
  brand: string | null;
  categoryName: string | null;
  imageUrl: string | null;
  ean: string | null;
  baseUnit: UnitType | null;
  supermarketCount: number;
  supermarkets: Array<{ slug: string; name: string }>;
  bestPrice: number;
  bestUnitPrice: number | null;
  worstUnitPrice: number | null;
  savingsUnitAmount: number | null;
  savingsPercentage: number | null;
  hasStaleOffer: boolean;
  nutrition?: ProductNutritionSummary | null;
  bestPricePer100gProtein?: number | null;
  offers: SearchProductItem[];
};

export type SearchResponse = {
  postalCode: string;
  query: string;
  normalizedQuery: string;
  searchMode: SearchMode;
  totalResults: number;
  totalGroups: number;
  multiSupermarketGroups: number;
  activeFilters?: ResolvedNutritionFilters;
  freshness: FreshnessItem[];
  groups: SearchCanonicalGroup[];
  results: SearchProductItem[];
};

export function isValidPostalCode(value: string): boolean {
  return /^\d{5}$/.test(value.trim());
}

export function isEanQuery(value: string): boolean {
  return /^\d{8,14}$/.test(value.trim());
}

function escapeIlikeToken(token: string): string {
  return token.replace(/[\\%_]/g, (match) => `\\${match}`);
}

export function buildSearchTokens(query: string): {
  mode: SearchMode;
  normalizedQuery: string;
  tokens: string[];
} {
  const trimmed = query.trim();
  if (!trimmed) {
    return { mode: 'empty', normalizedQuery: '', tokens: [] };
  }

  if (isEanQuery(trimmed)) {
    return { mode: 'ean', normalizedQuery: trimmed, tokens: [trimmed] };
  }

  const normalized = normalizeSearchText(trimmed);
  if (normalized) {
    const tokens = normalized.split(/\s+/).filter(Boolean);
    return { mode: 'text', normalizedQuery: normalized, tokens };
  }

  const fallback = stripAccents(trimmed.toLowerCase())
    .replace(/[^a-z0-9.,\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const fallbackTokens = fallback.split(/\s+/).filter(Boolean);
  return {
    mode: fallbackTokens.length > 0 ? 'raw_name' : 'empty',
    normalizedQuery: fallback,
    tokens: fallbackTokens,
  };
}

function formatEsDecimal(value: number, maxFractionDigits = 2): string {
  const rounded =
    Math.round(value * 10 ** maxFractionDigits) / 10 ** maxFractionDigits;
  return new Intl.NumberFormat('es-ES', {
    minimumFractionDigits: 0,
    maximumFractionDigits: maxFractionDigits,
  }).format(rounded);
}

/**
 * Formatea `net_quantity` + `unit_type` de forma legible para humanos:
 * `< 1 kg` en gramos (`25 g`, `0,4 g`), `< 1 l` en `ml` (`330 ml`, `750 ml`).
 */
export function formatNetQuantity(
  netQuantity: number | null | undefined,
  unitType: UnitType | string | null | undefined,
): string {
  if (
    netQuantity === null ||
    netQuantity === undefined ||
    !Number.isFinite(netQuantity) ||
    netQuantity <= 0 ||
    !unitType
  ) {
    return '—';
  }

  const normalizedUnit = unitType.toLowerCase();
  if (normalizedUnit === 'kg') {
    if (netQuantity < 1) {
      const grams = netQuantity * 1000;
      return `${formatEsDecimal(grams, 1)} g`;
    }
    return `${formatEsDecimal(netQuantity, 2)} kg`;
  }

  if (normalizedUnit === 'l') {
    if (netQuantity < 1) {
      const ml = netQuantity * 1000;
      return `${formatEsDecimal(ml, 0)} ml`;
    }
    return `${formatEsDecimal(netQuantity, 2)} L`;
  }

  if (normalizedUnit === 'ud') {
    return `${formatEsDecimal(netQuantity, 0)} ud`;
  }

  return `${formatEsDecimal(netQuantity, 2)} ${unitType}`;
}

export function formatUnitLabel(unitType: UnitType | string | null): string {
  switch (unitType?.toLowerCase()) {
    case 'kg':
      return '€/kg';
    case 'l':
      return '€/L';
    case 'ud':
      return '€/ud';
    default:
      return '€/ud';
  }
}

export function formatEuro(value: number, fractionDigits = 2): string {
  return new Intl.NumberFormat('es-ES', {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(value);
}

export function isOlderThanSevenDays(
  isoTimestamp: string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!isoTimestamp) {
    return false;
  }
  const ms = Date.parse(isoTimestamp);
  if (!Number.isFinite(ms)) {
    return false;
  }
  return now.getTime() - ms > STALE_DATA_MS;
}

/**
 * Devuelve `true` si un registro de precio está vigente (`valid_until` nulo o >= `now`).
 */
export function isPriceRecordValid(
  validUntil: string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!validUntil) {
    return true;
  }
  const ms = Date.parse(validUntil);
  if (!Number.isFinite(ms)) {
    return true;
  }
  return ms >= now.getTime();
}

/**
 * Conserva únicamente el registro de precio vigente más reciente (`recorded_at DESC`)
 * por cada par `(supermarket_product_id, store_zone_id)`.
 */
export function selectLatestPriceRecords<
  T extends Pick<
    PriceRecord,
    'supermarket_product_id' | 'store_zone_id' | 'recorded_at'
  > & { valid_until?: string | null },
>(records: T[], now: Date = new Date()): Map<string, T> {
  const sorted = [...records]
    .filter((record) => isPriceRecordValid(record.valid_until, now))
    .sort((a, b) => {
      const aMs = a.recorded_at ? Date.parse(a.recorded_at) : 0;
      const bMs = b.recorded_at ? Date.parse(b.recorded_at) : 0;
      return bMs - aMs;
    });

  const latestByKey = new Map<string, T>();
  for (const record of sorted) {
    if (!record.supermarket_product_id || !record.store_zone_id) {
      continue;
    }
    const key = `${record.supermarket_product_id}:${record.store_zone_id}`;
    if (!latestByKey.has(key)) {
      latestByKey.set(key, record);
    }
  }

  return latestByKey;
}

/**
 * Ordena resultados por `unitPrice ASC` (`null` al final), desempate `price ASC` y `rawName ASC`.
 */
export function sortSearchItems(
  items: SearchProductItem[],
): SearchProductItem[] {
  return [...items].sort((a, b) => {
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

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/**
 * Agrupa resultados por `canonicalProductId`, ordena las ofertas internas por `unitPrice ASC`,
 * calcula el mejor precio unitario y el ahorro frente a la oferta más cara del grupo,
 * y ordena los grupos priorizando comparativas multi-supermercado por `bestUnitPrice ASC`.
 */
export function groupSearchItemsByCanonical(
  items: SearchProductItem[],
  canonicalMetaById: Map<string, CanonicalMeta> = new Map(),
): SearchCanonicalGroup[] {
  const buckets = new Map<string, SearchProductItem[]>();

  for (const item of items) {
    const key = item.canonicalProductId
      ? item.canonicalProductId
      : `single:${item.id}`;
    const list = buckets.get(key) ?? [];
    list.push(item);
    buckets.set(key, list);
  }

  const groups: SearchCanonicalGroup[] = [];

  for (const [groupId, rawOffers] of buckets.entries()) {
    const offers = sortSearchItems(rawOffers);
    const first = offers[0]!;
    const canonicalId = first.canonicalProductId ?? null;
    const meta = canonicalId ? canonicalMetaById.get(canonicalId) : undefined;

    const seenMarkets = new Map<string, { slug: string; name: string }>();
    for (const offer of offers) {
      if (!seenMarkets.has(offer.supermarket.slug)) {
        seenMarkets.set(offer.supermarket.slug, {
          slug: offer.supermarket.slug,
          name: offer.supermarket.name,
        });
      }
    }

    const validUnitPrices = offers
      .map((o) => o.unitPrice)
      .filter((u): u is number => u !== null && Number.isFinite(u) && u > 0);
    const bestUnitPrice =
      validUnitPrices.length > 0 ? Math.min(...validUnitPrices) : null;
    const worstUnitPrice =
      validUnitPrices.length > 0 ? Math.max(...validUnitPrices) : null;

    const bestPrice = Math.min(...offers.map((o) => o.price));

    let savingsUnitAmount: number | null = null;
    let savingsPercentage: number | null = null;
    if (
      seenMarkets.size >= 2 &&
      bestUnitPrice !== null &&
      worstUnitPrice !== null &&
      worstUnitPrice > bestUnitPrice
    ) {
      savingsUnitAmount = round4(worstUnitPrice - bestUnitPrice);
      savingsPercentage = Math.round(
        ((worstUnitPrice - bestUnitPrice) / worstUnitPrice) * 100,
      );
    }

    const proteinPrices = offers
      .map((o) => o.pricePer100gProtein)
      .filter((p): p is number => typeof p === 'number' && Number.isFinite(p) && p > 0);
    const bestPricePer100gProtein =
      proteinPrices.length > 0 ? Math.min(...proteinPrices) : null;
    const groupNutrition =
      offers.find((o) => o.nutrition?.origin === 'direct')?.nutrition ??
      offers.find((o) => o.nutrition)?.nutrition ??
      null;

    groups.push({
      groupId,
      canonicalProductId: canonicalId,
      canonicalName: meta?.canonical_name ?? first.rawName,
      brand:
        meta?.brand ??
        offers.find((o) => o.brand)?.brand ??
        null,
      categoryName: meta?.category ?? first.categoryName,
      imageUrl: offers.find((o) => o.imageUrl)?.imageUrl ?? null,
      ean: meta?.ean ?? offers.find((o) => o.eanBarcode)?.eanBarcode ?? null,
      baseUnit: meta?.base_unit ?? first.unitType,
      supermarketCount: seenMarkets.size,
      supermarkets: Array.from(seenMarkets.values()),
      bestPrice,
      bestUnitPrice,
      worstUnitPrice,
      savingsUnitAmount,
      savingsPercentage,
      hasStaleOffer: offers.some((o) => o.isStale),
      nutrition: groupNutrition,
      bestPricePer100gProtein,
      offers,
    });
  }

  return groups.sort((a, b) => {
    const aMulti = a.supermarketCount >= 2 ? 0 : 1;
    const bMulti = b.supermarketCount >= 2 ? 0 : 1;
    if (aMulti !== bMulti) {
      return aMulti - bMulti;
    }

    const aHas = a.bestUnitPrice !== null && Number.isFinite(a.bestUnitPrice);
    const bHas = b.bestUnitPrice !== null && Number.isFinite(b.bestUnitPrice);
    if (aHas && bHas && a.bestUnitPrice !== b.bestUnitPrice) {
      return (a.bestUnitPrice as number) - (b.bestUnitPrice as number);
    }
    if (aHas !== bHas) {
      return aHas ? -1 : 1;
    }
    if (a.bestPrice !== b.bestPrice) {
      return a.bestPrice - b.bestPrice;
    }
    return a.canonicalName.localeCompare(b.canonicalName, 'es');
  });
}

/**
 * Combina las ejecuciones reales de `sync_runs` (priorizando el último run `ok`)
 * con el respaldo de `price_records.recorded_at` para cadenas sin `sync_runs`.
 */
export function resolveFreshnessFromSyncRuns(params: {
  market: { slug: string; name: string; data_source: string };
  postalCode: string;
  hasZone: boolean;
  syncRuns: SyncRunSummaryRow[];
  fallbackPriceRecordedAt: string | null;
  catalogProductCount?: number | null;
}): FreshnessItem {
  const {
    market,
    postalCode,
    hasZone,
    syncRuns,
    fallbackPriceRecordedAt,
    catalogProductCount,
  } = params;

  const marketRuns = [...syncRuns]
    .filter((r) => r.supermarket_slug === market.slug)
    .sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at));

  const latestAny = marketRuns[0] ?? null;
  const okRuns = marketRuns.filter((r) => r.status === 'ok');
  const latestOk = okRuns[0] ?? null;
  const maxOkUpserted = okRuns.reduce(
    (max, r) => Math.max(max, r.products_upserted),
    0,
  );
  const lastSyncRunAt = latestOk
    ? (latestOk.finished_at ?? latestOk.started_at)
    : null;
  const productsSynced =
    typeof catalogProductCount === 'number' && catalogProductCount > 0
      ? catalogProductCount
      : latestOk
        ? Math.max(latestOk.products_upserted, maxOkUpserted)
        : null;

  return {
    slug: market.slug,
    name: market.name,
    dataSource: market.data_source,
    postalCode,
    hasZone: hasZone || Boolean(latestOk),
    lastRecordedAt: lastSyncRunAt ?? fallbackPriceRecordedAt ?? null,
    lastSyncRunAt,
    lastSyncStatus: latestAny?.status ?? null,
    productsSynced,
  };
}

/**
 * Consulta la frescura real por supermercado alimentada desde `sync_runs` (`status = 'ok'`)
 * con respaldo en `price_records` para cadenas heredadas sin ejecuciones en `sync_runs`.
 */
export async function fetchSupermarketFreshness(
  supabase: TypedSupabaseClient,
  postalCode: string,
): Promise<{
  supermarkets: Array<{
    id: string;
    slug: string;
    name: string;
    data_source: string;
  }>;
  zones: Array<{
    id: string;
    supermarket_id: string | null;
    postal_code: string;
    external_store_id: string | null;
  }>;
  freshness: FreshnessItem[];
}> {
  const [supermarketsRes, zonesRes, syncRunsRes] = await Promise.all([
    supabase.from('supermarkets').select('id, slug, name, data_source'),
    supabase
      .from('store_zones')
      .select('id, supermarket_id, postal_code, external_store_id')
      .eq('postal_code', postalCode),
    supabase
      .from('sync_runs')
      .select(
        'supermarket_slug, status, started_at, finished_at, products_upserted',
      )
      .eq('postal_code', postalCode)
      .order('started_at', { ascending: false })
      .limit(50),
  ]);

  if (supermarketsRes.error) {
    throw new Error(
      `Error cargando supermercados: ${supermarketsRes.error.message}`,
    );
  }
  if (zonesRes.error) {
    throw new Error(
      `Error cargando zonas para CP ${postalCode}: ${zonesRes.error.message}`,
    );
  }
  if (syncRunsRes.error) {
    throw new Error(
      `Error cargando sync_runs para CP ${postalCode}: ${syncRunsRes.error.message}`,
    );
  }

  const supermarkets = [...(supermarketsRes.data ?? [])].sort(
    (a, b) =>
      (SUPERMARKET_ORDER[a.slug] ?? 99) - (SUPERMARKET_ORDER[b.slug] ?? 99),
  );
  const zones = zonesRes.data ?? [];
  const syncRuns = (syncRunsRes.data ?? []) as SyncRunSummaryRow[];
  const zoneBySupermarketId = new Map(
    zones
      .filter((z) => z.supermarket_id)
      .map((z) => [z.supermarket_id as string, z]),
  );

  const freshness: FreshnessItem[] = await Promise.all(
    supermarkets.map(async (market) => {
      const zone = zoneBySupermarketId.get(market.id);
      const hasOkSyncRun = syncRuns.some(
        (r) => r.supermarket_slug === market.slug && r.status === 'ok',
      );

      let fallbackPriceRecordedAt: string | null = null;
      if (!hasOkSyncRun && zone) {
        const { data: latestRow, error: latestError } = await supabase
          .from('price_records')
          .select('recorded_at')
          .eq('store_zone_id', zone.id)
          .order('recorded_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (latestError) {
          throw new Error(
            `Error consultando frescura de ${market.slug}: ${latestError.message}`,
          );
        }
        fallbackPriceRecordedAt = latestRow?.recorded_at ?? null;
      }

      const { count: catalogProductCount, error: countError } = await supabase
        .from('supermarket_products')
        .select('id', { count: 'exact', head: true })
        .eq('supermarket_id', market.id);

      if (countError) {
        throw new Error(
          `Error contando productos de ${market.slug}: ${countError.message}`,
        );
      }

      return resolveFreshnessFromSyncRuns({
        market,
        postalCode,
        hasZone: Boolean(zone),
        syncRuns,
        fallbackPriceRecordedAt,
        catalogProductCount: catalogProductCount ?? null,
      });
    }),
  );

  return { supermarkets, zones, freshness };
}

/**
 * Ejecuta la consulta de frescura por supermercado y búsqueda comparativa por código postal,
 * enriqueciendo opcionalmente con nutrición y aplicando filtros de dieta/alérgenos desde `product_nutrition`.
 */
export async function executeProductSearch(
  params: {
    query: string;
    postalCode: string;
    diet?: string[] | string | null;
    excludeAllergens?: string[] | string | null;
    maxNutriscore?: string | null;
  },
  deps: { supabase?: TypedSupabaseClient; now?: Date } = {},
): Promise<SearchResponse> {
  const supabase = deps.supabase ?? getSupabaseClient();
  const now = deps.now ?? new Date();
  const postalCode = params.postalCode.trim();
  const rawQuery = params.query.trim();

  const { mode, normalizedQuery, tokens } = buildSearchTokens(rawQuery);
  const activeFilters = resolveNutritionFilters({
    diet: params.diet,
    excludeAllergens: params.excludeAllergens,
    maxNutriscore: params.maxNutriscore,
  });
  const hasNutritionFilters = hasActiveNutritionFilters(activeFilters);

  const { supermarkets, zones, freshness } = await fetchSupermarketFreshness(
    supabase,
    postalCode,
  );

  const supermarketById = new Map(supermarkets.map((s) => [s.id, s]));
  const zoneBySupermarketId = new Map(
    zones
      .filter((z) => z.supermarket_id)
      .map((z) => [z.supermarket_id as string, z]),
  );

  const activeZones = zones;
  if ((mode === 'empty' && !hasNutritionFilters) || activeZones.length === 0) {
    return {
      postalCode,
      query: rawQuery,
      normalizedQuery,
      searchMode: mode,
      totalResults: 0,
      totalGroups: 0,
      multiSupermarketGroups: 0,
      activeFilters,
      freshness,
      groups: [],
      results: [],
    };
  }

  const activeSupermarketIds = activeZones
    .map((z) => z.supermarket_id)
    .filter((id): id is string => Boolean(id));
  const activeZoneIds = activeZones.map((z) => z.id);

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

  const PRODUCT_SELECT =
    'id, supermarket_id, external_sku, ean_barcode, brand, canonical_product_id, raw_name, category_name, image_url, product_url, net_quantity, unit_type';

  const productsById = new Map<string, ProductQueryRow>();

  if (mode === 'empty' && hasNutritionFilters) {
    // Búsqueda guiada únicamente por filtros dietéticos/alérgenos usando índices GIN de product_nutrition
    let nutQuery = supabase
      .from('product_nutrition')
      .select('ean')
      .limit(120);

    if (activeFilters.dietLabels.length > 0) {
      nutQuery = nutQuery.contains('diet_labels', activeFilters.dietLabels);
    }
    if (activeFilters.maxNutriscore) {
      const allowedGrades = ['a', 'b', 'c', 'd', 'e'].slice(
        0,
        ['a', 'b', 'c', 'd', 'e'].indexOf(activeFilters.maxNutriscore) + 1,
      );
      nutQuery = nutQuery.in('nutriscore_grade', allowedGrades);
    }
    if (activeFilters.excludeAllergens.length > 0) {
      nutQuery = nutQuery.or(
        'ingredients_text.not.is.null,proteins_100g.not.is.null,energy_kcal_100g.not.is.null',
      );
    }

    const { data: matchedNutRows, error: nutError } = await nutQuery;
    if (nutError) {
      throw new Error(`Error filtrando nutrición: ${nutError.message}`);
    }
    const candidateEans = Array.from(
      new Set((matchedNutRows ?? []).map((r) => r.ean).filter(Boolean)),
    );

    if (candidateEans.length > 0) {
      const [directProdsRes, canonMatchesRes] = await Promise.all([
        supabase
          .from('supermarket_products')
          .select(PRODUCT_SELECT)
          .in('supermarket_id', activeSupermarketIds)
          .in('ean_barcode', candidateEans)
          .limit(200),
        supabase
          .from('canonical_products')
          .select('id')
          .in('ean', candidateEans)
          .limit(120),
      ]);

      if (directProdsRes.error) {
        throw new Error(
          `Error buscando productos por EAN nutricional: ${directProdsRes.error.message}`,
        );
      }
      for (const row of (directProdsRes.data ?? []) as ProductQueryRow[]) {
        productsById.set(row.id, row);
      }

      const canonIdsFromNut = (canonMatchesRes.data ?? []).map((c) => c.id);
      if (canonIdsFromNut.length > 0) {
        const { data: canonProds } = await supabase
          .from('supermarket_products')
          .select(PRODUCT_SELECT)
          .in('supermarket_id', activeSupermarketIds)
          .in('canonical_product_id', canonIdsFromNut)
          .limit(200);
        for (const row of (canonProds ?? []) as ProductQueryRow[]) {
          productsById.set(row.id, row);
        }
      }
    }
  } else {
    // Consultar por supermercado en paralelo para evitar que un catálogo grande desplace a otros en búsquedas amplias
    const perMarketMatches = await Promise.all(
      activeSupermarketIds.map(async (marketId) => {
        let productQuery = supabase
          .from('supermarket_products')
          .select(PRODUCT_SELECT)
          .eq('supermarket_id', marketId)
          .limit(80);

        if (mode === 'ean') {
          productQuery = productQuery.eq('ean_barcode', normalizedQuery);
        } else if (mode === 'text') {
          for (const token of tokens) {
            productQuery = productQuery.ilike(
              'normalized_search_text',
              `%${escapeIlikeToken(token)}%`,
            );
          }
        } else if (mode === 'raw_name') {
          for (const token of tokens) {
            productQuery = productQuery.ilike(
              'raw_name',
              `%${escapeIlikeToken(token)}%`,
            );
          }
        }

        const { data, error } = await productQuery;
        if (error) {
          throw new Error(`Error buscando productos: ${error.message}`);
        }
        return (data ?? []) as ProductQueryRow[];
      }),
    );

    for (const batch of perMarketMatches) {
      for (const row of batch) {
        productsById.set(row.id, row);
      }
    }
  }

  if (productsById.size === 0) {
    return {
      postalCode,
      query: rawQuery,
      normalizedQuery,
      searchMode: mode,
      totalResults: 0,
      totalGroups: 0,
      multiSupermarketGroups: 0,
      activeFilters,
      freshness,
      groups: [],
      results: [],
    };
  }

  // Enriquecer con ofertas hermanas de los mismos canonical_product_id en todos los supermercados activos
  const matchedCanonicalIds = Array.from(
    new Set(
      Array.from(productsById.values())
        .map((p) => p.canonical_product_id)
        .filter((id): id is string => Boolean(id)),
    ),
  );

  const canonicalMetaById = new Map<string, CanonicalMeta>();

  if (matchedCanonicalIds.length > 0) {
    const [siblingsRes, canonicalsRes] = await Promise.all([
      supabase
        .from('supermarket_products')
        .select(PRODUCT_SELECT)
        .in('supermarket_id', activeSupermarketIds)
        .in('canonical_product_id', matchedCanonicalIds)
        .limit(600),
      supabase
        .from('canonical_products')
        .select(
          'id, canonical_key, canonical_name, brand, category, base_unit, ean',
        )
        .in('id', matchedCanonicalIds),
    ]);

    if (siblingsRes.error) {
      throw new Error(
        `Error cargando ofertas equivalentes: ${siblingsRes.error.message}`,
      );
    }
    if (canonicalsRes.error) {
      throw new Error(
        `Error cargando metadatos canónicos: ${canonicalsRes.error.message}`,
      );
    }

    for (const sibling of (siblingsRes.data ?? []) as ProductQueryRow[]) {
      productsById.set(sibling.id, sibling);
    }
    for (const canon of (canonicalsRes.data ?? []) as CanonicalMeta[]) {
      canonicalMetaById.set(canon.id, canon);
    }
  }

  const products = Array.from(productsById.values());
  const productIds = products.map((p) => p.id);
  const canonicalEanById = new Map<string, string | null>(
    Array.from(canonicalMetaById.entries()).map(([id, meta]) => [id, meta.ean]),
  );

  // Cargar price_records vigentes en lotes de 150 IDs y nutrición por PK en paralelo (cero llamadas externas)
  const nowIso = now.toISOString();
  const PRICE_BATCH_SIZE = 150;

  const loadPriceRows = async () => {
    const rows: Array<
      Pick<
        PriceRecord,
        | 'id'
        | 'supermarket_product_id'
        | 'store_zone_id'
        | 'price'
        | 'unit_price'
        | 'loyalty_price'
        | 'valid_until'
        | 'data_origin'
        | 'source_updated_at'
        | 'recorded_at'
      >
    > = [];

    for (let i = 0; i < productIds.length; i += PRICE_BATCH_SIZE) {
      const idBatch = productIds.slice(i, i + PRICE_BATCH_SIZE);
      const { data: batchRows, error: pricesError } = await supabase
        .from('price_records')
        .select(
          'id, supermarket_product_id, store_zone_id, price, unit_price, loyalty_price, valid_until, data_origin, source_updated_at, recorded_at',
        )
        .in('store_zone_id', activeZoneIds)
        .in('supermarket_product_id', idBatch)
        .or(`valid_until.is.null,valid_until.gte.${nowIso}`)
        .order('recorded_at', { ascending: false });

      if (pricesError) {
        throw new Error(`Error cargando precios: ${pricesError.message}`);
      }
      if (batchRows) {
        rows.push(...batchRows);
      }
    }
    return rows;
  };

  const [priceRows, nutritionByProductId] = await Promise.all([
    loadPriceRows(),
    resolveNutritionForProducts({
      products,
      canonicalEanById,
      supabase,
    }),
  ]);

  const latestPrices = selectLatestPriceRecords(priceRows, now);
  const items: SearchProductItem[] = [];

  for (const product of products) {
    if (!product.supermarket_id) {
      continue;
    }
    const market = supermarketById.get(product.supermarket_id);
    const zone = zoneBySupermarketId.get(product.supermarket_id);
    if (!market || !zone) {
      continue;
    }

    const latestPrice = latestPrices.get(`${product.id}:${zone.id}`);
    if (!latestPrice) {
      continue;
    }

    const nutrition = nutritionByProductId.get(product.id) ?? null;
    if (
      hasNutritionFilters &&
      !matchesNutritionFilters(nutrition, activeFilters)
    ) {
      continue;
    }

    const netQuantity =
      product.net_quantity === null ? null : Number(product.net_quantity);
    const unitPrice =
      latestPrice.unit_price === null ? null : Number(latestPrice.unit_price);
    const effectiveUpdatedAt =
      latestPrice.source_updated_at ?? latestPrice.recorded_at ?? null;
    const pricePer100gProtein = computePricePer100gProtein({
      unitPrice,
      unitType: product.unit_type,
      proteins100g: nutrition?.proteins100g ?? null,
    });

    items.push({
      id: product.id,
      externalSku: product.external_sku,
      eanBarcode: product.ean_barcode,
      brand: product.brand,
      canonicalProductId: product.canonical_product_id,
      rawName: product.raw_name,
      categoryName: product.category_name,
      imageUrl: product.image_url,
      productUrl: product.product_url,
      netQuantity,
      unitType: product.unit_type,
      formattedFormat: formatNetQuantity(netQuantity, product.unit_type),
      price: Number(latestPrice.price),
      unitPrice,
      loyaltyPrice:
        latestPrice.loyalty_price === null ||
        latestPrice.loyalty_price === undefined
          ? null
          : Number(latestPrice.loyalty_price),
      validUntil: latestPrice.valid_until ?? null,
      recordedAt: latestPrice.recorded_at,
      sourceUpdatedAt: latestPrice.source_updated_at,
      effectiveUpdatedAt,
      isStale: isOlderThanSevenDays(effectiveUpdatedAt, now),
      dataOrigin: latestPrice.data_origin ?? null,
      nutrition,
      pricePer100gProtein,
      supermarket: {
        slug: market.slug,
        name: market.name,
        dataSource: market.data_source,
      },
    });
  }

  const sorted = sortSearchItems(items);
  const groups = groupSearchItemsByCanonical(sorted, canonicalMetaById);
  const multiSupermarketGroups = groups.filter(
    (g) => g.supermarketCount >= 2,
  ).length;

  return {
    postalCode,
    query: rawQuery,
    normalizedQuery,
    searchMode: mode,
    totalResults: sorted.length,
    totalGroups: groups.length,
    multiSupermarketGroups,
    activeFilters,
    freshness,
    groups,
    results: sorted,
  };
}
