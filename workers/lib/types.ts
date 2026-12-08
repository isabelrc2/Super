import type {
  DataOrigin,
  PromoType,
  SupermarketSlug,
  SyncRunStatus,
  UnitType,
} from '../../src/types/database';

export type { DataOrigin, PromoType, SyncRunStatus };

/**
 * Contrato común de salida para todos los conectores de supermercados
 * (Mercadona, Dia, Consum, agregadores) antes de pasar por el pipeline compartido.
 */
export interface RawSupermarketProduct {
  supermarketSlug: SupermarketSlug | string;
  externalId: string;
  ean: string | null;
  name: string;
  brand: string | null;
  price: number;
  referencePrice: number | null;
  /** Formato oficial del precio de referencia si la API lo provee (ej. 'L', 'kg', 'ud', '100 g', '100 ml', 'dc'). */
  referenceFormat?: string | null;
  packSizeText: string | null;
  categoryPath: string | null;
  imageUrl: string | null;
  productUrl?: string | null;
  postalCode: string;
  sourceUpdatedAt?: string | null;
  loyaltyPrice?: number | null;
  promoType?: PromoType | null;
  promoMinUnits?: number | null;
  validUntil?: string | null;
  dataOrigin?: DataOrigin | null;
}

/**
 * Producto normalizado listo para persistir en `supermarket_products` y `price_records`.
 */
export interface NormalizedIngestProduct {
  external_sku: string;
  ean_barcode: string | null;
  brand: string | null;
  raw_name: string;
  normalized_search_text: string;
  category_name: string | null;
  image_url: string | null;
  product_url: string | null;
  net_quantity: number | null;
  unit_type: UnitType | null;
  price: number;
  unit_price: number | null;
  source_updated_at: string | null;
  loyalty_price?: number | null;
  promo_type?: PromoType;
  promo_min_units?: number;
  valid_until?: string | null;
  data_origin?: DataOrigin;
  unrecognizedReferenceFormat?: string;
}

/**
 * Opciones de ejecución para `ingestProducts`.
 */
export interface IngestOptions {
  supermarketSlug: SupermarketSlug | string;
  postalCode: string;
  externalStoreId?: string | null;
  /** Total de productos leídos antes de filtrar descartes o deduplicar. */
  productsFetched?: number;
  /** Si es true, omite la ventana diferencial de 24 h e inserta todos los precios. */
  forcePrices?: boolean;
  /** Reloj inyectable para tests deterministas. */
  now?: Date;
  /** Origen por defecto para price_records cuando el producto no especifica `dataOrigin`. */
  defaultDataOrigin?: DataOrigin;
  /** Permite marcar una ejecución como error parcial (p. ej. >10% categorías fallidas). */
  statusOverride?: 'ok' | 'error';
  errorMessage?: string | null;
}

/**
 * Resultado estructurado de una ejecución del pipeline de ingesta común.
 */
export interface IngestResult {
  syncRunId: string;
  supermarketSlug: string;
  postalCode: string;
  storeZoneId: string | null;
  status: SyncRunStatus;
  startedAt: string;
  finishedAt: string;
  productsFetched: number;
  productsUpserted: number;
  pricesInserted: number;
  pricesSkippedUnchanged: number;
  circuitBreakerTriggered: boolean;
  errorMessage: string | null;
}
