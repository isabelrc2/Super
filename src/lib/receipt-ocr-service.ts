import {
  extractQuantityAndUnit,
  normalizeSearchText,
  stripAccents,
} from '@/lib/normalizer';
import {
  detectReceiptSupermarket,
  expandReceiptAbbreviation,
  extractTextFromPdfBuffer,
  getSupermarketNameBySlug,
  isValidSupermarketSlug,
  normalizeSupermarketSlugInput,
  parseReceiptText,
  type ParsedReceiptDocument,
  type ParsedReceiptItem,
} from '@/lib/receipt-abbreviations';
import {
  DEFAULT_POSTAL_CODE,
  isValidPostalCode,
  selectLatestPriceRecords,
} from '@/lib/search-service';
import {
  getSupabaseAdminClient,
  type ReceiptSourceType,
  type ReceiptUpload,
  type SupermarketSlug,
  type TypedSupabaseClient,
  type UnitType,
} from '@/lib/supabase';
import { ingestProducts } from '../../workers/lib/ingest';
import type { IngestResult, RawSupermarketProduct } from '../../workers/lib/types';

export const PRICE_MIN_EUR = 0.05;
export const PRICE_MAX_EUR = 500;
export const OUTLIER_MIN_RATIO = 0.2;
export const OUTLIER_MAX_RATIO = 4.0;
export const MAX_RECEIPT_FILE_BYTES = 6 * 1024 * 1024;
export const DEFAULT_GEMINI_OCR_MODEL = 'gemini-2.5-flash';

export type ReceiptErrorCode =
  | 'INVALID_INPUT'
  | 'GEMINI_KEY_REQUIRED'
  | 'GEMINI_OCR_FAILED'
  | 'NO_ITEMS_DETECTED'
  | 'PRICE_OUTLIER'
  | 'SUPERMARKET_REQUIRED'
  | 'NOT_FOUND';

export class ReceiptServiceError extends Error {
  statusCode: number;
  code: ReceiptErrorCode;
  details?: Record<string, unknown>;

  constructor(
    message: string,
    statusCode = 400,
    code: ReceiptErrorCode = 'INVALID_INPUT',
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ReceiptServiceError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export type OutlierEvaluation = {
  valid: boolean;
  isOutlier: boolean;
  hardError: string | null;
  benchmarkMedian: number | null;
  ratio: number | null;
  comparedUnitType: UnitType | 'container' | null;
  minAllowed: number | null;
  maxAllowed: number | null;
  reason: string | null;
};

export type ReceiptCanonicalMatchMethod =
  | 'ean'
  | 'white_label_key'
  | 'trigram'
  | 'token_search'
  | 'unmatched';

export type ParsedReceiptCandidateLine = {
  lineId: string;
  lineNumber: number;
  rawLine: string;
  rawDescription: string;
  expandedName: string;
  detectedBrand: string | null;
  ean: string | null;
  packSizeText: string | null;
  netQuantity: number | null;
  unitType: UnitType | null;
  quantity: number;
  price: number;
  lineTotal: number;
  loyaltyPrice: number | null;
  isWeighted: boolean;
  canonicalProductId: string | null;
  canonicalName: string | null;
  canonicalBaseUnit: UnitType | null;
  matchMethod: ReceiptCanonicalMatchMethod;
  matchConfidence: number;
  benchmarkMedian: number | null;
  benchmarkComparedUnit: UnitType | 'container' | null;
  isOutlier: boolean;
  outlierReason: string | null;
  selectedByDefault: boolean;
};

export type ParseReceiptResult = {
  supermarketSlug: SupermarketSlug | null;
  supermarketDetected: boolean;
  postalCode: string;
  purchaseDate: string;
  sourceType: ReceiptSourceType;
  extractionEngine:
    | 'deterministic_pdf'
    | 'deterministic_text'
    | 'gemini_flash_ocr';
  geminiAvailable: boolean;
  itemsDetected: number;
  outlierCount: number;
  lines: ParsedReceiptCandidateLine[];
};

export type ConfirmedReceiptLineInput = {
  rawLine?: string;
  expandedName: string;
  brand?: string | null;
  ean?: string | null;
  packSizeText?: string | null;
  price: number | string;
  loyaltyPrice?: number | string | null;
  canonicalProductId?: string | null;
  confirmOutlier?: boolean;
};

export type ConfirmReceiptResult = {
  receiptUpload: ReceiptUpload;
  ingest: IngestResult;
  canonicalLinksApplied: number;
  supermarketSlug: SupermarketSlug;
  supermarketName: string;
  postalCode: string;
};

export type ReceiptUploadHistoryItem = {
  id: string;
  supermarketId: string;
  supermarketSlug: string;
  supermarketName: string;
  postalCode: string;
  purchaseDate: string;
  sourceType: ReceiptSourceType | string;
  itemsDetected: number;
  itemsIngested: number;
  createdAt: string;
};

type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

export function parseNumericPrice(value: unknown): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const normalized =
    typeof value === 'string'
      ? value.trim().replace(/€/g, '').replace(/\s+/g, '').replace(',', '.')
      : value;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Calcula la mediana estadística de una lista de números positivos finitos.
 */
export function computeMedian(values: number[]): number | null {
  const valid = values
    .filter((v) => Number.isFinite(v) && v > 0)
    .sort((a, b) => a - b);
  if (valid.length === 0) {
    return null;
  }
  const mid = Math.floor(valid.length / 2);
  if (valid.length % 2 === 1) {
    return valid[mid]!;
  }
  return (valid[mid - 1]! + valid[mid]!) / 2;
}

function formatEuroEs(value: number): string {
  return new Intl.NumberFormat('es-ES', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

/**
 * Validador anti-outliers compartido entre `/tickets` y `/escaner`:
 * - Rechaza precios `<= 0`, `< 0,05 €` o `> 500 €`, o `loyaltyPrice >= price`.
 * - Compara contra la mediana canónica (`0.2x..4.0x`), priorizando `unitPrice`
 *   cuando comparten unidad base para no penalizar formatos multi-pack.
 */
export function evaluatePriceOutlier(params: {
  price: number;
  loyaltyPrice?: number | null;
  netQuantity?: number | null;
  unitType?: UnitType | null;
  benchmarkPrices?: number[];
  benchmarkUnitPrices?: number[];
  benchmarkUnitType?: UnitType | null;
}): OutlierEvaluation {
  const { price, loyaltyPrice } = params;

  if (!Number.isFinite(price) || price <= 0) {
    return {
      valid: false,
      isOutlier: false,
      hardError: 'El precio debe ser un número positivo mayor que 0 €.',
      benchmarkMedian: null,
      ratio: null,
      comparedUnitType: null,
      minAllowed: null,
      maxAllowed: null,
      reason: null,
    };
  }

  if (price < PRICE_MIN_EUR || price > PRICE_MAX_EUR) {
    return {
      valid: false,
      isOutlier: true,
      hardError: `Precio fuera de rango razonable (${formatEuroEs(PRICE_MIN_EUR)} € – ${formatEuroEs(PRICE_MAX_EUR)} €). Revisa el importe.`,
      benchmarkMedian: null,
      ratio: null,
      comparedUnitType: null,
      minAllowed: PRICE_MIN_EUR,
      maxAllowed: PRICE_MAX_EUR,
      reason: `Importe ${formatEuroEs(price)} € fuera del rango admitido.`,
    };
  }

  if (loyaltyPrice !== null && loyaltyPrice !== undefined) {
    if (!Number.isFinite(loyaltyPrice) || loyaltyPrice <= 0) {
      return {
        valid: false,
        isOutlier: false,
        hardError: 'El precio con tarjeta club debe ser mayor que 0 €.',
        benchmarkMedian: null,
        ratio: null,
        comparedUnitType: null,
        minAllowed: null,
        maxAllowed: null,
        reason: null,
      };
    }
    if (loyaltyPrice >= price) {
      return {
        valid: false,
        isOutlier: false,
        hardError:
          'El precio con tarjeta club debe ser estrictamente inferior al PVP general.',
        benchmarkMedian: null,
        ratio: null,
        comparedUnitType: null,
        minAllowed: null,
        maxAllowed: null,
        reason: null,
      };
    }
  }

  const unitMedian = computeMedian(params.benchmarkUnitPrices ?? []);
  const containerMedian = computeMedian(params.benchmarkPrices ?? []);

  const canCompareByUnit =
    unitMedian !== null &&
    params.netQuantity !== null &&
    params.netQuantity !== undefined &&
    Number.isFinite(params.netQuantity) &&
    params.netQuantity > 0 &&
    params.unitType !== null &&
    params.unitType !== undefined &&
    (!params.benchmarkUnitType || params.benchmarkUnitType === params.unitType);

  let comparedValue: number | null = null;
  let benchmarkMedian: number | null = null;
  let comparedUnitType: UnitType | 'container' | null = null;

  if (canCompareByUnit) {
    comparedValue = round4(price / (params.netQuantity as number));
    benchmarkMedian = round4(unitMedian);
    comparedUnitType = params.unitType as UnitType;
  } else if (containerMedian !== null) {
    comparedValue = round2(price);
    benchmarkMedian = round2(containerMedian);
    comparedUnitType = 'container';
  }

  if (comparedValue === null || benchmarkMedian === null || benchmarkMedian <= 0) {
    return {
      valid: true,
      isOutlier: false,
      hardError: null,
      benchmarkMedian: null,
      ratio: null,
      comparedUnitType: null,
      minAllowed: null,
      maxAllowed: null,
      reason: null,
    };
  }

  const ratio = round4(comparedValue / benchmarkMedian);
  const minAllowed = round2(benchmarkMedian * OUTLIER_MIN_RATIO);
  const maxAllowed = round2(benchmarkMedian * OUTLIER_MAX_RATIO);
  const isOutlier = ratio < OUTLIER_MIN_RATIO || ratio > OUTLIER_MAX_RATIO;

  const unitSuffix =
    comparedUnitType === 'kg'
      ? '€/kg'
      : comparedUnitType === 'l'
        ? '€/L'
        : comparedUnitType === 'ud'
          ? '€/ud'
          : '€';

  const reason = isOutlier
    ? `El precio (${formatEuroEs(comparedValue)} ${unitSuffix}) se desvía de la mediana actual (${formatEuroEs(benchmarkMedian)} ${unitSuffix}, rango habitual ${formatEuroEs(minAllowed)}–${formatEuroEs(maxAllowed)} ${unitSuffix}). Comprueba si falta una coma decimal.`
    : null;

  return {
    valid: true,
    isOutlier,
    hardError: null,
    benchmarkMedian,
    ratio,
    comparedUnitType,
    minAllowed,
    maxAllowed,
    reason,
  };
}

// ============================================================================
// Extracción multimodal opcional vía Gemini Flash Free Tier (GEMINI_API_KEY)
// ============================================================================

type GeminiReceiptJson = {
  supermarket?: string | null;
  postalCode?: string | null;
  purchaseDate?: string | null;
  items?: Array<{
    rawLine?: string;
    quantity?: number;
    unitPrice?: number;
    lineTotal?: number;
    loyaltyDiscount?: number | null;
    ean?: string | null;
    weightKg?: number | null;
    pricePerKg?: number | null;
  }>;
};

const GEMINI_RECEIPT_PROMPT = [
  'Eres un extractor estructurado de tickets de supermercados de España (Lidl, Aldi, Carrefour, Alcampo, El Corte Inglés, Mercadona, Dia, Consum, BM, Ahorramas).',
  'Devuelve ÚNICAMENTE un objeto JSON válido con esta estructura:',
  '{',
  '  "supermarket": "lidl|aldi|carrefour|alcampo|eci|mercadona|dia|consum|bm|ahorramas|null",',
  '  "postalCode": "5 dígitos o null",',
  '  "purchaseDate": "YYYY-MM-DD o null",',
  '  "items": [',
  '    {',
  '      "rawLine": "texto tal cual aparece en el ticket",',
  '      "quantity": 1,',
  '      "unitPrice": 0.95,',
  '      "lineTotal": 0.95,',
  '      "loyaltyDiscount": null,',
  '      "ean": null,',
  '      "weightKg": null,',
  '      "pricePerKg": null',
  '    }',
  '  ]',
  '}',
  'Reglas:',
  '- Excluye totales, subtotales, IVA, métodos de pago, cambio y bolsas sin producto.',
  '- Si hay un descuento de tarjeta club / Lidl Plus asociado al producto anterior, pon el descuento positivo en "loyaltyDiscount" y mantén "unitPrice" como el PVP general antes del descuento.',
  '- Si es un producto a granel por peso (kg), indica "weightKg" y "pricePerKg".',
  '- Todos los precios en euros con punto decimal.',
].join('\n');

export async function extractReceiptViaGeminiFlash(params: {
  fileBytes: Uint8Array;
  mimeType: string;
  supermarketSlugHint?: SupermarketSlug | null;
  geminiApiKey?: string;
  model?: string;
  fetchFn?: FetchLike;
}): Promise<ParsedReceiptDocument> {
  const apiKey = params.geminiApiKey?.trim() ?? process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new ReceiptServiceError(
      'El OCR de fotos requiere configurar GEMINI_API_KEY (nivel gratuito en Google AI Studio). También puedes subir el ticket digital en PDF o pegar el texto del ticket sin ninguna clave.',
      422,
      'GEMINI_KEY_REQUIRED',
    );
  }

  const model =
    params.model?.trim() ||
    process.env.GEMINI_OCR_MODEL?.trim() ||
    DEFAULT_GEMINI_OCR_MODEL;
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const fetchFn = params.fetchFn ?? fetch;
  const base64Data = Buffer.from(params.fileBytes).toString('base64');

  const response = await fetchFn(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: GEMINI_RECEIPT_PROMPT },
            {
              inline_data: {
                mime_type: params.mimeType,
                data: base64Data,
              },
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0,
        responseMimeType: 'application/json',
      },
    }),
  });

  if (!response.ok) {
    throw new ReceiptServiceError(
      `Gemini Flash OCR respondió HTTP ${response.status}. Puedes pegar el texto del ticket manualmente.`,
      502,
      'GEMINI_OCR_FAILED',
    );
  }

  const payload = (await response.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
    }>;
  };
  const rawJsonText =
    payload.candidates?.[0]?.content?.parts
      ?.map((part) => part.text ?? '')
      .join('')
      .trim() ?? '';

  if (!rawJsonText) {
    throw new ReceiptServiceError(
      'Gemini Flash no devolvió líneas legibles para esta imagen.',
      422,
      'NO_ITEMS_DETECTED',
    );
  }

  let parsedJson: GeminiReceiptJson;
  try {
    const cleaned = rawJsonText
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();
    parsedJson = JSON.parse(cleaned) as GeminiReceiptJson;
  } catch {
    throw new ReceiptServiceError(
      'La respuesta OCR de Gemini Flash no tuvo formato JSON válido.',
      502,
      'GEMINI_OCR_FAILED',
    );
  }

  const detectedSlug =
    params.supermarketSlugHint ??
    normalizeSupermarketSlugInput(parsedJson.supermarket) ??
    detectReceiptSupermarket(parsedJson.supermarket ?? '');
  const detectedCp =
    parsedJson.postalCode && isValidPostalCode(parsedJson.postalCode)
      ? parsedJson.postalCode.trim()
      : null;
  const detectedDate =
    parsedJson.purchaseDate && /^\d{4}-\d{2}-\d{2}$/.test(parsedJson.purchaseDate.trim())
      ? parsedJson.purchaseDate.trim()
      : null;

  const items: ParsedReceiptItem[] = [];
  const rawItems = Array.isArray(parsedJson.items) ? parsedJson.items : [];

  for (let idx = 0; idx < rawItems.length; idx += 1) {
    const entry = rawItems[idx];
    const rawDesc = entry?.rawLine?.trim() ?? '';
    if (!rawDesc) {
      continue;
    }

    const isWeighted =
      typeof entry.pricePerKg === 'number' &&
      Number.isFinite(entry.pricePerKg) &&
      entry.pricePerKg > 0;
    const qty =
      typeof entry.quantity === 'number' &&
      Number.isFinite(entry.quantity) &&
      entry.quantity >= 1
        ? Math.round(entry.quantity)
        : 1;

    const unitPrice = isWeighted
      ? round2(entry.pricePerKg as number)
      : parseNumericPrice(entry.unitPrice) ??
        (parseNumericPrice(entry.lineTotal) !== null
          ? round2((parseNumericPrice(entry.lineTotal) as number) / qty)
          : null);

    if (unitPrice === null || unitPrice <= 0) {
      continue;
    }

    const lineTotal =
      parseNumericPrice(entry.lineTotal) ?? round2(unitPrice * qty);

    const expanded = expandReceiptAbbreviation(rawDesc, detectedSlug);
    let expandedName = expanded.expandedName;
    let netQuantity = expanded.quantityAndUnit?.quantity ?? null;
    let unitType: UnitType | null = expanded.quantityAndUnit?.unit ?? null;
    let packSizeText = expanded.packSizeText;

    if (isWeighted) {
      netQuantity = 1;
      unitType = 'kg';
      packSizeText = '1 kg';
      if (!/\b1\s*kg\b/i.test(expandedName)) {
        expandedName = `${expandedName} 1 kg`;
      }
    }

    let loyaltyPrice: number | null = null;
    let loyaltyDiscountTotal: number | null = null;
    const rawDiscount = parseNumericPrice(entry.loyaltyDiscount);
    if (rawDiscount !== null && rawDiscount !== 0) {
      const absDisc = Math.abs(rawDiscount);
      const perUnitDisc = isWeighted || qty <= 1 ? absDisc : absDisc / qty;
      const candidate = round2(unitPrice - perUnitDisc);
      if (candidate > 0 && candidate < unitPrice) {
        loyaltyPrice = candidate;
        loyaltyDiscountTotal = round2(absDisc);
      }
    }

    const cleanEan =
      entry.ean && /^\d{8,14}$/.test(entry.ean.trim()) ? entry.ean.trim() : null;

    items.push({
      lineNumber: idx + 1,
      rawLine: rawDesc,
      rawDescription: rawDesc,
      expandedName,
      detectedBrand: expanded.detectedBrand,
      ean: cleanEan,
      packSizeText,
      netQuantity,
      unitType,
      quantity: qty,
      unitPrice,
      lineTotal: round2(lineTotal),
      loyaltyPrice,
      loyaltyDiscountTotal,
      isWeighted,
    });
  }

  return {
    supermarketSlug: detectedSlug,
    postalCode: detectedCp,
    purchaseDate: detectedDate,
    items,
    skippedLines: 0,
  };
}

// ============================================================================
// Sugerencia de emparejamiento canónico (EAN -> clave blanca -> pg_trgm -> tokens)
// ============================================================================

const RECEIPT_STOPWORDS = new Set([
  'de',
  'del',
  'la',
  'las',
  'el',
  'los',
  'en',
  'con',
  'para',
  'por',
  'y',
  'e',
  'a',
  'al',
  'un',
  'una',
]);

const RECEIPT_QUANTITY_STRIP_REGEX =
  /\b(?:pack\s*)?\d+\s*(?:(?:uds?|unid|unidades|u)\.?\s*)?x\s*\d+(?:[.,]\d+)?\s*(?:kilos?|kg|gramos|grs?|mg|g|litros?|lts?|ml|cl|dl|cc|l|unidades?|unid|uds?|u|rollos?|capsulas?)\b|\b\d+(?:\.\d{3})*(?:[.,]\d+)?\s*(?:kilos?|kg|gramos|grs?|mg|g|litros?|lts?|ml|cl|dl|cc|l|unidades?|unid|uds?|u|rollos?|capsulas?)\b/g;

function extractReceiptCoreTokens(expandedName: string): string[] {
  const normalized = normalizeSearchText(expandedName)
    .replace(RECEIPT_QUANTITY_STRIP_REGEX, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!normalized) {
    return [];
  }

  return normalized
    .split(' ')
    .filter((tok) => tok && !RECEIPT_STOPWORDS.has(tok) && !/^\d+$/.test(tok));
}

export function buildReceiptWhiteLabelKey(
  expandedName: string,
  unitType: UnitType | null,
): string | null {
  if (!unitType) {
    return null;
  }
  const tokens = extractReceiptCoreTokens(expandedName);
  if (tokens.length === 0) {
    return null;
  }
  return `${tokens.join('_')}_${unitType}`;
}

type CanonicalRow = {
  id: string;
  canonical_key: string;
  canonical_name: string;
  normalized_name: string;
  base_unit: UnitType | null;
  ean: string | null;
};

async function loadCanonicalBenchmarks(
  supabase: TypedSupabaseClient,
  canonicalIds: string[],
  postalCode: string,
  now: Date,
): Promise<
  Map<
    string,
    { prices: number[]; unitPrices: number[]; unitType: UnitType | null }
  >
> {
  const result = new Map<
    string,
    { prices: number[]; unitPrices: number[]; unitType: UnitType | null }
  >();
  if (canonicalIds.length === 0) {
    return result;
  }

  const [zonesRes, productsRes] = await Promise.all([
    supabase
      .from('store_zones')
      .select('id')
      .eq('postal_code', postalCode),
    supabase
      .from('supermarket_products')
      .select('id, canonical_product_id, unit_type')
      .in('canonical_product_id', canonicalIds)
      .limit(400),
  ]);

  const zoneIds = (zonesRes.data ?? []).map((z) => z.id);
  const products = productsRes.data ?? [];
  const productIds = products.map((p) => p.id);

  if (zoneIds.length === 0 || productIds.length === 0) {
    return result;
  }

  const nowIso = now.toISOString();
  const { data: priceRows } = await supabase
    .from('price_records')
    .select(
      'id, supermarket_product_id, store_zone_id, price, unit_price, valid_until, recorded_at',
    )
    .in('store_zone_id', zoneIds)
    .in('supermarket_product_id', productIds)
    .or(`valid_until.is.null,valid_until.gte.${nowIso}`)
    .order('recorded_at', { ascending: false })
    .limit(800);

  const latestByProductZone = selectLatestPriceRecords(priceRows ?? [], now);
  const productMeta = new Map(
    products.map((p) => [
      p.id,
      { canonicalId: p.canonical_product_id, unitType: p.unit_type },
    ]),
  );

  for (const row of latestByProductZone.values()) {
    if (!row.supermarket_product_id) {
      continue;
    }
    const meta = productMeta.get(row.supermarket_product_id);
    if (!meta?.canonicalId) {
      continue;
    }
    const entry = result.get(meta.canonicalId) ?? {
      prices: [],
      unitPrices: [],
      unitType: meta.unitType,
    };
    const priceNum = Number(row.price);
    if (Number.isFinite(priceNum) && priceNum > 0) {
      entry.prices.push(priceNum);
    }
    const unitNum = row.unit_price === null ? null : Number(row.unit_price);
    if (unitNum !== null && Number.isFinite(unitNum) && unitNum > 0) {
      entry.unitPrices.push(unitNum);
    }
    if (!entry.unitType && meta.unitType) {
      entry.unitType = meta.unitType;
    }
    result.set(meta.canonicalId, entry);
  }

  return result;
}

/**
 * Parsea un ticket (texto plano, PDF digital o imagen con Gemini Flash opcional),
 * expande abreviaturas de caja, sugiere emparejamiento en `canonical_products` y
 * evalúa alertas anti-outliers frente a la mediana del CP.
 */
export async function parseAndMatchReceipt(
  params: {
    rawText?: string | null;
    fileBytes?: Uint8Array | null;
    mimeType?: string | null;
    fileName?: string | null;
    supermarketSlug?: string | null;
    postalCode?: string | null;
    purchaseDate?: string | null;
  },
  deps: {
    adminSupabase?: TypedSupabaseClient;
    geminiApiKey?: string;
    fetchFn?: FetchLike;
    now?: Date;
  } = {},
): Promise<ParseReceiptResult> {
  const now = deps.now ?? new Date();
  const geminiKey =
    deps.geminiApiKey !== undefined
      ? deps.geminiApiKey.trim()
      : process.env.GEMINI_API_KEY?.trim() ?? '';
  const geminiAvailable = Boolean(geminiKey);

  const hintSlug = normalizeSupermarketSlugInput(params.supermarketSlug);
  const mime = params.mimeType?.trim().toLowerCase() ?? '';
  const lowerFileName = params.fileName?.trim().toLowerCase() ?? '';
  const isPdf =
    mime === 'application/pdf' || lowerFileName.endsWith('.pdf');
  const isImage =
    mime.startsWith('image/') ||
    /\.(?:png|jpe?g|webp)$/i.test(lowerFileName);

  if (params.fileBytes && params.fileBytes.byteLength > MAX_RECEIPT_FILE_BYTES) {
    throw new ReceiptServiceError(
      'El archivo supera el límite máximo de 6 MB.',
      413,
      'INVALID_INPUT',
    );
  }

  let sourceType: ReceiptSourceType = 'manual_text';
  let extractionEngine: ParseReceiptResult['extractionEngine'] =
    'deterministic_text';
  let doc: ParsedReceiptDocument;

  if (params.fileBytes && params.fileBytes.byteLength > 0 && isPdf) {
    sourceType = 'digital_pdf';
    let pdfText = '';
    try {
      pdfText = extractTextFromPdfBuffer(params.fileBytes);
    } catch (err) {
      throw new ReceiptServiceError(
        err instanceof Error ? err.message : 'PDF inválido o corrupto.',
        400,
        'INVALID_INPUT',
      );
    }

    doc = parseReceiptText(pdfText, { supermarketSlugHint: hintSlug });
    extractionEngine = 'deterministic_pdf';

    // Si el PDF es una imagen escaneada sin capa de texto y existe GEMINI_API_KEY, usar fallback multimodal
    if (doc.items.length === 0 && geminiAvailable) {
      doc = await extractReceiptViaGeminiFlash({
        fileBytes: params.fileBytes,
        mimeType: 'application/pdf',
        supermarketSlugHint: hintSlug,
        geminiApiKey: geminiKey,
        fetchFn: deps.fetchFn,
      });
      extractionEngine = 'gemini_flash_ocr';
    }
  } else if (params.fileBytes && params.fileBytes.byteLength > 0 && isImage) {
    sourceType = 'photo_ocr';
    doc = await extractReceiptViaGeminiFlash({
      fileBytes: params.fileBytes,
      mimeType: mime || 'image/jpeg',
      supermarketSlugHint: hintSlug,
      geminiApiKey: geminiKey,
      fetchFn: deps.fetchFn,
    });
    extractionEngine = 'gemini_flash_ocr';
  } else {
    sourceType = 'manual_text';
    const textInput =
      params.rawText?.trim() ||
      (params.fileBytes && params.fileBytes.byteLength > 0
        ? Buffer.from(params.fileBytes).toString('utf8').trim()
        : '');

    if (!textInput) {
      throw new ReceiptServiceError(
        'Sube un ticket en PDF/imagen o pega el texto de tu ticket digital.',
        400,
        'INVALID_INPUT',
      );
    }

    doc = parseReceiptText(textInput, { supermarketSlugHint: hintSlug });
    extractionEngine = 'deterministic_text';
  }

  if (doc.items.length === 0) {
    throw new ReceiptServiceError(
      'No se detectaron líneas de producto con precio en el ticket. Comprueba el formato o pega el texto del ticket digital.',
      422,
      'NO_ITEMS_DETECTED',
    );
  }

  const effectiveSlug = hintSlug ?? doc.supermarketSlug;
  const requestedCp = params.postalCode?.trim();
  const postalCode =
    requestedCp && isValidPostalCode(requestedCp)
      ? requestedCp
      : doc.postalCode && isValidPostalCode(doc.postalCode)
        ? doc.postalCode
        : DEFAULT_POSTAL_CODE;

  const requestedDate = params.purchaseDate?.trim();
  const purchaseDate =
    requestedDate && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate)
      ? requestedDate
      : doc.purchaseDate ?? now.toISOString().slice(0, 10);

  const adminSupabase = deps.adminSupabase ?? getSupabaseAdminClient();

  // Sugerencia canónica en cascada: L1 EAN -> L2 clave blanca -> L3 pg_trgm
  const eanList = Array.from(
    new Set(doc.items.map((item) => item.ean).filter((e): e is string => Boolean(e))),
  );
  const whiteLabelKeyByIndex = new Map<number, string>();
  for (let i = 0; i < doc.items.length; i += 1) {
    const item = doc.items[i]!;
    const key = buildReceiptWhiteLabelKey(item.expandedName, item.unitType);
    if (key) {
      whiteLabelKeyByIndex.set(i, key);
    }
  }
  const uniqueWhiteLabelKeys = Array.from(new Set(whiteLabelKeyByIndex.values()));

  const canonicalByEan = new Map<string, CanonicalRow>();
  const canonicalByKey = new Map<string, CanonicalRow>();
  const canonicalById = new Map<string, CanonicalRow>();

  const [eanCanonRes, wlCanonRes] = await Promise.all([
    eanList.length > 0
      ? adminSupabase
          .from('canonical_products')
          .select('id, canonical_key, canonical_name, normalized_name, base_unit, ean')
          .in('ean', eanList)
      : Promise.resolve({ data: [], error: null }),
    uniqueWhiteLabelKeys.length > 0
      ? adminSupabase
          .from('canonical_products')
          .select('id, canonical_key, canonical_name, normalized_name, base_unit, ean')
          .in('canonical_key', uniqueWhiteLabelKeys)
      : Promise.resolve({ data: [], error: null }),
  ]);

  for (const row of (eanCanonRes.data ?? []) as CanonicalRow[]) {
    if (row.ean) {
      canonicalByEan.set(row.ean, row);
    }
    canonicalById.set(row.id, row);
  }
  for (const row of (wlCanonRes.data ?? []) as CanonicalRow[]) {
    canonicalByKey.set(row.canonical_key, row);
    canonicalById.set(row.id, row);
  }

  // Nivel 3: pg_trgm para líneas aún sin match que tengan unitType
  const lineMatches = new Map<
    number,
    {
      canonical: CanonicalRow;
      method: ReceiptCanonicalMatchMethod;
      confidence: number;
    }
  >();

  const trgmCandidates: Array<{
    product_id: string;
    normalized_name: string;
    base_unit: UnitType;
    lineIndex: number;
  }> = [];

  for (let i = 0; i < doc.items.length; i += 1) {
    const item = doc.items[i]!;
    if (item.ean && canonicalByEan.has(item.ean)) {
      lineMatches.set(i, {
        canonical: canonicalByEan.get(item.ean)!,
        method: 'ean',
        confidence: 1,
      });
      continue;
    }
    const wlKey = whiteLabelKeyByIndex.get(i);
    if (wlKey && canonicalByKey.has(wlKey)) {
      lineMatches.set(i, {
        canonical: canonicalByKey.get(wlKey)!,
        method: 'white_label_key',
        confidence: 0.92,
      });
      continue;
    }
    if (item.unitType) {
      const coreText = extractReceiptCoreTokens(item.expandedName).join(' ');
      if (coreText.length >= 3) {
        // UUID sintético estable para el RPC find_canonical_trgm_matches
        const syntheticUuid = `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`;
        trgmCandidates.push({
          product_id: syntheticUuid,
          normalized_name: coreText,
          base_unit: item.unitType,
          lineIndex: i,
        });
      }
    }
  }

  if (trgmCandidates.length > 0) {
    const { data: trgmRows, error: trgmError } = await adminSupabase.rpc(
      'find_canonical_trgm_matches',
      {
        candidates: trgmCandidates.map(({ product_id, normalized_name, base_unit }) => ({
          product_id,
          normalized_name,
          base_unit,
        })),
        min_similarity: 0.55,
      },
    );

    if (!trgmError && Array.isArray(trgmRows) && trgmRows.length > 0) {
      const missingIds = Array.from(
        new Set(
          trgmRows
            .map((r) => r.canonical_product_id)
            .filter((id) => id && !canonicalById.has(id)),
        ),
      );
      if (missingIds.length > 0) {
        const { data: extraCanonicals } = await adminSupabase
          .from('canonical_products')
          .select('id, canonical_key, canonical_name, normalized_name, base_unit, ean')
          .in('id', missingIds);
        for (const row of (extraCanonicals ?? []) as CanonicalRow[]) {
          canonicalById.set(row.id, row);
        }
      }

      const lineIndexByUuid = new Map(
        trgmCandidates.map((c) => [c.product_id, c.lineIndex]),
      );
      for (const hit of trgmRows) {
        const lineIdx = lineIndexByUuid.get(hit.product_id);
        const canon = canonicalById.get(hit.canonical_product_id);
        if (lineIdx !== undefined && canon) {
          lineMatches.set(lineIdx, {
            canonical: canon,
            method: 'trigram',
            confidence: round2(Number(hit.similarity_score)),
          });
        }
      }
    }
  }

  const matchedCanonicalIds = Array.from(
    new Set(Array.from(lineMatches.values()).map((m) => m.canonical.id)),
  );
  const benchmarksByCanonicalId = await loadCanonicalBenchmarks(
    adminSupabase,
    matchedCanonicalIds,
    postalCode,
    now,
  );

  const lines: ParsedReceiptCandidateLine[] = doc.items.map((item, idx) => {
    const match = lineMatches.get(idx);
    const benchmark = match
      ? benchmarksByCanonicalId.get(match.canonical.id)
      : undefined;

    const outlierEval = evaluatePriceOutlier({
      price: item.unitPrice,
      loyaltyPrice: item.loyaltyPrice,
      netQuantity: item.netQuantity,
      unitType: item.unitType,
      benchmarkPrices: benchmark?.prices,
      benchmarkUnitPrices: benchmark?.unitPrices,
      benchmarkUnitType: match?.canonical.base_unit ?? benchmark?.unitType ?? null,
    });

    return {
      lineId: `line-${idx + 1}`,
      lineNumber: item.lineNumber,
      rawLine: item.rawLine,
      rawDescription: item.rawDescription,
      expandedName: item.expandedName,
      detectedBrand: item.detectedBrand,
      ean: item.ean,
      packSizeText: item.packSizeText,
      netQuantity: item.netQuantity,
      unitType: item.unitType,
      quantity: item.quantity,
      price: item.unitPrice,
      lineTotal: item.lineTotal,
      loyaltyPrice: item.loyaltyPrice,
      isWeighted: item.isWeighted,
      canonicalProductId: match?.canonical.id ?? null,
      canonicalName: match?.canonical.canonical_name ?? null,
      canonicalBaseUnit: match?.canonical.base_unit ?? null,
      matchMethod: match?.method ?? 'unmatched',
      matchConfidence: match?.confidence ?? 0,
      benchmarkMedian: outlierEval.benchmarkMedian,
      benchmarkComparedUnit: outlierEval.comparedUnitType,
      isOutlier: outlierEval.isOutlier || !outlierEval.valid,
      outlierReason: outlierEval.hardError ?? outlierEval.reason,
      selectedByDefault: outlierEval.valid && !outlierEval.isOutlier,
    };
  });

  return {
    supermarketSlug: effectiveSlug,
    supermarketDetected: Boolean(doc.supermarketSlug),
    postalCode,
    purchaseDate,
    sourceType,
    extractionEngine,
    geminiAvailable,
    itemsDetected: lines.length,
    outlierCount: lines.filter((l) => l.isOutlier).length,
    lines,
  };
}

function buildDeterministicReceiptSku(params: {
  ean: string | null;
  canonicalProductId: string | null;
  expandedName: string;
  packSizeText: string | null;
}): string {
  if (params.ean) {
    return `receipt:ean:${params.ean}`;
  }
  const formatSlug = stripAccents(params.packSizeText ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 16);
  if (params.canonicalProductId) {
    return formatSlug
      ? `receipt:canon:${params.canonicalProductId}:${formatSlug}`
      : `receipt:canon:${params.canonicalProductId}`;
  }
  const textSlug = stripAccents(normalizeSearchText(params.expandedName))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `receipt:item:${textSlug || 'producto'}`;
}

/**
 * Confirma un ticket revisado por el usuario:
 * 1. Valida anti-outliers y reutiliza `external_sku` existente en la cadena cuando aplica.
 * 2. Persiste precios exclusivamente vía `ingestProducts()` (`data_origin = 'receipt_ocr'`).
 * 3. Vincula `canonical_product_id` con `bulk_assign_canonical_products`.
 * 4. Guarda auditoría privada en `public.receipt_uploads` con el cliente SSR autenticado (RLS).
 */
export async function confirmReceiptUpload(
  params: {
    userId: string;
    supermarketSlug: string;
    postalCode?: string;
    purchaseDate?: string;
    sourceType?: ReceiptSourceType | string;
    itemsDetected?: number;
    lines: ConfirmedReceiptLineInput[];
  },
  deps: {
    userSupabase: TypedSupabaseClient;
    adminSupabase?: TypedSupabaseClient;
    now?: Date;
  },
): Promise<ConfirmReceiptResult> {
  const now = deps.now ?? new Date();
  const normalizedSlug = normalizeSupermarketSlugInput(params.supermarketSlug);
  if (!normalizedSlug || !isValidSupermarketSlug(normalizedSlug)) {
    throw new ReceiptServiceError(
      'Selecciona un supermercado válido antes de confirmar el ticket.',
      400,
      'SUPERMARKET_REQUIRED',
    );
  }

  const postalCode = (params.postalCode ?? DEFAULT_POSTAL_CODE).trim();
  if (!isValidPostalCode(postalCode)) {
    throw new ReceiptServiceError(
      'Código postal inválido. Introduce exactamente 5 dígitos (ej. 28010).',
      400,
      'INVALID_INPUT',
    );
  }

  const purchaseDate =
    params.purchaseDate && /^\d{4}-\d{2}-\d{2}$/.test(params.purchaseDate.trim())
      ? params.purchaseDate.trim()
      : now.toISOString().slice(0, 10);

  const sourceType: ReceiptSourceType =
    params.sourceType === 'digital_pdf' ||
    params.sourceType === 'photo_ocr' ||
    params.sourceType === 'manual_text'
      ? params.sourceType
      : 'manual_text';

  if (!Array.isArray(params.lines) || params.lines.length === 0) {
    throw new ReceiptServiceError(
      'Selecciona al menos una línea de producto para guardar los precios.',
      400,
      'INVALID_INPUT',
    );
  }

  const adminSupabase = deps.adminSupabase ?? getSupabaseAdminClient();

  const { data: supermarket, error: marketError } = await adminSupabase
    .from('supermarkets')
    .select('id, slug, name')
    .eq('slug', normalizedSlug)
    .single();

  if (marketError || !supermarket) {
    throw new ReceiptServiceError(
      `Supermercado "${normalizedSlug}" no encontrado en la base de datos.`,
      400,
      'SUPERMARKET_REQUIRED',
    );
  }

  // Cargar benchmarks canónicos para validación anti-outliers en servidor
  const canonicalIds = Array.from(
    new Set(
      params.lines
        .map((line) => line.canonicalProductId?.trim())
        .filter((id): id is string => Boolean(id)),
    ),
  );
  const eanList = Array.from(
    new Set(
      params.lines
        .map((line) => line.ean?.trim())
        .filter((e): e is string => Boolean(e && /^\d{8,14}$/.test(e))),
    ),
  );

  const [benchmarksByCanonicalId, existingByEanRes, existingByCanonRes] =
    await Promise.all([
      loadCanonicalBenchmarks(adminSupabase, canonicalIds, postalCode, now),
      eanList.length > 0
        ? adminSupabase
            .from('supermarket_products')
            .select(
              'id, external_sku, ean_barcode, brand, raw_name, category_name, image_url, product_url, net_quantity, unit_type, canonical_product_id',
            )
            .eq('supermarket_id', supermarket.id)
            .in('ean_barcode', eanList)
        : Promise.resolve({ data: [], error: null }),
      canonicalIds.length > 0
        ? adminSupabase
            .from('supermarket_products')
            .select(
              'id, external_sku, ean_barcode, brand, raw_name, category_name, image_url, product_url, net_quantity, unit_type, canonical_product_id',
            )
            .eq('supermarket_id', supermarket.id)
            .in('canonical_product_id', canonicalIds)
        : Promise.resolve({ data: [], error: null }),
    ]);

  type ExistingProductRow = {
    id: string;
    external_sku: string;
    ean_barcode: string | null;
    brand: string | null;
    raw_name: string;
    category_name: string | null;
    image_url: string | null;
    product_url: string | null;
    net_quantity: number | null;
    unit_type: UnitType | null;
    canonical_product_id: string | null;
  };

  const existingByEan = new Map<string, ExistingProductRow>();
  for (const row of (existingByEanRes.data ?? []) as ExistingProductRow[]) {
    if (row.ean_barcode) {
      existingByEan.set(row.ean_barcode, row);
    }
  }
  const existingByCanon = new Map<string, ExistingProductRow[]>();
  for (const row of (existingByCanonRes.data ?? []) as ExistingProductRow[]) {
    if (row.canonical_product_id) {
      const list = existingByCanon.get(row.canonical_product_id) ?? [];
      list.push(row);
      existingByCanon.set(row.canonical_product_id, list);
    }
  }

  const rawProducts: RawSupermarketProduct[] = [];
  const canonicalTargetBySku = new Map<string, string>();
  const auditPayload: Array<Record<string, unknown>> = [];
  const purchaseTimestampIso = `${purchaseDate}T12:00:00.000Z`;

  for (let i = 0; i < params.lines.length; i += 1) {
    const line = params.lines[i]!;
    const name = line.expandedName?.trim() ?? '';
    if (name.length < 2) {
      throw new ReceiptServiceError(
        `La línea ${i + 1} debe tener un nombre de producto válido.`,
        400,
        'INVALID_INPUT',
      );
    }

    const price = parseNumericPrice(line.price);
    const loyaltyPrice = parseNumericPrice(line.loyaltyPrice);
    if (price === null) {
      throw new ReceiptServiceError(
        `Precio inválido en "${name}".`,
        400,
        'INVALID_INPUT',
      );
    }

    const cleanEan =
      line.ean && /^\d{8,14}$/.test(line.ean.trim()) ? line.ean.trim() : null;
    const canonicalId = line.canonicalProductId?.trim() || null;

    const extractedQty =
      extractQuantityAndUnit(name) ??
      (line.packSizeText ? extractQuantityAndUnit(line.packSizeText) : null);
    const benchmark = canonicalId
      ? benchmarksByCanonicalId.get(canonicalId)
      : undefined;

    const outlierEval = evaluatePriceOutlier({
      price,
      loyaltyPrice,
      netQuantity: extractedQty?.quantity ?? null,
      unitType: extractedQty?.unit ?? null,
      benchmarkPrices: benchmark?.prices,
      benchmarkUnitPrices: benchmark?.unitPrices,
      benchmarkUnitType: benchmark?.unitType ?? null,
    });

    if (!outlierEval.valid || outlierEval.hardError) {
      throw new ReceiptServiceError(
        `Error en "${name}": ${outlierEval.hardError ?? 'Precio inválido.'}`,
        400,
        'INVALID_INPUT',
      );
    }

    if (outlierEval.isOutlier && !line.confirmOutlier) {
      throw new ReceiptServiceError(
        `Precio atípico detectado en "${name}": ${outlierEval.reason}`,
        422,
        'PRICE_OUTLIER',
        {
          lineName: name,
          benchmarkMedian: outlierEval.benchmarkMedian,
          minAllowed: outlierEval.minAllowed,
          maxAllowed: outlierEval.maxAllowed,
        },
      );
    }

    // Reutilizar SKU existente de la cadena si ya existe ficha por EAN o canónico
    let existing = cleanEan ? existingByEan.get(cleanEan) : undefined;
    if (!existing && canonicalId) {
      const candidates = existingByCanon.get(canonicalId) ?? [];
      if (candidates.length === 1) {
        existing = candidates[0];
      } else if (candidates.length > 1 && extractedQty) {
        existing = candidates.find(
          (c) =>
            c.unit_type === extractedQty.unit &&
            c.net_quantity !== null &&
            Math.abs(Number(c.net_quantity) - extractedQty.quantity) <= 0.02,
        );
      }
    }

    const externalId =
      existing?.external_sku ??
      buildDeterministicReceiptSku({
        ean: cleanEan,
        canonicalProductId: canonicalId,
        expandedName: name,
        packSizeText: line.packSizeText ?? null,
      });

    const packSizeText =
      line.packSizeText?.trim() ||
      (existing?.net_quantity && existing.unit_type
        ? `${existing.net_quantity} ${existing.unit_type}`
        : null);

    rawProducts.push({
      supermarketSlug: normalizedSlug,
      externalId,
      ean: cleanEan ?? existing?.ean_barcode ?? null,
      name: existing?.raw_name ?? name,
      brand: line.brand?.trim() || existing?.brand || null,
      price: round2(price),
      referencePrice: null,
      referenceFormat: null,
      packSizeText,
      categoryPath: existing?.category_name ?? null,
      imageUrl: existing?.image_url ?? null,
      productUrl: existing?.product_url ?? null,
      postalCode,
      sourceUpdatedAt: purchaseTimestampIso,
      dataOrigin: 'receipt_ocr',
      ...(loyaltyPrice !== null ? { loyaltyPrice: round2(loyaltyPrice) } : {}),
    });

    if (canonicalId) {
      canonicalTargetBySku.set(externalId, canonicalId);
    }

    auditPayload.push({
      rawLine: line.rawLine ?? name,
      expandedName: name,
      price: round2(price),
      loyaltyPrice: loyaltyPrice !== null ? round2(loyaltyPrice) : null,
      ean: cleanEan,
      canonicalProductId: canonicalId,
      externalSku: externalId,
    });
  }

  // Persistencia EXCLUSIVA a través del pipeline único `workers/lib/ingest.ts`
  const ingest = await ingestProducts(adminSupabase, rawProducts, {
    supermarketSlug: normalizedSlug,
    postalCode,
    productsFetched: rawProducts.length,
    defaultDataOrigin: 'receipt_ocr',
    now,
  });

  // Vincular canonical_product_id inmediatamente en productos recién creados/actualizados
  let canonicalLinksApplied = 0;
  if (canonicalTargetBySku.size > 0) {
    const skus = Array.from(canonicalTargetBySku.keys());
    const { data: persistedProducts } = await adminSupabase
      .from('supermarket_products')
      .select('id, external_sku, canonical_product_id')
      .eq('supermarket_id', supermarket.id)
      .in('external_sku', skus);

    const assignments: Array<{
      product_id: string;
      canonical_product_id: string;
    }> = [];
    for (const prod of persistedProducts ?? []) {
      const targetCanonical = canonicalTargetBySku.get(prod.external_sku);
      if (targetCanonical && prod.canonical_product_id !== targetCanonical) {
        assignments.push({
          product_id: prod.id,
          canonical_product_id: targetCanonical,
        });
      }
    }

    if (assignments.length > 0) {
      const { data: linkedCount } = await adminSupabase.rpc(
        'bulk_assign_canonical_products',
        { assignments },
      );
      canonicalLinksApplied =
        typeof linkedCount === 'number' ? linkedCount : assignments.length;
    }
  }

  // Auditoría privada en `public.receipt_uploads` respetando estrictamente RLS del usuario autenticado
  const { data: uploadRow, error: uploadError } = await deps.userSupabase
    .from('receipt_uploads')
    .insert({
      user_id: params.userId,
      supermarket_id: supermarket.id,
      postal_code: postalCode,
      purchase_date: purchaseDate,
      source_type: sourceType,
      items_detected: params.itemsDetected ?? rawProducts.length,
      items_ingested: ingest.productsUpserted,
      parsed_payload: auditPayload,
    })
    .select('*')
    .single();

  if (uploadError || !uploadRow) {
    throw new ReceiptServiceError(
      `Los precios se actualizaron, pero no se pudo registrar el historial en receipt_uploads: ${uploadError?.message ?? 'error RLS'}`,
      500,
      'INVALID_INPUT',
    );
  }

  return {
    receiptUpload: uploadRow,
    ingest,
    canonicalLinksApplied,
    supermarketSlug: normalizedSlug,
    supermarketName: supermarket.name || getSupermarketNameBySlug(normalizedSlug),
    postalCode,
  };
}

/**
 * Lista el historial privado de tickets subidos por el usuario bajo RLS (`select_own_receipt_uploads`).
 */
export async function listUserReceiptUploads(
  deps: { supabase: TypedSupabaseClient; limit?: number },
): Promise<ReceiptUploadHistoryItem[]> {
  const [uploadsRes, marketsRes] = await Promise.all([
    deps.supabase
      .from('receipt_uploads')
      .select(
        'id, supermarket_id, postal_code, purchase_date, source_type, items_detected, items_ingested, created_at',
      )
      .order('created_at', { ascending: false })
      .limit(deps.limit ?? 20),
    deps.supabase.from('supermarkets').select('id, slug, name'),
  ]);

  if (uploadsRes.error) {
    throw new ReceiptServiceError(
      `Error cargando historial de tickets: ${uploadsRes.error.message}`,
      500,
    );
  }

  const marketsById = new Map(
    (marketsRes.data ?? []).map((m) => [m.id, m]),
  );

  return (uploadsRes.data ?? []).map((row) => {
    const market = marketsById.get(row.supermarket_id);
    return {
      id: row.id,
      supermarketId: row.supermarket_id,
      supermarketSlug: market?.slug ?? 'lidl',
      supermarketName: market?.name ?? 'Supermercado',
      postalCode: row.postal_code,
      purchaseDate: row.purchase_date,
      sourceType: row.source_type,
      itemsDetected: row.items_detected,
      itemsIngested: row.items_ingested,
      createdAt: row.created_at,
    };
  });
}

/**
 * Elimina un registro de auditoría propio en `public.receipt_uploads` bajo RLS (`delete_own_receipt_uploads`).
 */
export async function deleteUserReceiptUpload(
  receiptId: string,
  deps: { supabase: TypedSupabaseClient },
): Promise<void> {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      receiptId,
    )
  ) {
    throw new ReceiptServiceError('Identificador de ticket inválido.', 400);
  }

  const { error } = await deps.supabase
    .from('receipt_uploads')
    .delete()
    .eq('id', receiptId);

  if (error) {
    throw new ReceiptServiceError(
      `No se pudo eliminar el ticket: ${error.message}`,
      500,
    );
  }
}
