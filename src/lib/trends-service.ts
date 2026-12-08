import {
  DEFAULT_CATEGORY_COLOR,
  evaluateSubstituteEligibility,
} from '@/lib/custom-categories-service';
import {
  DEFAULT_POSTAL_CODE,
  formatNetQuantity,
  groupSearchItemsByCanonical,
  isOlderThanSevenDays,
  isPriceRecordValid,
  selectLatestPriceRecords,
  type CanonicalMeta,
  type SearchCanonicalGroup,
  type SearchProductItem,
} from '@/lib/search-service';
import {
  getSupabaseClient,
  type DataOrigin,
  type ProductPriceTrendRow,
  type PromoType,
  type QualityTier,
  type SupermarketSlug,
  type TypedSupabaseClient,
  type UnitType,
} from '@/lib/supabase';

export type SparklineWindowDays = 30 | 90;

export type PriceHistoryPoint = {
  recordedAt: string;
  price: number;
  unitPrice: number | null;
  baseQuantity: number | null;
};

export type TrendRadarItem = {
  productId: string;
  storeZoneId: string;
  rawName: string;
  brand: string | null;
  categoryName: string | null;
  imageUrl: string | null;
  productUrl: string | null;
  unitType: UnitType | null;
  currentPrice: number;
  currentUnitPrice: number | null;
  currentBaseQuantity: number | null;
  formattedFormat: string;
  previousPrice: number | null;
  previousUnitPrice: number | null;
  previousBaseQuantity: number | null;
  previousFormattedFormat: string | null;
  deltaPrevPct: number | null;
  delta30dAvgPct: number | null;
  avgUnitPrice30d: number | null;
  minUnitPrice30d: number | null;
  isRecentDrop: boolean;
  is30dLow: boolean;
  isShrinkflation: boolean;
  quantityDeltaPct: number | null;
  loyaltyPrice: number | null;
  promoType: PromoType | string | null;
  promoMinUnits: number | null;
  validUntil: string | null;
  dataOrigin?: DataOrigin | string | null;
  lastUpdatedAt: string;
  supermarket: {
    slug: SupermarketSlug | string;
    name: string;
  };
  history30d: PriceHistoryPoint[];
  history90d: PriceHistoryPoint[];
};

export type PersonalWatchAlert = TrendRadarItem & {
  watchlistTargetUnitPrice: number | null;
  watchlistMinDropPercent: number | null;
  meetsTargetPrice: boolean;
  meetsDropThreshold: boolean;
  source: 'watchlist' | 'group' | 'list';
};

export type StockpileGroupMembership = {
  categoryId: string;
  categoryName: string;
  colorHex: string | null;
  isNonPerishable: boolean;
  maxPackSize: number | null;
  productId: string;
  qualityTier: QualityTier;
  maxAcceptableUnitPrice: number | null;
};

export type StockpileRadarAlert = TrendRadarItem & {
  categoryId: string;
  categoryName: string;
  categoryColorHex: string;
  qualityTier: QualityTier;
  recommendedMaxPackSize: number | null;
};

export type OffersPageData = {
  postalCode: string;
  isAuthenticated: boolean;
  marketDrops: TrendRadarItem[];
  shrinkflationAlerts: TrendRadarItem[];
  personalDrops: PersonalWatchAlert[];
  stockpileAlerts: StockpileRadarAlert[];
  crossStoreHighlights: SearchCanonicalGroup[];
  stats: {
    dropsCount: number;
    shrinkflationCount: number;
    personalTrackedCount: number;
    stockpileCount: number;
    nonPerishableGroupsCount: number;
    crossStoreHighlightsCount: number;
  };
};

export type WatchlistRule = {
  supermarket_product_id: string | null;
  target_unit_price: number | null;
  min_drop_percent: number | null;
  is_active: boolean;
};

export type ProductMetadataRow = {
  id: string;
  supermarket_id: string | null;
  raw_name: string;
  brand: string | null;
  category_name: string | null;
  image_url: string | null;
  product_url: string | null;
  net_quantity: number | null;
  unit_type: UnitType | null;
};

export type SupermarketMetaRow = {
  id: string;
  slug: SupermarketSlug | string;
  name: string;
};

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function toFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

/**
 * Detector determinista de reduflación:
 * mismo o mayor precio de envase (`currentPrice >= previousPrice`)
 * con menor cantidad neta en unidad base (`currentBaseQuantity < previousBaseQuantity`).
 */
export function detectShrinkflation(params: {
  currentPrice: number;
  previousPrice: number | null;
  currentBaseQuantity: number | null;
  previousBaseQuantity: number | null;
}): { isShrinkflation: boolean; quantityDeltaPct: number | null } {
  const {
    currentPrice,
    previousPrice,
    currentBaseQuantity,
    previousBaseQuantity,
  } = params;

  if (
    previousPrice === null ||
    currentBaseQuantity === null ||
    previousBaseQuantity === null ||
    previousBaseQuantity <= 0 ||
    currentBaseQuantity <= 0
  ) {
    return { isShrinkflation: false, quantityDeltaPct: null };
  }

  const quantityDeltaPct = round2(
    ((currentBaseQuantity - previousBaseQuantity) / previousBaseQuantity) * 100,
  );
  const isShrinkflation =
    currentBaseQuantity < previousBaseQuantity && currentPrice >= previousPrice;

  return { isShrinkflation, quantityDeltaPct };
}

/**
 * Filtra y ordena cronológicamente (`recordedAt ASC`) una serie histórica de precios
 * para ventanas de 30 o 90 días.
 */
export function sliceHistoryByDays(
  points: PriceHistoryPoint[],
  windowDays: SparklineWindowDays,
  now: Date = new Date(),
): PriceHistoryPoint[] {
  const cutoffMs = now.getTime() - windowDays * 24 * 60 * 60 * 1000;
  return [...points]
    .filter((point) => {
      const ms = Date.parse(point.recordedAt);
      return Number.isFinite(ms) && ms >= cutoffMs;
    })
    .sort((a, b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt));
}

/**
 * Mapea las filas devueltas por `get_product_price_trends` a ítems enriquecidos
 * con metadatos de producto, supermercado y series 30/90 días.
 */
export function mapTrendRowsToRadarItems(params: {
  rows: ProductPriceTrendRow[];
  productsById: Map<string, ProductMetadataRow>;
  supermarketsById: Map<string, SupermarketMetaRow>;
  historyByProductId: Map<string, PriceHistoryPoint[]>;
  sortMode: 'drops' | 'shrinkflation';
  now?: Date;
}): TrendRadarItem[] {
  const {
    rows,
    productsById,
    supermarketsById,
    historyByProductId,
    sortMode,
    now = new Date(),
  } = params;

  const items: TrendRadarItem[] = [];

  for (const row of rows) {
    if (!isPriceRecordValid(row.valid_until, now)) {
      continue;
    }
    const product = productsById.get(row.supermarket_product_id);
    if (!product || !product.supermarket_id) {
      continue;
    }
    const market = supermarketsById.get(product.supermarket_id);
    if (!market) {
      continue;
    }

    const currentBaseQuantity =
      toFiniteNumber(row.current_base_quantity) ??
      toFiniteNumber(product.net_quantity);
    const previousBaseQuantity = toFiniteNumber(row.previous_base_quantity);
    const rawHistory = historyByProductId.get(product.id) ?? [];

    const history30d = sliceHistoryByDays(rawHistory, 30, now);
    const history90d = sliceHistoryByDays(rawHistory, 90, now);

    items.push({
      productId: product.id,
      storeZoneId: row.store_zone_id,
      rawName: product.raw_name,
      brand: product.brand,
      categoryName: product.category_name,
      imageUrl: product.image_url,
      productUrl: product.product_url,
      unitType: product.unit_type,
      currentPrice: Number(row.current_price),
      currentUnitPrice: toFiniteNumber(row.current_unit_price),
      currentBaseQuantity,
      formattedFormat: formatNetQuantity(currentBaseQuantity, product.unit_type),
      previousPrice: toFiniteNumber(row.previous_price),
      previousUnitPrice: toFiniteNumber(row.previous_unit_price),
      previousBaseQuantity,
      previousFormattedFormat:
        previousBaseQuantity !== null
          ? formatNetQuantity(previousBaseQuantity, product.unit_type)
          : null,
      deltaPrevPct: toFiniteNumber(row.delta_prev_pct),
      delta30dAvgPct: toFiniteNumber(row.delta_30d_avg_pct),
      avgUnitPrice30d: toFiniteNumber(row.avg_unit_price_30d),
      minUnitPrice30d: toFiniteNumber(row.min_unit_price_30d),
      isRecentDrop: Boolean(row.is_recent_drop),
      is30dLow: Boolean(row.is_30d_low),
      isShrinkflation: Boolean(row.is_shrinkflation),
      quantityDeltaPct: toFiniteNumber(row.quantity_delta_pct),
      loyaltyPrice: toFiniteNumber(row.loyalty_price),
      promoType: row.promo_type ?? 'none',
      promoMinUnits: toFiniteNumber(row.promo_min_units),
      validUntil: row.valid_until ?? null,
      dataOrigin: row.data_origin ?? null,
      lastUpdatedAt: row.last_updated_at,
      supermarket: {
        slug: market.slug,
        name: market.name,
      },
      history30d,
      history90d,
    });
  }

  return items.sort((a, b) => {
    if (sortMode === 'shrinkflation') {
      const aQty = a.quantityDeltaPct ?? 0;
      const bQty = b.quantityDeltaPct ?? 0;
      if (aQty !== bQty) {
        return aQty - bQty;
      }
      return a.rawName.localeCompare(b.rawName, 'es');
    }

    const aDelta = a.deltaPrevPct ?? a.delta30dAvgPct ?? 0;
    const bDelta = b.deltaPrevPct ?? b.delta30dAvgPct ?? 0;
    if (aDelta !== bDelta) {
      return aDelta - bDelta;
    }
    return Date.parse(b.lastUpdatedAt) - Date.parse(a.lastUpdatedAt);
  });
}

/**
 * Evalúa las reglas de `price_watchlists` y productos seguidos en grupos/listas
 * contra los ítems del radar de precios del usuario autenticado.
 */
export function filterPersonalWatchAlerts(params: {
  items: TrendRadarItem[];
  watchlists: WatchlistRule[];
  sourceByProductId?: Map<string, 'watchlist' | 'group' | 'list'>;
}): PersonalWatchAlert[] {
  const { items, watchlists, sourceByProductId = new Map() } = params;

  const activeWatchByProductId = new Map<string, WatchlistRule>();
  for (const rule of watchlists) {
    if (rule.is_active && rule.supermarket_product_id) {
      activeWatchByProductId.set(rule.supermarket_product_id, rule);
    }
  }

  const alerts: PersonalWatchAlert[] = [];

  for (const item of items) {
    const rule = activeWatchByProductId.get(item.productId);
    const targetUnitPrice = toFiniteNumber(rule?.target_unit_price);
    const minDropPercent = toFiniteNumber(rule?.min_drop_percent);

    const meetsTargetPrice =
      targetUnitPrice !== null &&
      item.currentUnitPrice !== null &&
      item.currentUnitPrice <= targetUnitPrice;

    const dropMagnitude =
      item.deltaPrevPct !== null && item.deltaPrevPct < 0
        ? Math.abs(item.deltaPrevPct)
        : 0;
    const meetsDropThreshold =
      minDropPercent !== null
        ? dropMagnitude >= minDropPercent
        : item.isRecentDrop || item.is30dLow;

    if (
      meetsTargetPrice ||
      meetsDropThreshold ||
      item.isRecentDrop ||
      item.is30dLow ||
      item.isShrinkflation
    ) {
      alerts.push({
        ...item,
        watchlistTargetUnitPrice: targetUnitPrice,
        watchlistMinDropPercent: minDropPercent,
        meetsTargetPrice,
        meetsDropThreshold,
        source: rule ? 'watchlist' : (sourceByProductId.get(item.productId) ?? 'group'),
      });
    }
  }

  return alerts.sort((a, b) => {
    if (a.meetsTargetPrice !== b.meetsTargetPrice) {
      return a.meetsTargetPrice ? -1 : 1;
    }
    const aDelta = a.deltaPrevPct ?? 0;
    const bDelta = b.deltaPrevPct ?? 0;
    if (aDelta !== bDelta) {
      return aDelta - bDelta;
    }
    return a.rawName.localeCompare(b.rawName, 'es');
  });
}

/**
 * Filtra los productos elegibles de grupos no perecederos (`is_non_perishable = true`)
 * que han alcanzado su mínimo de 30 días (`is_30d_low = true`) para la pestaña *Momento de acopio*.
 * Reutiliza `evaluateSubstituteEligibility` para respetar exclusiones, `max_pack_size` y `max_acceptable_unit_price`.
 */
export function filterStockpileAlerts(params: {
  items: TrendRadarItem[];
  memberships: StockpileGroupMembership[];
  excludedProductIds?: Set<string>;
}): StockpileRadarAlert[] {
  const { items, memberships, excludedProductIds = new Set<string>() } = params;

  const membershipsByProductId = new Map<string, StockpileGroupMembership[]>();
  for (const membership of memberships) {
    if (!membership.isNonPerishable) {
      continue;
    }
    const list = membershipsByProductId.get(membership.productId) ?? [];
    list.push(membership);
    membershipsByProductId.set(membership.productId, list);
  }

  const alerts: StockpileRadarAlert[] = [];
  const seenKeys = new Set<string>();

  for (const item of items) {
    if (!item.is30dLow) {
      continue;
    }

    const candidates = membershipsByProductId.get(item.productId);
    if (!candidates || candidates.length === 0) {
      continue;
    }

    // Priorizar el grupo donde el producto tiene mejor quality_tier (1 Favorito -> 2 -> 3)
    const sortedCandidates = [...candidates].sort(
      (a, b) =>
        a.qualityTier - b.qualityTier ||
        a.categoryName.localeCompare(b.categoryName, 'es'),
    );

    const eligibleMembership = sortedCandidates.find((candidate) => {
      const eligibility = evaluateSubstituteEligibility({
        isExcluded: excludedProductIds.has(item.productId),
        maxPackSize: candidate.maxPackSize,
        netQuantity: item.currentBaseQuantity,
        qualityTier: candidate.qualityTier,
        maxAcceptableUnitPrice: candidate.maxAcceptableUnitPrice,
        currentPrice: item.currentPrice,
        currentUnitPrice: item.currentUnitPrice,
        isRecentDrop: item.isRecentDrop,
        is30dLow: item.is30dLow,
      });
      return eligibility.isEligible;
    });

    if (!eligibleMembership) {
      continue;
    }

    const dedupeKey = `${item.productId}:${item.storeZoneId}`;
    if (seenKeys.has(dedupeKey)) {
      continue;
    }
    seenKeys.add(dedupeKey);

    alerts.push({
      ...item,
      categoryId: eligibleMembership.categoryId,
      categoryName: eligibleMembership.categoryName,
      categoryColorHex: eligibleMembership.colorHex ?? DEFAULT_CATEGORY_COLOR,
      qualityTier: eligibleMembership.qualityTier,
      recommendedMaxPackSize: eligibleMembership.maxPackSize,
    });
  }

  return alerts.sort((a, b) => {
    const aDelta30 = a.delta30dAvgPct ?? a.deltaPrevPct ?? 0;
    const bDelta30 = b.delta30dAvgPct ?? b.deltaPrevPct ?? 0;
    if (aDelta30 !== bDelta30) {
      return aDelta30 - bDelta30;
    }
    if (a.qualityTier !== b.qualityTier) {
      return a.qualityTier - b.qualityTier;
    }
    return a.rawName.localeCompare(b.rawName, 'es');
  });
}

async function fetchCrossStoreHighlights(
  supabase: TypedSupabaseClient,
  postalCode: string,
  supermarketsById: Map<string, SupermarketMetaRow & { data_source: string }>,
  now: Date,
): Promise<SearchCanonicalGroup[]> {
  const { data: zones, error: zonesError } = await supabase
    .from('store_zones')
    .select('id, supermarket_id')
    .eq('postal_code', postalCode);

  if (zonesError || !zones || zones.length < 2) {
    return [];
  }

  const activeZoneIds = zones.map((z) => z.id);
  const zoneBySupermarketId = new Map(
    zones
      .filter((z) => z.supermarket_id)
      .map((z) => [z.supermarket_id as string, z.id]),
  );
  const activeSupermarketIds = Array.from(zoneBySupermarketId.keys());

  const { data: canonicals, error: canonError } = await supabase
    .from('canonical_products')
    .select('id, canonical_key, canonical_name, brand, category, base_unit, ean')
    .not('base_unit', 'is', null)
    .limit(120);

  if (canonError || !canonicals || canonicals.length === 0) {
    return [];
  }

  const canonicalIds = canonicals.map((c) => c.id);
  const { data: products, error: prodError } = await supabase
    .from('supermarket_products')
    .select(
      'id, supermarket_id, external_sku, ean_barcode, brand, canonical_product_id, raw_name, category_name, image_url, product_url, net_quantity, unit_type',
    )
    .in('supermarket_id', activeSupermarketIds)
    .in('canonical_product_id', canonicalIds)
    .limit(400);

  if (prodError || !products || products.length === 0) {
    return [];
  }

  // Conservar únicamente canónicos presentes en 2+ supermercados
  const marketsPerCanonical = new Map<string, Set<string>>();
  for (const p of products) {
    if (!p.canonical_product_id || !p.supermarket_id) {
      continue;
    }
    const set = marketsPerCanonical.get(p.canonical_product_id) ?? new Set();
    set.add(p.supermarket_id);
    marketsPerCanonical.set(p.canonical_product_id, set);
  }

  const multiProducts = products.filter(
    (p) =>
      p.canonical_product_id &&
      (marketsPerCanonical.get(p.canonical_product_id)?.size ?? 0) >= 2,
  );
  if (multiProducts.length === 0) {
    return [];
  }

  const productIds = multiProducts.map((p) => p.id);
  const nowIso = now.toISOString();
  const { data: priceRows, error: priceError } = await supabase
    .from('price_records')
    .select(
      'id, supermarket_product_id, store_zone_id, price, unit_price, loyalty_price, valid_until, data_origin, source_updated_at, recorded_at',
    )
    .in('store_zone_id', activeZoneIds)
    .in('supermarket_product_id', productIds)
    .or(`valid_until.is.null,valid_until.gte.${nowIso}`)
    .order('recorded_at', { ascending: false });

  if (priceError || !priceRows) {
    return [];
  }

  const latestPrices = selectLatestPriceRecords(priceRows, now);
  const searchItems: SearchProductItem[] = [];

  for (const p of multiProducts) {
    if (!p.supermarket_id) {
      continue;
    }
    const market = supermarketsById.get(p.supermarket_id);
    const zoneId = zoneBySupermarketId.get(p.supermarket_id);
    if (!market || !zoneId) {
      continue;
    }
    const latest = latestPrices.get(`${p.id}:${zoneId}`);
    if (!latest) {
      continue;
    }
    const netQty = p.net_quantity === null ? null : Number(p.net_quantity);
    const unitPrice =
      latest.unit_price === null ? null : Number(latest.unit_price);
    const effectiveUpdatedAt =
      latest.source_updated_at ?? latest.recorded_at ?? null;

    searchItems.push({
      id: p.id,
      externalSku: p.external_sku,
      eanBarcode: p.ean_barcode,
      brand: p.brand,
      canonicalProductId: p.canonical_product_id,
      rawName: p.raw_name,
      categoryName: p.category_name,
      imageUrl: p.image_url,
      productUrl: p.product_url,
      netQuantity: netQty,
      unitType: p.unit_type,
      formattedFormat: formatNetQuantity(netQty, p.unit_type),
      price: Number(latest.price),
      unitPrice,
      loyaltyPrice:
        latest.loyalty_price === null || latest.loyalty_price === undefined
          ? null
          : Number(latest.loyalty_price),
      validUntil: latest.valid_until ?? null,
      recordedAt: latest.recorded_at,
      sourceUpdatedAt: latest.source_updated_at,
      effectiveUpdatedAt,
      isStale: isOlderThanSevenDays(effectiveUpdatedAt, now),
      dataOrigin: latest.data_origin ?? null,
      supermarket: {
        slug: market.slug,
        name: market.name,
        dataSource: market.data_source,
      },
    });
  }

  const canonicalMetaById = new Map<string, CanonicalMeta>(
    canonicals.map((c) => [c.id, c as CanonicalMeta]),
  );

  return groupSearchItemsByCanonical(searchItems, canonicalMetaById)
    .filter((g) => g.supermarketCount >= 2 && (g.savingsPercentage ?? 0) > 0)
    .sort((a, b) => (b.savingsPercentage ?? 0) - (a.savingsPercentage ?? 0))
    .slice(0, 12);
}

/**
 * Carga los datos del radar de precios (`/ofertas`) para un código postal:
 * - Pestañas públicas sin login: `marketDrops`, `shrinkflationAlerts` y `crossStoreHighlights`.
 * - Pestaña personal (si hay `userId` y cliente autenticado): `personalDrops`.
 */
export async function fetchOffersRadarData(
  params: {
    postalCode?: string;
    userId?: string | null;
    maxRows?: number;
  } = {},
  deps: { supabase?: TypedSupabaseClient; now?: Date } = {},
): Promise<OffersPageData> {
  const supabase = deps.supabase ?? getSupabaseClient();
  const now = deps.now ?? new Date();
  const postalCode = (params.postalCode ?? DEFAULT_POSTAL_CODE).trim();
  const maxRows = params.maxRows ?? 80;
  const userId = params.userId ?? null;

  const [supermarketsRes, dropsRes, shrinkRes] = await Promise.all([
    supabase.from('supermarkets').select('id, slug, name, data_source'),
    supabase.rpc('get_product_price_trends', {
      target_postal_code: postalCode,
      only_drops: true,
      only_shrinkflation: false,
      max_rows: maxRows,
      product_ids: null,
    }),
    supabase.rpc('get_product_price_trends', {
      target_postal_code: postalCode,
      only_drops: false,
      only_shrinkflation: true,
      max_rows: maxRows,
      product_ids: null,
    }),
  ]);

  if (supermarketsRes.error) {
    throw new Error(
      `Error cargando supermercados: ${supermarketsRes.error.message}`,
    );
  }
  if (dropsRes.error) {
    throw new Error(
      `Error consultando bajadas de precios: ${dropsRes.error.message}`,
    );
  }
  if (shrinkRes.error) {
    throw new Error(
      `Error consultando alertas de reduflación: ${shrinkRes.error.message}`,
    );
  }

  const supermarketsById = new Map(
    (supermarketsRes.data ?? []).map((m) => [m.id, m]),
  );

  const dropRows = (dropsRes.data ?? []) as ProductPriceTrendRow[];
  const shrinkRows = (shrinkRes.data ?? []) as ProductPriceTrendRow[];

  let personalTrendRows: ProductPriceTrendRow[] = [];
  let personalWatchlists: WatchlistRule[] = [];
  let stockpileMemberships: StockpileGroupMembership[] = [];
  let nonPerishableGroupsCount = 0;
  const excludedProductIds = new Set<string>();
  const sourceByProductId = new Map<string, 'watchlist' | 'group' | 'list'>();

  if (userId) {
    const [
      watchRes,
      categoriesRes,
      groupItemsRes,
      listItemsRes,
      exclusionsRes,
    ] = await Promise.all([
      supabase
        .from('price_watchlists')
        .select(
          'supermarket_product_id, target_unit_price, min_drop_percent, is_active',
        )
        .eq('user_id', userId)
        .eq('is_active', true),
      supabase
        .from('custom_categories')
        .select('id, name, color_hex, is_non_perishable, max_pack_size')
        .eq('user_id', userId),
      supabase
        .from('custom_category_items')
        .select(
          'custom_category_id, supermarket_product_id, quality_tier, max_acceptable_unit_price',
        )
        .eq('user_id', userId)
        .limit(500),
      supabase
        .from('shopping_list_items')
        .select('supermarket_product_id')
        .eq('user_id', userId)
        .eq('is_checked', false)
        .not('supermarket_product_id', 'is', null)
        .limit(200),
      supabase
        .from('user_product_exclusions')
        .select('supermarket_product_id')
        .eq('user_id', userId),
    ]);

    personalWatchlists = (watchRes.data ?? []) as WatchlistRule[];
    const trackedIds = new Set<string>();

    for (const row of exclusionsRes.data ?? []) {
      if (row.supermarket_product_id) {
        excludedProductIds.add(row.supermarket_product_id);
      }
    }

    const categoriesById = new Map(
      (categoriesRes.data ?? []).map((cat) => [cat.id, cat]),
    );
    nonPerishableGroupsCount = (categoriesRes.data ?? []).filter((cat) =>
      Boolean(cat.is_non_perishable),
    ).length;

    for (const row of listItemsRes.data ?? []) {
      if (row.supermarket_product_id) {
        trackedIds.add(row.supermarket_product_id);
        sourceByProductId.set(row.supermarket_product_id, 'list');
      }
    }
    for (const row of groupItemsRes.data ?? []) {
      if (row.supermarket_product_id) {
        trackedIds.add(row.supermarket_product_id);
        sourceByProductId.set(row.supermarket_product_id, 'group');

        const category = categoriesById.get(row.custom_category_id);
        if (category && category.is_non_perishable) {
          const tier =
            row.quality_tier === 1 ||
            row.quality_tier === 2 ||
            row.quality_tier === 3
              ? row.quality_tier
              : 2;
          stockpileMemberships.push({
            categoryId: category.id,
            categoryName: category.name,
            colorHex: category.color_hex ?? DEFAULT_CATEGORY_COLOR,
            isNonPerishable: true,
            maxPackSize: toFiniteNumber(category.max_pack_size),
            productId: row.supermarket_product_id,
            qualityTier: tier,
            maxAcceptableUnitPrice: toFiniteNumber(
              row.max_acceptable_unit_price,
            ),
          });
        }
      }
    }
    for (const row of personalWatchlists) {
      if (row.supermarket_product_id) {
        trackedIds.add(row.supermarket_product_id);
        sourceByProductId.set(row.supermarket_product_id, 'watchlist');
      }
    }

    if (trackedIds.size > 0) {
      const { data: pRows, error: pError } = await supabase.rpc(
        'get_product_price_trends',
        {
          target_postal_code: postalCode,
          only_drops: false,
          only_shrinkflation: false,
          max_rows: Math.min(Math.max(trackedIds.size, 200), 500),
          product_ids: Array.from(trackedIds),
        },
      );
      if (!pError && pRows) {
        personalTrendRows = pRows as ProductPriceTrendRow[];
      }
    }
  }

  // Cargar metadatos e historial de 90 días solo para los product_ids presentes en el radar
  const allProductIds = Array.from(
    new Set([
      ...dropRows.map((r) => r.supermarket_product_id),
      ...shrinkRows.map((r) => r.supermarket_product_id),
      ...personalTrendRows.map((r) => r.supermarket_product_id),
    ]),
  );

  const productsById = new Map<string, ProductMetadataRow>();
  const historyByProductId = new Map<string, PriceHistoryPoint[]>();

  if (allProductIds.length > 0) {
    const ninetyDaysAgoIso = new Date(
      now.getTime() - 90 * 24 * 60 * 60 * 1000,
    ).toISOString();

    const { data: zoneRows } = await supabase
      .from('store_zones')
      .select('id')
      .eq('postal_code', postalCode);
    const zoneIds = (zoneRows ?? []).map((z) => z.id);

    const [productsRes, historyRes] = await Promise.all([
      supabase
        .from('supermarket_products')
        .select(
          'id, supermarket_id, raw_name, brand, category_name, image_url, product_url, net_quantity, unit_type',
        )
        .in('id', allProductIds),
      zoneIds.length > 0
        ? supabase
            .from('price_records')
            .select(
              'supermarket_product_id, price, unit_price, base_quantity, valid_until, recorded_at',
            )
            .in('supermarket_product_id', allProductIds)
            .in('store_zone_id', zoneIds)
            .gte('recorded_at', ninetyDaysAgoIso)
            .order('recorded_at', { ascending: true })
            .limit(2000)
        : Promise.resolve({ data: [], error: null }),
    ]);

    for (const row of (productsRes.data ?? []) as ProductMetadataRow[]) {
      productsById.set(row.id, row);
    }

    for (const row of historyRes.data ?? []) {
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

  const marketDrops = mapTrendRowsToRadarItems({
    rows: dropRows,
    productsById,
    supermarketsById,
    historyByProductId,
    sortMode: 'drops',
    now,
  });

  const shrinkflationAlerts = mapTrendRowsToRadarItems({
    rows: shrinkRows,
    productsById,
    supermarketsById,
    historyByProductId,
    sortMode: 'shrinkflation',
    now,
  });

  const personalItems = mapTrendRowsToRadarItems({
    rows: personalTrendRows,
    productsById,
    supermarketsById,
    historyByProductId,
    sortMode: 'drops',
    now,
  });

  const personalDrops = filterPersonalWatchAlerts({
    items: personalItems,
    watchlists: personalWatchlists,
    sourceByProductId,
  });

  const stockpileAlerts = filterStockpileAlerts({
    items: personalItems,
    memberships: stockpileMemberships,
    excludedProductIds,
  });

  const crossStoreHighlights = await fetchCrossStoreHighlights(
    supabase,
    postalCode,
    supermarketsById,
    now,
  );

  return {
    postalCode,
    isAuthenticated: Boolean(userId),
    marketDrops,
    shrinkflationAlerts,
    personalDrops,
    stockpileAlerts,
    crossStoreHighlights,
    stats: {
      dropsCount: marketDrops.length,
      shrinkflationCount: shrinkflationAlerts.length,
      personalTrackedCount: sourceByProductId.size,
      stockpileCount: stockpileAlerts.length,
      nonPerishableGroupsCount,
      crossStoreHighlightsCount: crossStoreHighlights.length,
    },
  };
}
