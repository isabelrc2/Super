import { normalizeSearchText, stripAccents } from '@/lib/normalizer';
import {
  getSupabaseClient,
  type DataSource,
  type PriceRecord,
  type SupermarketSlug,
  type TypedSupabaseClient,
  type UnitType,
} from '@/lib/supabase';

export const DEFAULT_POSTAL_CODE = '28010';
export const STALE_DATA_MS = 7 * 24 * 60 * 60 * 1000;

const SUPERMARKET_ORDER: Record<string, number> = {
  mercadona: 0,
  dia: 1,
  consum: 2,
  carrefour: 3,
};

export type SearchMode = 'empty' | 'ean' | 'text' | 'raw_name';

export type FreshnessItem = {
  slug: SupermarketSlug | string;
  name: string;
  dataSource: DataSource | string;
  postalCode: string;
  hasZone: boolean;
  lastRecordedAt: string | null;
};

export type SearchProductItem = {
  id: string;
  externalSku: string;
  eanBarcode: string | null;
  rawName: string;
  categoryName: string | null;
  imageUrl: string | null;
  productUrl: string | null;
  netQuantity: number | null;
  unitType: UnitType | null;
  formattedFormat: string;
  price: number;
  unitPrice: number | null;
  recordedAt: string | null;
  sourceUpdatedAt: string | null;
  effectiveUpdatedAt: string | null;
  isStale: boolean;
  supermarket: {
    slug: SupermarketSlug | string;
    name: string;
    dataSource: DataSource | string;
  };
};

export type SearchResponse = {
  postalCode: string;
  query: string;
  normalizedQuery: string;
  searchMode: SearchMode;
  totalResults: number;
  freshness: FreshnessItem[];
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
 * Conserva únicamente el registro de precio más reciente (`recorded_at DESC`)
 * por cada par `(supermarket_product_id, store_zone_id)`.
 */
export function selectLatestPriceRecords<
  T extends Pick<
    PriceRecord,
    'supermarket_product_id' | 'store_zone_id' | 'recorded_at'
  >,
>(records: T[]): Map<string, T> {
  const sorted = [...records].sort((a, b) => {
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

/**
 * Ejecuta la consulta de frescura por supermercado y búsqueda comparativa por código postal.
 */
export async function executeProductSearch(
  params: { query: string; postalCode: string },
  deps: { supabase?: TypedSupabaseClient; now?: Date } = {},
): Promise<SearchResponse> {
  const supabase = deps.supabase ?? getSupabaseClient();
  const now = deps.now ?? new Date();
  const postalCode = params.postalCode.trim();
  const rawQuery = params.query.trim();

  const { mode, normalizedQuery, tokens } = buildSearchTokens(rawQuery);

  const [supermarketsRes, zonesRes] = await Promise.all([
    supabase.from('supermarkets').select('id, slug, name, data_source'),
    supabase
      .from('store_zones')
      .select('id, supermarket_id, postal_code, external_store_id')
      .eq('postal_code', postalCode),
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

  const supermarkets = [...(supermarketsRes.data ?? [])].sort(
    (a, b) =>
      (SUPERMARKET_ORDER[a.slug] ?? 99) - (SUPERMARKET_ORDER[b.slug] ?? 99),
  );
  const supermarketById = new Map(supermarkets.map((s) => [s.id, s]));
  const zoneBySupermarketId = new Map(
    (zonesRes.data ?? [])
      .filter((z) => z.supermarket_id)
      .map((z) => [z.supermarket_id as string, z]),
  );

  const freshness: FreshnessItem[] = await Promise.all(
    supermarkets.map(async (market) => {
      const zone = zoneBySupermarketId.get(market.id);
      if (!zone) {
        return {
          slug: market.slug,
          name: market.name,
          dataSource: market.data_source,
          postalCode,
          hasZone: false,
          lastRecordedAt: null,
        };
      }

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

      return {
        slug: market.slug,
        name: market.name,
        dataSource: market.data_source,
        postalCode,
        hasZone: true,
        lastRecordedAt: latestRow?.recorded_at ?? null,
      };
    }),
  );

  const activeZones = zonesRes.data ?? [];
  if (mode === 'empty' || activeZones.length === 0) {
    return {
      postalCode,
      query: rawQuery,
      normalizedQuery,
      searchMode: mode,
      totalResults: 0,
      freshness,
      results: [],
    };
  }

  const activeSupermarketIds = activeZones
    .map((z) => z.supermarket_id)
    .filter((id): id is string => Boolean(id));
  const activeZoneIds = activeZones.map((z) => z.id);

  let productQuery = supabase
    .from('supermarket_products')
    .select(
      'id, supermarket_id, external_sku, ean_barcode, raw_name, category_name, image_url, product_url, net_quantity, unit_type',
    )
    .in('supermarket_id', activeSupermarketIds)
    .limit(120);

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

  const { data: products, error: productsError } = await productQuery;
  if (productsError) {
    throw new Error(`Error buscando productos: ${productsError.message}`);
  }

  if (!products || products.length === 0) {
    return {
      postalCode,
      query: rawQuery,
      normalizedQuery,
      searchMode: mode,
      totalResults: 0,
      freshness,
      results: [],
    };
  }

  const productIds = products.map((p) => p.id);
  const { data: priceRows, error: pricesError } = await supabase
    .from('price_records')
    .select(
      'id, supermarket_product_id, store_zone_id, price, unit_price, source_updated_at, recorded_at',
    )
    .in('store_zone_id', activeZoneIds)
    .in('supermarket_product_id', productIds)
    .order('recorded_at', { ascending: false });

  if (pricesError) {
    throw new Error(`Error cargando precios: ${pricesError.message}`);
  }

  const latestPrices = selectLatestPriceRecords(priceRows ?? []);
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

    const netQuantity =
      product.net_quantity === null ? null : Number(product.net_quantity);
    const unitPrice =
      latestPrice.unit_price === null ? null : Number(latestPrice.unit_price);
    const effectiveUpdatedAt =
      latestPrice.source_updated_at ?? latestPrice.recorded_at ?? null;

    items.push({
      id: product.id,
      externalSku: product.external_sku,
      eanBarcode: product.ean_barcode,
      rawName: product.raw_name,
      categoryName: product.category_name,
      imageUrl: product.image_url,
      productUrl: product.product_url,
      netQuantity,
      unitType: product.unit_type,
      formattedFormat: formatNetQuantity(netQuantity, product.unit_type),
      price: Number(latestPrice.price),
      unitPrice,
      recordedAt: latestPrice.recorded_at,
      sourceUpdatedAt: latestPrice.source_updated_at,
      effectiveUpdatedAt,
      isStale: isOlderThanSevenDays(effectiveUpdatedAt, now),
      supermarket: {
        slug: market.slug,
        name: market.name,
        dataSource: market.data_source,
      },
    });
  }

  const sorted = sortSearchItems(items);

  return {
    postalCode,
    query: rawQuery,
    normalizedQuery,
    searchMode: mode,
    totalResults: sorted.length,
    freshness,
    results: sorted,
  };
}
