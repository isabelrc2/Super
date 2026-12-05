import { pathToFileURL } from 'node:url';
import {
  buildNutritionEanCandidates,
  isValidNutritionEan,
  normalizeNovaGroup,
  normalizeNutriscoreGrade,
  normalizeNutritionEan,
} from '../src/lib/nutrition-service';
import {
  getSupabaseAdminClient,
  type ProductNutritionInsert,
  type TypedSupabaseClient,
} from '../src/lib/supabase';
import {
  fetchWithRetry,
  type FetchLike,
  type SleepLike,
} from './lib/http';

export const OPEN_FOOD_FACTS_SEARCH_URL =
  'https://world.openfoodfacts.org/api/v2/search';

export const OPEN_FOOD_FACTS_USER_AGENT =
  'SuperComparadorES/0.1 (https://github.com/isabelrc2/Super)';

export const OPEN_FOOD_FACTS_FIELDS = [
  'code',
  'nutriscore_grade',
  'nova_group',
  'allergens_tags',
  'labels_tags',
  'ingredients_analysis_tags',
  'nutriments',
  'ingredients_text_es',
  'ingredients_text',
].join(',');

export const DEFAULT_MAX_EANS_PER_RUN = 1500;
export const DEFAULT_BATCH_SIZE = 50;
export const MAX_BATCH_SIZE = 100;
export const DEFAULT_JITTER_MIN_MS = 6200;
export const DEFAULT_JITTER_MAX_MS = 7200;

const DB_PAGE_SIZE = 1000;
const DB_UPSERT_BATCH = 200;
const MAX_INGREDIENTS_LENGTH = 2000;

export type OpenFoodFactsRawNutriments = {
  'energy-kcal_100g'?: number | string | null;
  'energy-kcal'?: number | string | null;
  energy_100g?: number | string | null;
  energy_unit?: string | null;
  proteins_100g?: number | string | null;
  sugars_100g?: number | string | null;
  salt_100g?: number | string | null;
  'nova-group'?: number | string | null;
};

export type OpenFoodFactsRawProduct = {
  code?: string | null;
  nutriscore_grade?: string | null;
  nova_group?: number | string | null;
  allergens_tags?: string[] | null;
  labels_tags?: string[] | null;
  ingredients_analysis_tags?: string[] | null;
  ingredients_text_es?: string | null;
  ingredients_text?: string | null;
  nutriments?: OpenFoodFactsRawNutriments | null;
};

export type OpenFoodFactsSearchResponse = {
  count?: number;
  page?: number;
  page_count?: number;
  page_size?: number;
  products?: OpenFoodFactsRawProduct[];
};

const ALLERGEN_ES_TO_EN: Record<string, string> = {
  'es:gluten': 'en:gluten',
  'es:trigo': 'en:gluten',
  'es:leche': 'en:milk',
  'es:lactosa': 'en:milk',
  'es:huevos': 'en:eggs',
  'es:huevo': 'en:eggs',
  'es:frutos-de-cascara': 'en:nuts',
  'es:frutos-secos': 'en:nuts',
  'es:cacahuetes': 'en:peanuts',
  'es:cacahuete': 'en:peanuts',
  'es:soja': 'en:soybeans',
  'es:pescado': 'en:fish',
  'es:crustaceos': 'en:crustaceans',
  'es:moluscos': 'en:molluscs',
  'es:granos-de-sesamo': 'en:sesame-seeds',
  'es:sesamo': 'en:sesame-seeds',
  'es:mostaza': 'en:mustard',
  'es:apio': 'en:celery',
  'es:sulfitos': 'en:sulphur-dioxide-and-sulphites',
  'es:altramuces': 'en:lupin',
};

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function parseBoundedNumber(
  value: unknown,
  min: number,
  max: number,
): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const normalized =
    typeof value === 'string' ? value.trim().replace(',', '.') : value;
  const num = Number(normalized);
  if (!Number.isFinite(num) || num < min || num > max) {
    return null;
  }
  return round2(num);
}

function normalizeAllergenTags(rawTags: string[] | null | undefined): string[] {
  if (!Array.isArray(rawTags) || rawTags.length === 0) {
    return [];
  }
  const out = new Set<string>();
  for (const tag of rawTags) {
    if (typeof tag !== 'string') {
      continue;
    }
    const lower = tag.trim().toLowerCase();
    if (!lower) {
      continue;
    }
    const mapped = ALLERGEN_ES_TO_EN[lower];
    if (mapped) {
      out.add(mapped);
    } else if (lower.startsWith('en:')) {
      out.add(lower);
    }
  }
  return Array.from(out).sort();
}

function normalizeDietLabels(params: {
  labelsTags: string[] | null | undefined;
  analysisTags: string[] | null | undefined;
  allergens: string[];
}): string[] {
  const combined = new Set<string>();
  for (const tag of params.labelsTags ?? []) {
    if (typeof tag === 'string' && tag.trim()) {
      combined.add(tag.trim().toLowerCase());
    }
  }
  for (const tag of params.analysisTags ?? []) {
    if (typeof tag === 'string' && tag.trim()) {
      combined.add(tag.trim().toLowerCase());
    }
  }

  const allergenSet = new Set(params.allergens);
  const out = new Set<string>();

  const hasNonVegan = combined.has('en:non-vegan');
  const hasNonVegetarian = combined.has('en:non-vegetarian');
  const hasPalmOil = combined.has('en:palm-oil');

  const isVegan =
    !hasNonVegan && (combined.has('en:vegan') || combined.has('es:vegano'));
  if (isVegan) {
    out.add('en:vegan');
  }

  if (
    !hasNonVegetarian &&
    (isVegan ||
      combined.has('en:vegetarian') ||
      combined.has('es:vegetariano'))
  ) {
    out.add('en:vegetarian');
  }

  if (
    !allergenSet.has('en:gluten') &&
    (combined.has('en:gluten-free') ||
      combined.has('en:no-gluten') ||
      combined.has('es:sin-gluten'))
  ) {
    out.add('en:gluten-free');
  }

  if (
    combined.has('en:lactose-free') ||
    combined.has('en:no-lactose') ||
    combined.has('es:sin-lactosa')
  ) {
    out.add('en:lactose-free');
  }

  if (
    combined.has('en:no-added-sugar') ||
    combined.has('en:no-sugar') ||
    combined.has('es:sin-azucares-anadidos') ||
    combined.has('es:0-azucares-anadidos')
  ) {
    out.add('en:no-added-sugar');
  }

  if (
    !hasPalmOil &&
    (combined.has('en:palm-oil-free') ||
      combined.has('es:sin-aceite-de-palma'))
  ) {
    out.add('en:palm-oil-free');
  }

  if (
    combined.has('en:organic') ||
    combined.has('en:eu-organic') ||
    combined.has('es:ecologico') ||
    combined.has('es:agricultura-ecologica') ||
    combined.has('fr:ab-agriculture-biologique')
  ) {
    out.add('en:organic');
  }

  return Array.from(out).sort();
}

function cleanIngredientsText(
  rawEs: string | null | undefined,
  rawFallback: string | null | undefined,
): string | null {
  const chosen =
    (typeof rawEs === 'string' && rawEs.trim()) ||
    (typeof rawFallback === 'string' && rawFallback.trim()) ||
    '';
  if (!chosen) {
    return null;
  }
  const cleaned = chosen
    .replace(/_([^_]+)_/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) {
    return null;
  }
  return cleaned.slice(0, MAX_INGREDIENTS_LENGTH);
}

function parseEnergyKcal100g(
  nutriments: OpenFoodFactsRawNutriments | null | undefined,
): number | null {
  if (!nutriments) {
    return null;
  }
  const direct =
    parseBoundedNumber(nutriments['energy-kcal_100g'], 0, 2000) ??
    parseBoundedNumber(nutriments['energy-kcal'], 0, 2000);
  if (direct !== null) {
    return direct;
  }

  if (
    nutriments.energy_unit &&
    nutriments.energy_unit.trim().toLowerCase() === 'kj'
  ) {
    const kj = parseBoundedNumber(nutriments.energy_100g, 0, 8400);
    if (kj !== null) {
      return round2(kj / 4.184);
    }
  }

  return null;
}

/**
 * Normaliza un producto crudo de Open Food Facts al contrato estricto de `public.product_nutrition`.
 */
export function normalizeOpenFoodFactsProduct(
  raw: OpenFoodFactsRawProduct,
  targetEan: string,
  fetchedAtIso: string,
): ProductNutritionInsert {
  const ean = normalizeNutritionEan(targetEan);
  const allergens = normalizeAllergenTags(raw.allergens_tags);
  const dietLabels = normalizeDietLabels({
    labelsTags: raw.labels_tags,
    analysisTags: raw.ingredients_analysis_tags,
    allergens,
  });

  const nutriments = raw.nutriments ?? null;
  const nutriscoreGrade = normalizeNutriscoreGrade(raw.nutriscore_grade);
  const novaGroup =
    normalizeNovaGroup(raw.nova_group) ??
    normalizeNovaGroup(nutriments?.['nova-group']);

  return {
    ean,
    nutriscore_grade: nutriscoreGrade,
    nova_group: novaGroup,
    allergens,
    diet_labels: dietLabels,
    energy_kcal_100g: parseEnergyKcal100g(nutriments),
    proteins_100g: parseBoundedNumber(nutriments?.proteins_100g, 0, 100),
    sugars_100g: parseBoundedNumber(nutriments?.sugars_100g, 0, 100),
    salt_100g: parseBoundedNumber(nutriments?.salt_100g, 0, 100),
    ingredients_text: cleanIngredientsText(
      raw.ingredients_text_es,
      raw.ingredients_text,
    ),
    fetched_at: fetchedAtIso,
  };
}

/**
 * Construye una fila de caché negativa para un EAN ausente en Open Food Facts
 * de modo que las ejecuciones nocturnas no re-consulten el mismo EAN indefinidamente.
 */
export function buildEmptyNutritionRow(
  ean: string,
  fetchedAtIso: string,
): ProductNutritionInsert {
  return {
    ean: normalizeNutritionEan(ean),
    nutriscore_grade: null,
    nova_group: null,
    allergens: [],
    diet_labels: [],
    energy_kcal_100g: null,
    proteins_100g: null,
    sugars_100g: null,
    salt_100g: null,
    ingredients_text: null,
    fetched_at: fetchedAtIso,
  };
}

/**
 * Ordena EANs ausentes priorizando los vinculados a `canonical_products`
 * y filtrando todos los que ya existen en `product_nutrition`.
 */
export function selectMissingEans(params: {
  canonicalEans: string[];
  productEans: Array<{ ean: string; hasCanonical: boolean }>;
  existingNutritionEans: Set<string>;
  limit?: number;
}): string[] {
  const priority = new Set<string>();
  const secondary = new Set<string>();

  for (const raw of params.canonicalEans) {
    const ean = normalizeNutritionEan(raw);
    if (isValidNutritionEan(ean) && !params.existingNutritionEans.has(ean)) {
      priority.add(ean);
    }
  }

  for (const item of params.productEans) {
    const ean = normalizeNutritionEan(item.ean);
    if (!isValidNutritionEan(ean) || params.existingNutritionEans.has(ean)) {
      continue;
    }
    if (item.hasCanonical) {
      priority.add(ean);
    } else if (!priority.has(ean)) {
      secondary.add(ean);
    }
  }

  const ordered = [
    ...Array.from(priority).sort(),
    ...Array.from(secondary).sort(),
  ];

  if (typeof params.limit === 'number' && params.limit > 0) {
    return ordered.slice(0, params.limit);
  }
  return ordered;
}

/**
 * Recopila todos los EANs del catálogo ausentes en `product_nutrition` paginando
 * de 1.000 en 1.000 para evitar el límite por defecto de PostgREST.
 */
export async function collectMissingCatalogEans(params: {
  supabase: TypedSupabaseClient;
  limit?: number;
  explicitEans?: string[];
  retryEmpty?: boolean;
}): Promise<{
  missingEans: string[];
  totalCatalogEans: number;
  alreadyCachedCount: number;
}> {
  const { supabase, limit, explicitEans, retryEmpty = false } = params;

  // 1. Cargar EANs ya presentes en product_nutrition
  const existingNutritionEans = new Set<string>();
  let from = 0;
  while (true) {
    let query = supabase
      .from('product_nutrition')
      .select('ean')
      .range(from, from + DB_PAGE_SIZE - 1);

    if (retryEmpty) {
      // Con --retry-empty consideramos "ya existentes" solo las filas con algún dato real
      query = query.or(
        'nutriscore_grade.not.is.null,nova_group.not.is.null,proteins_100g.not.is.null,energy_kcal_100g.not.is.null,ingredients_text.not.is.null',
      );
    }

    const { data, error } = await query;
    if (error) {
      throw new Error(
        `Error leyendo product_nutrition existente: ${error.message}`,
      );
    }
    const rows = data ?? [];
    for (const row of rows) {
      if (row.ean) {
        existingNutritionEans.add(normalizeNutritionEan(row.ean));
      }
    }
    if (rows.length < DB_PAGE_SIZE) {
      break;
    }
    from += DB_PAGE_SIZE;
  }

  if (explicitEans && explicitEans.length > 0) {
    const cleaned = Array.from(
      new Set(
        explicitEans
          .map((e) => normalizeNutritionEan(e))
          .filter((e) => isValidNutritionEan(e)),
      ),
    );
    const missingEans = cleaned.filter((e) => !existingNutritionEans.has(e));
    return {
      missingEans:
        typeof limit === 'number' && limit > 0
          ? missingEans.slice(0, limit)
          : missingEans,
      totalCatalogEans: cleaned.length,
      alreadyCachedCount: cleaned.length - missingEans.length,
    };
  }

  // 2. Cargar EANs de canonical_products (prioridad máxima)
  const canonicalEans: string[] = [];
  from = 0;
  while (true) {
    const { data, error } = await supabase
      .from('canonical_products')
      .select('ean')
      .not('ean', 'is', null)
      .range(from, from + DB_PAGE_SIZE - 1);

    if (error) {
      throw new Error(`Error leyendo canonical_products.ean: ${error.message}`);
    }
    const rows = data ?? [];
    for (const row of rows) {
      if (row.ean) {
        canonicalEans.push(row.ean);
      }
    }
    if (rows.length < DB_PAGE_SIZE) {
      break;
    }
    from += DB_PAGE_SIZE;
  }

  // 3. Cargar EANs de supermarket_products
  const productEans: Array<{ ean: string; hasCanonical: boolean }> = [];
  from = 0;
  while (true) {
    const { data, error } = await supabase
      .from('supermarket_products')
      .select('ean_barcode, canonical_product_id')
      .not('ean_barcode', 'is', null)
      .range(from, from + DB_PAGE_SIZE - 1);

    if (error) {
      throw new Error(
        `Error leyendo supermarket_products.ean_barcode: ${error.message}`,
      );
    }
    const rows = data ?? [];
    for (const row of rows) {
      if (row.ean_barcode) {
        productEans.push({
          ean: row.ean_barcode,
          hasCanonical: Boolean(row.canonical_product_id),
        });
      }
    }
    if (rows.length < DB_PAGE_SIZE) {
      break;
    }
    from += DB_PAGE_SIZE;
  }

  const uniqueCatalog = new Set<string>();
  for (const e of canonicalEans) {
    const norm = normalizeNutritionEan(e);
    if (isValidNutritionEan(norm)) {
      uniqueCatalog.add(norm);
    }
  }
  for (const item of productEans) {
    const norm = normalizeNutritionEan(item.ean);
    if (isValidNutritionEan(norm)) {
      uniqueCatalog.add(norm);
    }
  }

  const missingEans = selectMissingEans({
    canonicalEans,
    productEans,
    existingNutritionEans,
    limit,
  });

  return {
    missingEans,
    totalCatalogEans: uniqueCatalog.size,
    alreadyCachedCount: existingNutritionEans.size,
  };
}

export type EnrichNutritionOptions = {
  supabase?: TypedSupabaseClient;
  fetchFn?: FetchLike;
  sleepFn?: SleepLike;
  randomFn?: () => number;
  now?: Date;
  logger?: Pick<Console, 'log' | 'warn' | 'error'>;
  limit?: number;
  batchSize?: number;
  jitterMinMs?: number;
  jitterMaxMs?: number;
  dryRun?: boolean;
  explicitEans?: string[];
  retryEmpty?: boolean;
};

export type EnrichNutritionResult = {
  totalCatalogEans: number;
  alreadyCachedCount: number;
  pendingAttempted: number;
  batchesAttempted: number;
  batchesFailed: number;
  enrichedFound: number;
  negativeCached: number;
  rowsUpserted: number;
  dryRun: boolean;
  durationMs: number;
};

function computeJitterMs(
  minMs: number,
  maxMs: number,
  randomFn: () => number,
): number {
  const safeMin = Math.max(0, minMs);
  const safeMax = Math.max(safeMin, maxMs);
  return Math.round(safeMin + randomFn() * (safeMax - safeMin));
}

/**
 * Consulta Open Food Facts API v2 por lotes únicamente para los EANs ausentes
 * en `public.product_nutrition`, respetando el rate limit (10 req/min en /api/v2/search)
 * con jitter y reintentos con backoff exponencial.
 */
export async function enrichMissingNutrition(
  options: EnrichNutritionOptions = {},
): Promise<EnrichNutritionResult> {
  const startedAt = Date.now();
  const supabase = options.supabase ?? getSupabaseAdminClient();
  const fetchFn = options.fetchFn ?? fetch;
  const sleepFn: SleepLike =
    options.sleepFn ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const randomFn = options.randomFn ?? Math.random;
  const logger = options.logger ?? console;
  const nowIso = (options.now ?? new Date()).toISOString();
  const dryRun = options.dryRun ?? false;
  const limit = options.limit ?? DEFAULT_MAX_EANS_PER_RUN;
  const batchSize = Math.max(
    1,
    Math.min(MAX_BATCH_SIZE, options.batchSize ?? DEFAULT_BATCH_SIZE),
  );
  const jitterMinMs = options.jitterMinMs ?? DEFAULT_JITTER_MIN_MS;
  const jitterMaxMs = options.jitterMaxMs ?? DEFAULT_JITTER_MAX_MS;

  const { missingEans, totalCatalogEans, alreadyCachedCount } =
    await collectMissingCatalogEans({
      supabase,
      limit,
      explicitEans: options.explicitEans,
      retryEmpty: options.retryEmpty,
    });

  if (missingEans.length === 0) {
    return {
      totalCatalogEans,
      alreadyCachedCount,
      pendingAttempted: 0,
      batchesAttempted: 0,
      batchesFailed: 0,
      enrichedFound: 0,
      negativeCached: 0,
      rowsUpserted: 0,
      dryRun,
      durationMs: Date.now() - startedAt,
    };
  }

  let batchesAttempted = 0;
  let batchesFailed = 0;
  let enrichedFound = 0;
  let negativeCached = 0;
  let rowsUpserted = 0;

  const totalBatches = Math.ceil(missingEans.length / batchSize);

  for (let batchIdx = 0; batchIdx < totalBatches; batchIdx += 1) {
    const batch = missingEans.slice(
      batchIdx * batchSize,
      (batchIdx + 1) * batchSize,
    );
    batchesAttempted += 1;

    const url = `${OPEN_FOOD_FACTS_SEARCH_URL}?code=${encodeURIComponent(batch.join(','))}&fields=${encodeURIComponent(OPEN_FOOD_FACTS_FIELDS)}&page_size=${Math.max(batch.length, 50)}`;

    let payload: OpenFoodFactsSearchResponse | null = null;
    try {
      const response = await fetchWithRetry(
        url,
        {
          headers: {
            'User-Agent': OPEN_FOOD_FACTS_USER_AGENT,
            Accept: 'application/json',
            'Accept-Language': 'es-ES,es;q=0.9',
          },
        },
        {
          fetchFn,
          sleepFn,
          randomFn,
          logger,
          maxAttempts: 3,
          baseDelayMs: 2000,
          label: `OFF batch ${batchIdx + 1}/${totalBatches}`,
        },
      );

      if (!response.ok) {
        batchesFailed += 1;
        logger.warn(
          `[sync:nutrition] Lote ${batchIdx + 1}/${totalBatches} devolvió HTTP ${response.status}; se omite caché negativa para reintentar más adelante.`,
        );
      } else {
        payload = (await response.json()) as OpenFoodFactsSearchResponse;
      }
    } catch (error: unknown) {
      batchesFailed += 1;
      const msg = error instanceof Error ? error.message : String(error);
      logger.warn(
        `[sync:nutrition] Error de red en lote ${batchIdx + 1}/${totalBatches}: ${msg}`,
      );
    }

    if (payload) {
      const rawProducts = Array.isArray(payload.products)
        ? payload.products
        : [];
      const byCandidateCode = new Map<string, OpenFoodFactsRawProduct>();
      for (const product of rawProducts) {
        const candidates = buildNutritionEanCandidates(product.code);
        for (const candidate of candidates) {
          if (!byCandidateCode.has(candidate)) {
            byCandidateCode.set(candidate, product);
          }
        }
      }

      const rowsToUpsert: ProductNutritionInsert[] = [];
      for (const ean of batch) {
        const candidates = buildNutritionEanCandidates(ean);
        let matched: OpenFoodFactsRawProduct | undefined;
        for (const candidate of candidates) {
          matched = byCandidateCode.get(candidate);
          if (matched) {
            break;
          }
        }

        if (matched) {
          rowsToUpsert.push(
            normalizeOpenFoodFactsProduct(matched, ean, nowIso),
          );
          enrichedFound += 1;
        } else {
          rowsToUpsert.push(buildEmptyNutritionRow(ean, nowIso));
          negativeCached += 1;
        }
      }

      if (!dryRun && rowsToUpsert.length > 0) {
        for (let i = 0; i < rowsToUpsert.length; i += DB_UPSERT_BATCH) {
          const chunk = rowsToUpsert.slice(i, i + DB_UPSERT_BATCH);
          const { error: upsertError } = await supabase
            .from('product_nutrition')
            .upsert(chunk, { onConflict: 'ean' });

          if (upsertError) {
            throw new Error(
              `Error haciendo upsert en product_nutrition: ${upsertError.message}`,
            );
          }
          rowsUpserted += chunk.length;
        }
      }
    }

    // Jitter respetuoso entre lotes (sin espera innecesaria tras el último lote)
    if (batchIdx < totalBatches - 1) {
      const waitMs = computeJitterMs(jitterMinMs, jitterMaxMs, randomFn);
      if (waitMs > 0) {
        await sleepFn(waitMs);
      }
    }
  }

  return {
    totalCatalogEans,
    alreadyCachedCount,
    pendingAttempted: missingEans.length,
    batchesAttempted,
    batchesFailed,
    enrichedFound,
    negativeCached,
    rowsUpserted,
    dryRun,
    durationMs: Date.now() - startedAt,
  };
}

export function parseCliArgs(argv: string[]): {
  limit: number;
  batchSize: number;
  dryRun: boolean;
  retryEmpty: boolean;
  explicitEans?: string[];
} {
  let limit = DEFAULT_MAX_EANS_PER_RUN;
  let batchSize = DEFAULT_BATCH_SIZE;
  let dryRun = false;
  let retryEmpty = false;
  let explicitEans: string[] | undefined;

  for (const arg of argv) {
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--retry-empty') {
      retryEmpty = true;
    } else if (arg.startsWith('--limit=') || arg.startsWith('--max-eans=')) {
      const raw = Number(arg.split('=')[1]);
      if (Number.isFinite(raw) && raw >= 0) {
        limit = Math.floor(raw);
      }
    } else if (arg.startsWith('--batch-size=')) {
      const raw = Number(arg.split('=')[1]);
      if (Number.isFinite(raw) && raw >= 1) {
        batchSize = Math.min(MAX_BATCH_SIZE, Math.floor(raw));
      }
    } else if (arg.startsWith('--ean=')) {
      const rawList = arg
        .slice('--ean='.length)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (rawList.length > 0) {
        explicitEans = rawList;
      }
    }
  }

  return { limit, batchSize, dryRun, retryEmpty, explicitEans };
}

async function main() {
  const cli = parseCliArgs(process.argv.slice(2));
  const result = await enrichMissingNutrition({
    limit: cli.limit,
    batchSize: cli.batchSize,
    dryRun: cli.dryRun,
    retryEmpty: cli.retryEmpty,
    explicitEans: cli.explicitEans,
  });

  if (result.pendingAttempted === 0) {
    console.log(
      `[sync:nutrition] 0 EANs nuevos pendientes (catálogo=${result.totalCatalogEans}, en caché=${result.alreadyCachedCount}). Catálogo nutricional al día en ${result.durationMs} ms.`,
    );
    return;
  }

  console.log(
    `[sync:nutrition] Completado en ${result.durationMs} ms: pendientes=${result.pendingAttempted}, lotes=${result.batchesAttempted} (fallidos=${result.batchesFailed}), encontrados_off=${result.enrichedFound}, cache_negativa=${result.negativeCached}, upserts=${result.rowsUpserted}${result.dryRun ? ' [DRY-RUN]' : ''}.`,
  );

  if (
    result.batchesAttempted > 0 &&
    result.batchesFailed === result.batchesAttempted
  ) {
    throw new Error(
      `Todos los lotes (${result.batchesFailed}) fallaron al consultar Open Food Facts.`,
    );
  }
}

const isMainModule =
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainModule) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[sync:nutrition] Error fatal: ${message}`);
    process.exit(1);
  });
}
