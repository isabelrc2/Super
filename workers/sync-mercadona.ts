import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  getSupabaseAdminClient,
  type PriceRecordInsert,
  type SupermarketProductInsert,
  type TypedSupabaseClient,
  type UnitType,
} from '../src/lib/supabase';
import {
  extractQuantityAndUnit,
  normalizeSearchText,
  normalizeUnitType,
  resolveUnitPrice,
  type QuantityAndUnit,
} from './normalizer';

const MERCADONA_BASE_URL = 'https://tienda.mercadona.es/api';
const DEFAULT_POSTAL_CODE = '28010';
const FALLBACK_WAREHOUSE = 'mad1';
const MIN_DELAY_MS = 1000;
const MAX_DELAY_MS = 2000;
const RECENT_PRICE_WINDOW_MS = 15 * 60 * 1000;
const UPSERT_CHUNK_SIZE = 200;

const DEFAULT_HEADERS: Record<string, string> = {
  Accept: 'application/json',
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

export type FetchLike = typeof fetch;
export type SleepLike = (ms: number) => Promise<void>;

export type MercadonaCliOptions = {
  postalCode: string;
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
  source: 'api_body' | 'api_cookie' | 'fallback';
  status?: number;
};

export type PersistMercadonaSummary = {
  storeZoneId: string;
  productsUpserted: number;
  priceRecordsInserted: number;
  priceRecordsSkippedRecent: number;
};

export type MercadonaSyncSummary = {
  postalCode: string;
  warehouse: string;
  warehouseSource: WarehouseResolution['source'];
  categoriesRequested: number;
  productsFetched: number;
  productsMapped: number;
  productsDiscarded: number;
  unrecognizedReferenceFormats: Record<string, number>;
  dryRun: boolean;
  persistence?: PersistMercadonaSummary;
  sampleProducts: MappedMercadonaProduct[];
};

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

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
 */
export function parseMercadonaCliArgs(argv: string[]): MercadonaCliOptions {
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

    if (arg.startsWith('--postal-code=')) {
      const value = arg.slice('--postal-code='.length).trim();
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
      warehouse: FALLBACK_WAREHOUSE,
      source: 'fallback',
      status: response.status,
    };
  } catch {
    return {
      warehouse: FALLBACK_WAREHOUSE,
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

function resolveMercadonaReferencePricing(
  referenceFormat: string | null | undefined,
  referencePriceRaw: string | number | null | undefined,
): {
  unitType: UnitType | null;
  officialUnitPrice: number | null;
  unrecognizedFormat?: string;
} {
  const refPrice = toPositiveNumber(referencePriceRaw);
  const directUnit = normalizeUnitType(referenceFormat);

  if (directUnit) {
    return {
      unitType: directUnit,
      officialUnitPrice: refPrice !== null ? round4(refPrice) : null,
    };
  }

  if (!referenceFormat || !referenceFormat.trim()) {
    return { unitType: null, officialUnitPrice: null };
  }

  const normalized = referenceFormat.trim().toLowerCase().replace(/\s+/g, ' ');

  if (
    normalized === '100 g' ||
    normalized === '100g' ||
    normalized === '100 gr' ||
    normalized === '100gr'
  ) {
    return {
      unitType: 'kg',
      officialUnitPrice: refPrice !== null ? round4(refPrice * 10) : null,
    };
  }

  if (
    normalized === '100 ml' ||
    normalized === '100ml' ||
    normalized === '10 cl' ||
    normalized === '10cl'
  ) {
    return {
      unitType: 'l',
      officialUnitPrice: refPrice !== null ? round4(refPrice * 10) : null,
    };
  }

  if (normalized === 'dc' || normalized === 'docena') {
    return {
      unitType: 'ud',
      officialUnitPrice: refPrice !== null ? round4(refPrice / 12) : null,
    };
  }

  return {
    unitType: null,
    officialUnitPrice: null,
    unrecognizedFormat: referenceFormat.trim(),
  };
}

function extractQuantityFromPriceInstructions(
  instructions: MercadonaPriceInstructions | null | undefined,
): QuantityAndUnit | null {
  if (!instructions) {
    return null;
  }

  const unitSize = toPositiveNumber(instructions.unit_size);
  const sizeFormat = instructions.size_format?.trim();

  if (unitSize !== null && sizeFormat) {
    const parsed = extractQuantityAndUnit(`${unitSize} ${sizeFormat}`);
    if (parsed) {
      return parsed;
    }
  }

  const totalUnits = toPositiveNumber(instructions.total_units);
  if (totalUnits !== null) {
    return { quantity: round4(totalUnits), unit: 'ud' };
  }

  return null;
}

/**
 * Mapea un producto crudo de la API de Mercadona al modelo interno del MVP.
 * Devuelve `null` si faltan campos esenciales (`id`, `display_name` o precio válido).
 */
export function mapMercadonaProduct(
  raw: MercadonaRawProduct,
  categoryName: string | null = null,
): MappedMercadonaProduct | null {
  const externalSku = String(raw.id ?? '').trim();
  const rawName = raw.display_name?.trim() ?? '';

  if (!externalSku || !rawName) {
    return null;
  }

  const instructions = raw.price_instructions ?? undefined;
  const priceRaw =
    toPositiveNumber(instructions?.unit_price) ??
    toPositiveNumber(instructions?.bulk_price);

  if (priceRaw === null) {
    return null;
  }

  const price = round2(priceRaw);
  const quantity =
    extractQuantityAndUnit(rawName) ??
    extractQuantityFromPriceInstructions(instructions);

  const refPricing = resolveMercadonaReferencePricing(
    instructions?.reference_format,
    instructions?.reference_price,
  );

  const unitPrice = resolveUnitPrice({
    price,
    officialUnitPrice: refPricing.officialUnitPrice,
    quantity,
  });

  const unitType = refPricing.unitType ?? quantity?.unit ?? null;

  return {
    external_sku: externalSku,
    ean_barcode:
      raw.ean !== undefined && raw.ean !== null && String(raw.ean).trim()
        ? String(raw.ean).trim()
        : null,
    raw_name: rawName,
    normalized_search_text: normalizeSearchText(rawName),
    category_name: categoryName,
    image_url: raw.thumbnail?.trim() || null,
    product_url: raw.share_url?.trim() || null,
    net_quantity: quantity?.quantity ?? null,
    unit_type: unitType,
    price,
    unit_price: unitPrice,
    ...(refPricing.unrecognizedFormat
      ? { unrecognizedReferenceFormat: refPricing.unrecognizedFormat }
      : {}),
  };
}

function chunkArray<T>(items: T[], chunkSize: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

/**
 * Persiste zona, productos y registros de precio de Mercadona en Supabase.
 * Evita duplicar `price_records` idénticos dentro de los últimos 15 minutos
 * salvo que `forcePrices` sea `true`.
 */
export async function persistMercadonaProducts(
  supabase: TypedSupabaseClient,
  params: {
    postalCode: string;
    warehouse: string;
    products: MappedMercadonaProduct[];
    forcePrices?: boolean;
    now?: Date;
  },
): Promise<PersistMercadonaSummary> {
  const now = params.now ?? new Date();
  const nowIso = now.toISOString();

  const { data: supermarket, error: supermarketError } = await supabase
    .from('supermarkets')
    .select('id')
    .eq('slug', 'mercadona')
    .single();

  if (supermarketError || !supermarket) {
    throw new Error(
      `No se encontró el supermercado "mercadona" en la tabla supermarkets: ${
        supermarketError?.message ?? 'sin resultados'
      }`,
    );
  }

  const { data: storeZone, error: zoneError } = await supabase
    .from('store_zones')
    .upsert(
      {
        supermarket_id: supermarket.id,
        postal_code: params.postalCode,
        external_store_id: params.warehouse,
      },
      { onConflict: 'supermarket_id,postal_code' },
    )
    .select('id')
    .single();

  if (zoneError || !storeZone) {
    throw new Error(
      `Error guardando store_zone para CP ${params.postalCode}: ${
        zoneError?.message ?? 'sin id'
      }`,
    );
  }

  if (params.products.length === 0) {
    return {
      storeZoneId: storeZone.id,
      productsUpserted: 0,
      priceRecordsInserted: 0,
      priceRecordsSkippedRecent: 0,
    };
  }

  const skuToProductId = new Map<string, string>();
  const productRows: SupermarketProductInsert[] = params.products.map((p) => ({
    supermarket_id: supermarket.id,
    external_sku: p.external_sku,
    ean_barcode: p.ean_barcode,
    raw_name: p.raw_name,
    normalized_search_text: p.normalized_search_text,
    category_name: p.category_name,
    image_url: p.image_url,
    product_url: p.product_url,
    net_quantity: p.net_quantity,
    unit_type: p.unit_type,
    last_seen_at: nowIso,
  }));

  for (const batch of chunkArray(productRows, UPSERT_CHUNK_SIZE)) {
    const { data: upserted, error: upsertError } = await supabase
      .from('supermarket_products')
      .upsert(batch, { onConflict: 'supermarket_id,external_sku' })
      .select('id, external_sku');

    if (upsertError) {
      throw new Error(
        `Error en upsert de supermarket_products: ${upsertError.message}`,
      );
    }

    for (const row of upserted ?? []) {
      skuToProductId.set(row.external_sku, row.id);
    }
  }

  const productIds = Array.from(skuToProductId.values());
  const latestRecentByProductId = new Map<
    string,
    { price: number; unit_price: number | null }
  >();

  if (!params.forcePrices && productIds.length > 0) {
    const cutoffIso = new Date(
      now.getTime() - RECENT_PRICE_WINDOW_MS,
    ).toISOString();

    for (const idBatch of chunkArray(productIds, UPSERT_CHUNK_SIZE)) {
      const { data: recentRows, error: recentError } = await supabase
        .from('price_records')
        .select('supermarket_product_id, price, unit_price, recorded_at')
        .eq('store_zone_id', storeZone.id)
        .in('supermarket_product_id', idBatch)
        .gte('recorded_at', cutoffIso)
        .order('recorded_at', { ascending: false });

      if (recentError) {
        throw new Error(
          `Error consultando price_records recientes: ${recentError.message}`,
        );
      }

      for (const row of recentRows ?? []) {
        if (
          row.supermarket_product_id &&
          !latestRecentByProductId.has(row.supermarket_product_id)
        ) {
          latestRecentByProductId.set(row.supermarket_product_id, {
            price: Number(row.price),
            unit_price:
              row.unit_price === null ? null : Number(row.unit_price),
          });
        }
      }
    }
  }

  const pricesToInsert: PriceRecordInsert[] = [];
  let priceRecordsSkippedRecent = 0;

  for (const product of params.products) {
    const productId = skuToProductId.get(product.external_sku);
    if (!productId) {
      continue;
    }

    const recent = latestRecentByProductId.get(productId);
    if (
      recent &&
      recent.price === product.price &&
      recent.unit_price === product.unit_price
    ) {
      priceRecordsSkippedRecent += 1;
      continue;
    }

    pricesToInsert.push({
      supermarket_product_id: productId,
      store_zone_id: storeZone.id,
      price: product.price,
      unit_price: product.unit_price,
      source_updated_at: nowIso,
      recorded_at: nowIso,
    });
  }

  for (const batch of chunkArray(pricesToInsert, UPSERT_CHUNK_SIZE)) {
    const { error: priceError } = await supabase
      .from('price_records')
      .insert(batch);

    if (priceError) {
      throw new Error(`Error insertando price_records: ${priceError.message}`);
    }
  }

  return {
    storeZoneId: storeZone.id,
    productsUpserted: skuToProductId.size,
    priceRecordsInserted: pricesToInsert.length,
    priceRecordsSkippedRecent,
  };
}

/**
 * Ejecuta la sincronización completa de Mercadona (descarga, normalización y persistencia opcional).
 */
export async function runMercadonaSync(
  options: MercadonaCliOptions,
  deps: {
    fetchFn?: FetchLike;
    sleepFn?: SleepLike;
    supabase?: TypedSupabaseClient;
    logger?: Pick<Console, 'log' | 'warn'>;
    randomFn?: () => number;
  } = {},
): Promise<MercadonaSyncSummary> {
  const fetchFn = deps.fetchFn ?? fetch;
  const sleepFn = deps.sleepFn ?? defaultSleep;
  const logger = deps.logger ?? console;
  const randomFn = deps.randomFn ?? Math.random;

  const warehouseRes = await resolveMercadonaWarehouse(
    options.postalCode,
    fetchFn,
  );
  logger.log(
    `[Mercadona] CP ${options.postalCode} -> warehouse="${warehouseRes.warehouse}" (origen: ${warehouseRes.source}${
      warehouseRes.status ? `, HTTP ${warehouseRes.status}` : ''
    })`,
  );

  await sleepFn(randomDelayMs(MIN_DELAY_MS, MAX_DELAY_MS, randomFn));

  const categoriesRes = await fetchFn(
    `${MERCADONA_BASE_URL}/categories/?lang=es&wh=${encodeURIComponent(warehouseRes.warehouse)}`,
    { headers: DEFAULT_HEADERS },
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

  const mappedBySku = new Map<string, MappedMercadonaProduct>();
  const unrecognizedReferenceFormats: Record<string, number> = {};
  let productsFetched = 0;
  let productsDiscarded = 0;

  for (const leaf of leafCategories) {
    await sleepFn(randomDelayMs(MIN_DELAY_MS, MAX_DELAY_MS, randomFn));

    const detailRes = await fetchFn(
      `${MERCADONA_BASE_URL}/categories/${leaf.id}/?lang=es&wh=${encodeURIComponent(warehouseRes.warehouse)}`,
      { headers: DEFAULT_HEADERS },
    );

    if (!detailRes.ok) {
      logger.warn(
        `[Mercadona] Categoría ${leaf.id} (${leaf.name}) devolvió HTTP ${detailRes.status}; se omite.`,
      );
      continue;
    }

    const detail = (await detailRes.json()) as MercadonaCategoryNode;
    const rawEntries = extractCategoryProducts(detail, leaf.name);
    productsFetched += rawEntries.length;

    for (const entry of rawEntries) {
      const mapped = mapMercadonaProduct(entry.product, entry.categoryName);
      if (!mapped) {
        productsDiscarded += 1;
        continue;
      }
      if (mapped.unrecognizedReferenceFormat) {
        unrecognizedReferenceFormats[mapped.unrecognizedReferenceFormat] =
          (unrecognizedReferenceFormats[mapped.unrecognizedReferenceFormat] ??
            0) + 1;
      }
      mappedBySku.set(mapped.external_sku, mapped);
    }

    logger.log(
      `[Mercadona] Categoría ${leaf.id} (${leaf.name}): ${rawEntries.length} productos leídos`,
    );
  }

  const products = Array.from(mappedBySku.values());
  let persistence: PersistMercadonaSummary | undefined;

  if (!options.dryRun) {
    const supabase = deps.supabase ?? getSupabaseAdminClient();
    persistence = await persistMercadonaProducts(supabase, {
      postalCode: options.postalCode,
      warehouse: warehouseRes.warehouse,
      products,
      forcePrices: options.forcePrices,
    });

    logger.log(
      `[Mercadona] Persistencia Supabase OK -> store_zone=${persistence.storeZoneId}, productos=${persistence.productsUpserted}, precios_insertados=${persistence.priceRecordsInserted}, omitidos_recientes=${persistence.priceRecordsSkippedRecent}`,
    );
  } else {
    logger.log(
      `[Mercadona] Modo --dry-run activo: ${products.length} productos mapeados (sin escritura en Supabase).`,
    );
  }

  return {
    postalCode: options.postalCode,
    warehouse: warehouseRes.warehouse,
    warehouseSource: warehouseRes.source,
    categoriesRequested: leafCategories.length,
    productsFetched,
    productsMapped: products.length,
    productsDiscarded,
    unrecognizedReferenceFormats,
    dryRun: options.dryRun,
    persistence,
    sampleProducts: products.slice(0, 5),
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

  if (options.dryRun && summary.sampleProducts.length > 0) {
    console.log('[Mercadona] Muestra de productos mapeados:');
    for (const item of summary.sampleProducts) {
      console.log(
        `  - [${item.external_sku}] ${item.raw_name} | ${item.price.toFixed(2)} € | ${
          item.unit_price !== null ? `${item.unit_price} €/${item.unit_type ?? '?'}` : 'sin unit_price'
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
