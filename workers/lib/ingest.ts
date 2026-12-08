import {
  extractQuantityAndUnit,
  normalizeSearchText,
  normalizeUnitType,
  resolveUnitPrice,
} from '../../src/lib/normalizer';
import type {
  DataOrigin,
  PriceRecordInsert,
  PromoType,
  SupermarketProductInsert,
  SyncRunUpdate,
  TypedSupabaseClient,
  UnitType,
} from '../../src/lib/supabase';
import type {
  IngestOptions,
  IngestResult,
  NormalizedIngestProduct,
  RawSupermarketProduct,
} from './types';

export const DIFFERENTIAL_PRICE_WINDOW_MS = 24 * 60 * 60 * 1000;
export const UPSERT_CHUNK_SIZE = 200;
export const PRICE_LOOKUP_CHUNK_SIZE = 100;

const VALID_DATA_ORIGINS = [
  'ecommerce_api',
  'aggregator_apify',
  'open_prices',
  'web_catalog',
  'weekly_offer',
  'receipt_ocr',
  'aisle_scanner',
] as const;

function normalizeDataOrigin(
  value: DataOrigin | string | null | undefined,
): DataOrigin | undefined {
  if (!value) {
    return undefined;
  }
  return (VALID_DATA_ORIGINS as readonly string[]).includes(value)
    ? (value as DataOrigin)
    : undefined;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function sameNullableTimestamp(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const normA = a ?? null;
  const normB = b ?? null;
  if (normA === normB) {
    return true;
  }
  if (normA === null || normB === null) {
    return false;
  }
  const msA = Date.parse(normA);
  const msB = Date.parse(normB);
  return Number.isFinite(msA) && Number.isFinite(msB) && msA === msB;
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

function chunkArray<T>(items: T[], chunkSize: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

/**
 * Convierte el formato y precio de referencia oficiales de un supermercado
 * (`kg`, `L`, `ud`, `100 g`, `100 ml`, `10 cl`, `dc`/`docena`) a unidad base (`kg` | `l` | `ud`).
 */
export function resolveReferencePricing(
  referenceFormat: string | null | undefined,
  referencePriceRaw: string | number | null | undefined,
): {
  unitType: UnitType | null;
  officialUnitPrice: number | null;
  unrecognizedFormat?: string;
} {
  const refPrice = toPositiveNumber(referencePriceRaw);

  if (!referenceFormat || !referenceFormat.trim()) {
    return {
      unitType: null,
      officialUnitPrice: refPrice !== null ? round4(refPrice) : null,
    };
  }

  const directUnit = normalizeUnitType(referenceFormat);
  if (directUnit) {
    return {
      unitType: directUnit,
      officialUnitPrice: refPrice !== null ? round4(refPrice) : null,
    };
  }

  const normalized = referenceFormat
    .trim()
    .toLowerCase()
    .replace(/\.+$/, '')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ');

  if (
    normalized === '100 g' ||
    normalized === '100g' ||
    normalized === '100 gr' ||
    normalized === '100gr' ||
    normalized === '100 gramos'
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
    normalized === '10cl' ||
    normalized === '100 mililitros'
  ) {
    return {
      unitType: 'l',
      officialUnitPrice: refPrice !== null ? round4(refPrice * 10) : null,
    };
  }

  if (
    normalized === 'dc' ||
    normalized === '1 dc' ||
    normalized === 'dz' ||
    normalized === '1 dz' ||
    normalized === 'docena' ||
    normalized === '1 docena'
  ) {
    return {
      unitType: 'ud',
      officialUnitPrice: refPrice !== null ? round4(refPrice / 12) : null,
    };
  }

  if (
    normalized === '100 ud' ||
    normalized === '100ud' ||
    normalized === '100 u' ||
    normalized === '100 unidades'
  ) {
    return {
      unitType: 'ud',
      officialUnitPrice: refPrice !== null ? round4(refPrice / 100) : null,
    };
  }

  return {
    unitType: null,
    officialUnitPrice: null,
    unrecognizedFormat: referenceFormat.trim(),
  };
}

/**
 * Normaliza un `RawSupermarketProduct` usando `src/lib/normalizer.ts`.
 * Devuelve `null` si faltan `externalId`, `name` o un `price` positivo finito.
 */
export function normalizeRawProduct(
  raw: RawSupermarketProduct,
): NormalizedIngestProduct | null {
  const externalSku = raw.externalId?.trim() ?? '';
  const rawName = raw.name?.trim() ?? '';
  const priceRaw = toPositiveNumber(raw.price);

  if (!externalSku || !rawName || priceRaw === null) {
    return null;
  }

  const price = round2(priceRaw);
  const quantity =
    extractQuantityAndUnit(rawName) ??
    (raw.packSizeText?.trim()
      ? extractQuantityAndUnit(raw.packSizeText.trim())
      : null);

  const refPricing = resolveReferencePricing(
    raw.referenceFormat,
    raw.referencePrice,
  );

  const unitPrice = resolveUnitPrice({
    price,
    officialUnitPrice: refPricing.officialUnitPrice,
    quantity,
  });

  const unitType = refPricing.unitType ?? quantity?.unit ?? null;
  const loyaltyPrice = toPositiveNumber(raw.loyaltyPrice);
  const promoType: PromoType | undefined =
    raw.promoType &&
    (['none', '3x2', '2nd_50_pct', '2nd_70_pct', 'pack_discount'] as const).includes(
      raw.promoType,
    )
      ? raw.promoType
      : undefined;
  const promoMinUnits =
    typeof raw.promoMinUnits === 'number' &&
    Number.isInteger(raw.promoMinUnits) &&
    raw.promoMinUnits >= 1
      ? raw.promoMinUnits
      : undefined;
  const validUntil = raw.validUntil?.trim() || undefined;
  const dataOrigin = normalizeDataOrigin(raw.dataOrigin);

  return {
    external_sku: externalSku,
    ean_barcode: raw.ean?.trim() || null,
    brand: raw.brand?.trim() || null,
    raw_name: rawName,
    normalized_search_text: normalizeSearchText(rawName),
    category_name: raw.categoryPath?.trim() || null,
    image_url: raw.imageUrl?.trim() || null,
    product_url: raw.productUrl?.trim() || null,
    net_quantity: quantity?.quantity ?? null,
    unit_type: unitType,
    price,
    unit_price: unitPrice,
    source_updated_at: raw.sourceUpdatedAt?.trim() || null,
    ...(loyaltyPrice !== null ? { loyalty_price: round2(loyaltyPrice) } : {}),
    ...(promoType !== undefined ? { promo_type: promoType } : {}),
    ...(promoMinUnits !== undefined ? { promo_min_units: promoMinUnits } : {}),
    ...(validUntil !== undefined ? { valid_until: validUntil } : {}),
    ...(dataOrigin !== undefined ? { data_origin: dataOrigin } : {}),
    ...(refPricing.unrecognizedFormat
      ? { unrecognizedReferenceFormat: refPricing.unrecognizedFormat }
      : {}),
  };
}

async function updateSyncRun(
  supabase: TypedSupabaseClient,
  syncRunId: string,
  patch: SyncRunUpdate,
): Promise<void> {
  const { error } = await supabase
    .from('sync_runs')
    .update(patch)
    .eq('id', syncRunId);

  if (error) {
    throw new Error(
      `Error actualizando sync_runs (${syncRunId}): ${error.message}`,
    );
  }
}

/**
 * Registra directamente una ejecución fallida en `sync_runs` cuando un conector
 * aborta antes de llegar al pipeline de ingesta (p. ej. fallo HTTP al listar categorías).
 */
export async function recordFailedSyncRun(
  supabase: TypedSupabaseClient,
  params: {
    supermarketSlug: string;
    postalCode: string;
    errorMessage: string;
    productsFetched?: number;
    now?: Date;
  },
): Promise<string> {
  const nowIso = (params.now ?? new Date()).toISOString();
  const { data, error } = await supabase
    .from('sync_runs')
    .insert({
      supermarket_slug: params.supermarketSlug,
      postal_code: params.postalCode,
      started_at: nowIso,
      finished_at: nowIso,
      status: 'error',
      products_fetched: params.productsFetched ?? 0,
      products_upserted: 0,
      prices_inserted: 0,
      error_message: params.errorMessage,
    })
    .select('id')
    .single();

  if (error || !data) {
    throw new Error(
      `Error registrando fallo en sync_runs: ${error?.message ?? 'sin id'}`,
    );
  }

  return data.id;
}

/**
 * Pipeline compartido de ingesta para todos los supermercados:
 * 1. Crea fila `running` en `sync_runs`.
 * 2. Circuit breaker si llegan 0 productos válidos (aborta sin modificar datos previos y marca `error`).
 * 3. Normaliza con `src/lib/normalizer.ts` y hace upsert en `supermarket_products` por `(supermarket_id, external_sku)`.
 * 4. Inserta en `price_records` de forma diferencial (solo si cambió el precio/unitario o pasaron >24 h).
 * 5. Actualiza `sync_runs` con el resumen final (`ok` o `error`).
 */
export async function ingestProducts(
  supabase: TypedSupabaseClient,
  rawProducts: RawSupermarketProduct[],
  options: IngestOptions,
): Promise<IngestResult> {
  const now = options.now ?? new Date();
  const startedAt = now.toISOString();
  const productsFetched = options.productsFetched ?? rawProducts.length;

  const { data: syncRunRow, error: syncRunInsertError } = await supabase
    .from('sync_runs')
    .insert({
      supermarket_slug: options.supermarketSlug,
      postal_code: options.postalCode,
      started_at: startedAt,
      status: 'running',
      products_fetched: productsFetched,
      products_upserted: 0,
      prices_inserted: 0,
    })
    .select('id')
    .single();

  if (syncRunInsertError || !syncRunRow) {
    throw new Error(
      `Error creando registro inicial en sync_runs: ${
        syncRunInsertError?.message ?? 'sin id'
      }`,
    );
  }

  const syncRunId = syncRunRow.id;

  const normalizedBySku = new Map<string, NormalizedIngestProduct>();
  for (const raw of rawProducts) {
    const normalized = normalizeRawProduct(raw);
    if (normalized) {
      normalizedBySku.set(normalized.external_sku, normalized);
    }
  }
  const normalizedProducts = Array.from(normalizedBySku.values());

  // Circuit breaker: nunca borrar ni tocar tablas de catálogo/precios si llegaron 0 productos válidos.
  if (normalizedProducts.length === 0) {
    const finishedAt = (options.now ?? new Date()).toISOString();
    const errorMessage =
      options.errorMessage ??
      'Circuit breaker: 0 productos válidos recibidos para ingesta; se aborta sin modificar datos previos.';

    await updateSyncRun(supabase, syncRunId, {
      status: 'error',
      finished_at: finishedAt,
      products_fetched: productsFetched,
      products_upserted: 0,
      prices_inserted: 0,
      error_message: errorMessage,
    });

    return {
      syncRunId,
      supermarketSlug: options.supermarketSlug,
      postalCode: options.postalCode,
      storeZoneId: null,
      status: 'error',
      startedAt,
      finishedAt,
      productsFetched,
      productsUpserted: 0,
      pricesInserted: 0,
      pricesSkippedUnchanged: 0,
      circuitBreakerTriggered: true,
      errorMessage,
    };
  }

  try {
    const { data: supermarket, error: supermarketError } = await supabase
      .from('supermarkets')
      .select('id')
      .eq('slug', options.supermarketSlug)
      .single();

    if (supermarketError || !supermarket) {
      throw new Error(
        `No se encontró el supermercado "${options.supermarketSlug}" en la tabla supermarkets: ${
          supermarketError?.message ?? 'sin resultados'
        }`,
      );
    }

    const storeZonePayload: {
      supermarket_id: string;
      postal_code: string;
      external_store_id?: string | null;
    } = {
      supermarket_id: supermarket.id,
      postal_code: options.postalCode,
      ...(options.externalStoreId !== undefined
        ? { external_store_id: options.externalStoreId }
        : {}),
    };

    const { data: storeZone, error: zoneError } = await supabase
      .from('store_zones')
      .upsert(storeZonePayload, { onConflict: 'supermarket_id,postal_code' })
      .select('id')
      .single();

    if (zoneError || !storeZone) {
      throw new Error(
        `Error guardando store_zone para CP ${options.postalCode}: ${
          zoneError?.message ?? 'sin id'
        }`,
      );
    }

    const skuToProductId = new Map<string, string>();
    const productRows: SupermarketProductInsert[] = normalizedProducts.map(
      (p) => ({
        supermarket_id: supermarket.id,
        external_sku: p.external_sku,
        ean_barcode: p.ean_barcode,
        brand: p.brand,
        raw_name: p.raw_name,
        normalized_search_text: p.normalized_search_text,
        category_name: p.category_name,
        image_url: p.image_url,
        product_url: p.product_url,
        net_quantity: p.net_quantity,
        unit_type: p.unit_type,
        last_seen_at: startedAt,
      }),
    );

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
      {
        price: number;
        unit_price: number | null | undefined;
        base_quantity: number | null | undefined;
        loyalty_price: number | null | undefined;
        promo_type: string | null | undefined;
        valid_until: string | null | undefined;
        recordedAtMs: number;
      }
    >();

    if (!options.forcePrices && productIds.length > 0) {
      const cutoffIso = new Date(
        now.getTime() - DIFFERENTIAL_PRICE_WINDOW_MS,
      ).toISOString();

      for (const idBatch of chunkArray(productIds, PRICE_LOOKUP_CHUNK_SIZE)) {
        const { data: recentRows, error: recentError } = await supabase
          .from('price_records')
          .select(
            'supermarket_product_id, price, unit_price, base_quantity, loyalty_price, promo_type, valid_until, recorded_at',
          )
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
          if (!row.supermarket_product_id || !row.recorded_at) {
            continue;
          }
          const recordedAtMs = Date.parse(row.recorded_at);
          if (!Number.isFinite(recordedAtMs)) {
            continue;
          }
          const existing = latestRecentByProductId.get(
            row.supermarket_product_id,
          );
          if (!existing || recordedAtMs > existing.recordedAtMs) {
            latestRecentByProductId.set(row.supermarket_product_id, {
              price: round2(Number(row.price)),
              unit_price:
                row.unit_price === undefined
                  ? undefined
                  : row.unit_price === null
                    ? null
                    : round4(Number(row.unit_price)),
              base_quantity:
                row.base_quantity === undefined
                  ? undefined
                  : row.base_quantity === null
                    ? null
                    : round4(Number(row.base_quantity)),
              loyalty_price:
                row.loyalty_price === undefined
                  ? undefined
                  : row.loyalty_price === null
                    ? null
                    : round2(Number(row.loyalty_price)),
              promo_type: row.promo_type,
              valid_until: row.valid_until,
              recordedAtMs,
            });
          }
        }
      }
    }

    const pricesToInsert: PriceRecordInsert[] = [];
    let pricesSkippedUnchanged = 0;

    for (const product of normalizedProducts) {
      const productId = skuToProductId.get(product.external_sku);
      if (!productId) {
        continue;
      }

      const nextBaseQuantity =
        product.net_quantity === null ? null : round4(product.net_quantity);
      const nextLoyaltyPrice = product.loyalty_price ?? null;
      const nextPromoType = product.promo_type ?? 'none';
      const nextValidUntil = product.valid_until ?? null;

      const recent = latestRecentByProductId.get(productId);
      if (recent) {
        const ageMs = now.getTime() - recent.recordedAtMs;
        const withinWindow = ageMs <= DIFFERENTIAL_PRICE_WINDOW_MS;
        const samePrice = recent.price === product.price;
        const sameUnitPrice =
          recent.unit_price === undefined ||
          recent.unit_price === product.unit_price;
        const sameBaseQuantity =
          recent.base_quantity === undefined ||
          recent.base_quantity === nextBaseQuantity;
        const sameLoyaltyPrice =
          recent.loyalty_price === undefined ||
          recent.loyalty_price === nextLoyaltyPrice;
        const samePromoType =
          recent.promo_type === undefined ||
          (recent.promo_type ?? 'none') === nextPromoType;
        const sameValidUntil =
          recent.valid_until === undefined ||
          sameNullableTimestamp(recent.valid_until, nextValidUntil);

        if (
          withinWindow &&
          samePrice &&
          sameUnitPrice &&
          sameBaseQuantity &&
          sameLoyaltyPrice &&
          samePromoType &&
          sameValidUntil
        ) {
          pricesSkippedUnchanged += 1;
          continue;
        }
      }

      const nextDataOrigin: DataOrigin =
        product.data_origin ??
        normalizeDataOrigin(options.defaultDataOrigin) ??
        'ecommerce_api';

      pricesToInsert.push({
        supermarket_product_id: productId,
        store_zone_id: storeZone.id,
        price: product.price,
        unit_price: product.unit_price,
        base_quantity: nextBaseQuantity,
        ...(product.loyalty_price !== undefined
          ? { loyalty_price: product.loyalty_price }
          : {}),
        ...(product.promo_type !== undefined
          ? { promo_type: product.promo_type }
          : {}),
        ...(product.promo_min_units !== undefined
          ? { promo_min_units: product.promo_min_units }
          : {}),
        ...(product.valid_until !== undefined
          ? { valid_until: product.valid_until }
          : {}),
        data_origin: nextDataOrigin,
        source_updated_at: product.source_updated_at ?? startedAt,
        recorded_at: startedAt,
      });
    }

    for (const batch of chunkArray(pricesToInsert, UPSERT_CHUNK_SIZE)) {
      const { error: priceError } = await supabase
        .from('price_records')
        .insert(batch);

      if (priceError) {
        throw new Error(
          `Error insertando price_records: ${priceError.message}`,
        );
      }
    }

    const finishedAt = (options.now ?? new Date()).toISOString();
    const finalStatus = options.statusOverride ?? 'ok';
    const finalErrorMessage = options.errorMessage ?? null;

    await updateSyncRun(supabase, syncRunId, {
      status: finalStatus,
      finished_at: finishedAt,
      products_fetched: productsFetched,
      products_upserted: skuToProductId.size,
      prices_inserted: pricesToInsert.length,
      error_message: finalErrorMessage,
    });

    return {
      syncRunId,
      supermarketSlug: options.supermarketSlug,
      postalCode: options.postalCode,
      storeZoneId: storeZone.id,
      status: finalStatus,
      startedAt,
      finishedAt,
      productsFetched,
      productsUpserted: skuToProductId.size,
      pricesInserted: pricesToInsert.length,
      pricesSkippedUnchanged,
      circuitBreakerTriggered: false,
      errorMessage: finalErrorMessage,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const finishedAt = (options.now ?? new Date()).toISOString();
    try {
      await updateSyncRun(supabase, syncRunId, {
        status: 'error',
        finished_at: finishedAt,
        error_message: message,
      });
    } catch {
      // No enmascarar el error original si también falla la actualización de auditoría.
    }
    throw error;
  }
}
