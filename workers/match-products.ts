import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { stripAccents } from '../src/lib/normalizer';
import {
  getSupabaseAdminClient,
  type CanonicalProductInsert,
  type TypedSupabaseClient,
  type UnitType,
} from '../src/lib/supabase';

export const TRGM_SIMILARITY_THRESHOLD = 0.85;
const PRODUCT_PAGE_SIZE = 1000;
const CANONICAL_UPSERT_BATCH = 200;
const TRGM_RPC_BATCH = 200;
const ASSIGN_RPC_BATCH = 400;

const VALID_BASE_UNITS = new Set<UnitType>(['kg', 'l', 'ud']);

/**
 * Marcas blancas conocidas de las cadenas activas (en minúsculas y sin tildes),
 * ordenadas de más larga a más corta para eliminar sub-marcas compuestas antes de tokens sueltos.
 */
export const PRIVATE_LABEL_PHRASES = [
  'alcampo produccion controlada',
  'dia la almazara del olivar',
  'el corte ingles selection',
  'dia seleccion mundial',
  'dia nuestra alacena',
  'dia mari marinera',
  'carrefour sensation',
  'carrefour classic',
  'asia green garden',
  'trattoria alfredo',
  'la cocina de aldi',
  'el molino de dia',
  'el corte ingles',
  'dia super paco',
  'carrefour bio',
  'dia al diante',
  'el cultivador',
  'finest bakery',
  'golden bridge',
  'dia al punto',
  'dia caprichoso',
  'dia tentaciones',
  'dia botikit',
  'bosque verde',
  'sal de plata',
  'dia lactea',
  'dia fidela',
  'dia vital',
  'chef select',
  'pleno sabor',
  'trader joes',
  'el mercado',
  'consum kids',
  'consum eco',
  'bm selecta',
  'crownfield',
  'moser roth',
  'sun snacks',
  'baby smile',
  'babysmile',
  'barissimo',
  'fin carre',
  'gelatelli',
  'grandessa',
  'hacendado',
  'ocean sea',
  'carrefour',
  'ahorramas',
  'realvalle',
  'la cocina',
  'solevita',
  'alipende',
  'lasencia',
  'deliplus',
  'hipercor',
  'el horno',
  'freshona',
  'bellarom',
  'floralys',
  'dentalux',
  'la tabla',
  'biscotto',
  'choceur',
  'alcampo',
  'milbona',
  'combino',
  'milsani',
  'gut bio',
  'vemondo',
  'maribel',
  'diasol',
  'consum',
  'aliada',
  'auchan',
  'baresa',
  'alesto',
  'formil',
  'gutbio',
  'esselt',
  'tandil',
  'lacura',
  'sondey',
  'dulano',
  'doussy',
  'lupilu',
  'cachet',
  'kyrey',
  'compy',
  'bonte',
  'imaqe',
  'lanta',
  'meque',
  'kania',
  'pikok',
  'pilos',
  'argus',
  'myvay',
  'romeo',
  'cien',
  'nixe',
  'lidl',
  'aldi',
  'bm',
  'w5',
] as const;

const PRIVATE_LABEL_SET = new Set<string>([...PRIVATE_LABEL_PHRASES, 'dia']);

const PRIVATE_LABEL_STRIP_REGEX = new RegExp(
  `\\b(?:${PRIVATE_LABEL_PHRASES.map((p) =>
    p.replace(/\s+/g, '\\s+'),
  ).join('|')})\\b`,
  'g',
);

const STANDALONE_DIA_BRAND_REGEX = /\b(del|de|al|cada)\s+dia\b|\bdia\b/g;

const QUANTITY_STRIP_REGEX =
  /\b(?:pack\s*)?\d+\s*(?:(?:uds?|unid|unidades|u)\.?\s*)?x\s*\d+(?:[.,]\d+)?\s*(?:kilos?|kg|gramos|grs?|mg|g|litros?|lts?|ml|cl|dl|cc|l|unidades?|unid|uds?|u|rollos?|capsulas?|pastillas?|sobres?|bolsas?|toallitas?|panales?|compresas?|tabletas?|dosis|monodosis|ampollas?|piezas?|huevos|lonchas?|filetes?|rodajas?|lv|lavados?|m|mt|metros?)\b|\b\d+(?:\.\d{3})*(?:[.,]\d+)?\s*(?:kilos?|kg|gramos|grs?|mg|g|litros?|lts?|ml|cl|dl|cc|l|unidades?|unid|uds?|u|rollos?|capsulas?|pastillas?|sobres?|bolsas?|toallitas?|panales?|compresas?|tabletas?|dosis|monodosis|ampollas?|piezas?|huevos|lonchas?|filetes?|rodajas?|lv|lavados?|m|mt|metros?)\b|\bp(?:ack)?\s*\d+\b/g;

const PACKAGING_NOISE_WORDS = new Set<string>([
  'pack',
  'ahorro',
  'formato',
  'familiar',
  'brik',
  'brick',
  'minibrik',
  'botella',
  'botellin',
  'garrafa',
  'lata',
  'latas',
  'envase',
  'bolsa',
  'bolsas',
  'paquete',
  'caja',
  'tarro',
  'bote',
  'bandeja',
  'malla',
  'granel',
  'aprox',
  'cristal',
  'pet',
  'tetrapak',
  'tetra',
  'duplo',
  'triplo',
]);

/** Stopwords gramaticales que se omiten en la clave canónica (NUNCA se elimina "sin" ni "zero"). */
const GRAMMATICAL_STOPWORDS = new Set<string>([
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

const TOKEN_SYNONYMS: Record<string, string> = {
  ecologico: 'eco',
  ecologica: 'eco',
  ecologicos: 'eco',
  ecologicas: 'eco',
  biologico: 'eco',
  biologica: 'eco',
  bio: 'eco',
};

const SUPERMARKET_MATCH_ORDER: Record<string, number> = {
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

export type MatchProductInput = {
  id: string;
  supermarket_id: string;
  supermarket_slug: string;
  external_sku: string;
  ean_barcode: string | null;
  brand: string | null;
  raw_name: string;
  category_name: string | null;
  unit_type: UnitType | string | null;
  canonical_product_id?: string | null;
};

export type CanonicalCandidate = {
  canonical_key: string;
  canonical_name: string;
  normalized_name: string;
  brand: string | null;
  category: string | null;
  base_unit: UnitType;
  ean: string | null;
};

export type InMemoryMatchResult = {
  canonicals: Array<CanonicalCandidate & { id: string }>;
  assignments: Map<string, { canonicalId: string; level: 1 | 2 | 3 | 'independent' }>;
  stats: {
    totalProducts: number;
    matchedLevel1Ean: number;
    matchedLevel2WhiteLabel: number;
    matchedLevel3Trgm: number;
    independentProducts: number;
    skippedNoUnit: number;
    multiSupermarketGroups: number;
    threePlusSupermarketGroups: number;
  };
};

export type MatchCliOptions = {
  dryRun: boolean;
  reset: boolean;
};

export function parseMatchCliArgs(argv: string[]): MatchCliOptions {
  let dryRun = false;
  let reset = false;

  for (const arg of argv) {
    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }
    if (arg === '--reset') {
      reset = true;
      continue;
    }
    if (arg.startsWith('--')) {
      throw new Error(`Flag no reconocido: ${arg}`);
    }
  }

  return { dryRun, reset };
}

/** Devuelve el EAN limpio si tiene entre 8 y 14 dígitos numéricos; en caso contrario `null`. */
export function cleanValidEan(ean: string | null | undefined): string | null {
  if (!ean) {
    return null;
  }
  const trimmed = ean.trim();
  return /^\d{8,14}$/.test(trimmed) ? trimmed : null;
}

function normalizePlainText(value: string): string {
  return stripAccents(value.toLowerCase())
    .replace(/[^a-z0-9.,\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Determina si un producto pertenece a una marca blanca de supermercado. */
export function isWhiteLabelProduct(product: {
  raw_name: string;
  brand: string | null;
  supermarket_slug?: string;
}): boolean {
  if (product.brand && product.brand.trim()) {
    const cleanBrand = normalizePlainText(product.brand);
    if (PRIVATE_LABEL_SET.has(cleanBrand)) {
      return true;
    }
    if (
      product.supermarket_slug === 'aldi' &&
      (cleanBrand === 'special' ||
        cleanBrand === 'bio' ||
        cleanBrand === 'trader joe s')
    ) {
      return true;
    }
    if (
      cleanBrand.startsWith('dia ') ||
      cleanBrand.startsWith('consum ') ||
      cleanBrand.startsWith('carrefour ') ||
      cleanBrand.startsWith('bm ') ||
      cleanBrand.startsWith('ahorramas ') ||
      cleanBrand.startsWith('alipende ') ||
      cleanBrand.startsWith('alcampo ') ||
      cleanBrand.startsWith('auchan ') ||
      cleanBrand.startsWith('el corte ingles ') ||
      cleanBrand.startsWith('hipercor ') ||
      cleanBrand.startsWith('aliada ') ||
      cleanBrand.startsWith('lidl ') ||
      cleanBrand.startsWith('aldi ')
    ) {
      return true;
    }
  }

  const lower = product.raw_name.toLowerCase();
  const withoutTemporalDia = lower.replace(
    STANDALONE_DIA_BRAND_REGEX,
    (match, prep?: string) => (prep ? match : ' __DIA_BRAND__ '),
  );
  if (withoutTemporalDia.includes('__DIA_BRAND__')) {
    return true;
  }

  const cleanName = normalizePlainText(product.raw_name);
  PRIVATE_LABEL_STRIP_REGEX.lastIndex = 0;
  return PRIVATE_LABEL_STRIP_REGEX.test(cleanName);
}

/**
 * Extrae los tokens semánticos esenciales del nombre del producto eliminando
 * marcas blancas, cantidades/formatos, palabras de envase (salvo en posición 0)
 * y preposiciones/artículos, preservando atributos clave como `sin`, `zero`, `integral`, `eco`, `uht`.
 */
export function extractCoreProductTokens(rawName: string): string[] {
  const protectedDia = rawName.toLowerCase().replace(/\bdía\b/g, '__diatilde__');

  const cleaned = stripAccents(protectedDia)
    .replace(PRIVATE_LABEL_STRIP_REGEX, ' ')
    .replace(STANDALONE_DIA_BRAND_REGEX, (match, prep?: string) =>
      prep ? match : ' ',
    )
    .replace(/__diatilde__/g, 'dia')
    .replace(QUANTITY_STRIP_REGEX, ' ')
    .replace(/[^a-z0-9,\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) {
    return [];
  }

  const rawTokens = cleaned.split(' ');
  const tokens: string[] = [];

  for (let i = 0; i < rawTokens.length; i += 1) {
    let tok = rawTokens[i]!.replace(/^,+|,+$/g, '');
    if (!tok) {
      continue;
    }

    tok = TOKEN_SYNONYMS[tok] ?? tok;

    if (GRAMMATICAL_STOPWORDS.has(tok)) {
      continue;
    }

    // Solo eliminar palabras de envase si no son el núcleo del producto (ej. "bolsas basura")
    if (tokens.length > 0 && PACKAGING_NOISE_WORDS.has(tok)) {
      continue;
    }

    tokens.push(tok);
  }

  // Eliminar números sueltos residuales al final que no formen parte de un atributo (ej. "6" de "pack 6")
  while (tokens.length > 1 && /^\d+$/.test(tokens[tokens.length - 1]!)) {
    tokens.pop();
  }

  return tokens;
}

/**
 * Nivel 2: Genera la clave canónica determinista `<producto_base_atributos>_<unidad_base>`
 * para productos de marca blanca (ej. `leche_entera_l`, `leche_entera_uht_l`, `aceite_oliva_virgen_extra_l`).
 */
export function buildWhiteLabelCanonicalKey(product: {
  raw_name: string;
  unit_type: UnitType | string | null;
}): string | null {
  const unit = product.unit_type
    ? (String(product.unit_type).toLowerCase() as UnitType)
    : null;
  if (!unit || !VALID_BASE_UNITS.has(unit)) {
    return null;
  }

  const tokens = extractCoreProductTokens(product.raw_name);
  if (tokens.length === 0) {
    return null;
  }

  return `${tokens.join('_')}_${unit}`;
}

/**
 * Construye el texto normalizado comparable para productos de marca de fabricante
 * (y para el índice `pg_trgm`), añadiendo la marca al final si no está ya incluida
 * en el nombre (alineando el formato de Consum con Mercadona y Dia).
 */
export function buildManufacturerComparisonName(product: {
  raw_name: string;
  brand: string | null;
}): string {
  const coreTokens = extractCoreProductTokens(product.raw_name);
  const tokenSet = new Set(coreTokens);

  if (product.brand && product.brand.trim()) {
    const brandTokens = normalizePlainText(product.brand)
      .split(' ')
      .filter((t) => t && !GRAMMATICAL_STOPWORDS.has(t));
    for (const bt of brandTokens) {
      if (!tokenSet.has(bt)) {
        coreTokens.push(bt);
        tokenSet.add(bt);
      }
    }
  }

  return coreTokens.join(' ').trim();
}

function buildHumanCanonicalName(tokensOrRaw: string, brand: string | null): string {
  const trimmed = tokensOrRaw.trim();
  if (!trimmed) {
    return 'Producto';
  }
  const capitalized = trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
  if (brand && brand.trim() && !trimmed.toLowerCase().includes(brand.trim().toLowerCase())) {
    return `${capitalized} ${brand.trim()}`;
  }
  return capitalized;
}

/**
 * Calcula la similitud por trigramas equivalente a PostgreSQL `pg_trgm` `similarity(a, b)`
 * para pruebas unitarias deterministas sin base de datos.
 */
export function computeTrigramSimilarity(a: string, b: string): number {
  const toTrigrams = (input: string): Set<string> => {
    const clean = stripAccents(input.toLowerCase())
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const set = new Set<string>();
    if (!clean) {
      return set;
    }
    for (const word of clean.split(' ')) {
      const padded = `  ${word} `;
      for (let i = 0; i <= padded.length - 3; i += 1) {
        set.add(padded.slice(i, i + 3));
      }
    }
    return set;
  };

  const setA = toTrigrams(a);
  const setB = toTrigrams(b);
  if (setA.size === 0 && setB.size === 0) {
    return 1;
  }
  if (setA.size === 0 || setB.size === 0) {
    return 0;
  }

  let intersection = 0;
  for (const tg of setA) {
    if (setB.has(tg)) {
      intersection += 1;
    }
  }
  const union = setA.size + setB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

/**
 * Ejecuta el motor de emparejamiento en cascada de 3 niveles completamente en memoria
 * (usado por `workers/match-products.test.ts` para validar los 3 niveles sin red).
 */
export function matchCatalogInMemory(
  products: MatchProductInput[],
  similarityFn: (a: string, b: string) => number = computeTrigramSimilarity,
  minSimilarity = TRGM_SIMILARITY_THRESHOLD,
): InMemoryMatchResult {
  const canonicals: Array<CanonicalCandidate & { id: string }> = [];
  const canonicalByKey = new Map<string, CanonicalCandidate & { id: string }>();
  const canonicalByEan = new Map<string, CanonicalCandidate & { id: string }>();
  const assignments = new Map<
    string,
    { canonicalId: string; level: 1 | 2 | 3 | 'independent' }
  >();

  let nextId = 1;
  const ensureCanonical = (
    candidate: CanonicalCandidate,
  ): CanonicalCandidate & { id: string } => {
    const existing = canonicalByKey.get(candidate.canonical_key);
    if (existing) {
      return existing;
    }
    const created = { ...candidate, id: `canon-${nextId++}` };
    canonicals.push(created);
    canonicalByKey.set(created.canonical_key, created);
    if (created.ean && !canonicalByEan.has(created.ean)) {
      canonicalByEan.set(created.ean, created);
    }
    return created;
  };

  // Detectar EANs compartidos entre >= 2 supermercados distintos
  const supermarketsByEan = new Map<string, Set<string>>();
  for (const p of products) {
    const ean = cleanValidEan(p.ean_barcode);
    if (!ean) {
      continue;
    }
    const markets = supermarketsByEan.get(ean) ?? new Set<string>();
    markets.add(p.supermarket_slug);
    supermarketsByEan.set(ean, markets);
  }

  let matchedLevel1Ean = 0;
  let matchedLevel2WhiteLabel = 0;
  let matchedLevel3Trgm = 0;
  let independentProducts = 0;
  let skippedNoUnit = 0;

  const remainingAfterL1: MatchProductInput[] = [];

  // NIVEL 1: EAN exacto (marcas de fabricante o EAN compartido por >=2 supermercados)
  for (const p of products) {
    const unit =
      p.unit_type && VALID_BASE_UNITS.has(p.unit_type as UnitType)
        ? (p.unit_type as UnitType)
        : null;
    if (!unit) {
      skippedNoUnit += 1;
      continue;
    }

    const ean = cleanValidEan(p.ean_barcode);
    const sharedAcrossMarkets =
      ean !== null && (supermarketsByEan.get(ean)?.size ?? 0) >= 2;
    const whiteLabel = isWhiteLabelProduct(p);

    if (ean && (!whiteLabel || sharedAcrossMarkets)) {
      const existingByEan = canonicalByEan.get(ean);
      const canonical =
        existingByEan ??
        ensureCanonical({
          canonical_key: `ean:${ean}`,
          canonical_name: buildHumanCanonicalName(
            extractCoreProductTokens(p.raw_name).join(' ') || p.raw_name,
            whiteLabel ? null : p.brand,
          ),
          normalized_name: buildManufacturerComparisonName(p),
          brand: whiteLabel ? null : p.brand?.trim() || null,
          category: p.category_name,
          base_unit: unit,
          ean,
        });

      assignments.set(p.id, { canonicalId: canonical.id, level: 1 });
      matchedLevel1Ean += 1;
      continue;
    }

    remainingAfterL1.push(p);
  }

  const orphansForL3: MatchProductInput[] = [];

  // NIVEL 2: Clave canónica determinista para marcas blancas
  for (const p of remainingAfterL1) {
    const unit = p.unit_type as UnitType;
    if (isWhiteLabelProduct(p)) {
      const key = buildWhiteLabelCanonicalKey(p);
      if (key) {
        const coreLabel = extractCoreProductTokens(p.raw_name).join(' ');
        const canonical = ensureCanonical({
          canonical_key: key,
          canonical_name: buildHumanCanonicalName(coreLabel, null),
          normalized_name: coreLabel,
          brand: null,
          category: p.category_name,
          base_unit: unit,
          ean: null,
        });
        assignments.set(p.id, { canonicalId: canonical.id, level: 2 });
        matchedLevel2WhiteLabel += 1;
        continue;
      }
    }
    orphansForL3.push(p);
  }

  // NIVEL 3: Similitud difusa pg_trgm (> 0.85) contra canónicos de la misma unidad base
  orphansForL3.sort(
    (a, b) =>
      (SUPERMARKET_MATCH_ORDER[a.supermarket_slug] ?? 99) -
      (SUPERMARKET_MATCH_ORDER[b.supermarket_slug] ?? 99),
  );

  for (const p of orphansForL3) {
    const unit = p.unit_type as UnitType;
    const normalizedName = buildManufacturerComparisonName(p);

    let bestMatch: { id: string; score: number } | null = null;
    if (normalizedName.length >= 4) {
      for (const candidate of canonicals) {
        if (candidate.base_unit !== unit) {
          continue;
        }
        const score = similarityFn(candidate.normalized_name, normalizedName);
        if (
          score > minSimilarity &&
          (!bestMatch || score > bestMatch.score)
        ) {
          bestMatch = { id: candidate.id, score };
        }
      }
    }

    if (bestMatch) {
      assignments.set(p.id, { canonicalId: bestMatch.id, level: 3 });
      matchedLevel3Trgm += 1;
    } else {
      const independent = ensureCanonical({
        canonical_key: `ind:${p.supermarket_slug}:${p.external_sku}`,
        canonical_name: buildHumanCanonicalName(
          extractCoreProductTokens(p.raw_name).join(' ') || p.raw_name,
          p.brand,
        ),
        normalized_name: normalizedName || normalizePlainText(p.raw_name),
        brand: p.brand?.trim() || null,
        category: p.category_name,
        base_unit: unit,
        ean: cleanValidEan(p.ean_barcode),
      });
      assignments.set(p.id, { canonicalId: independent.id, level: 'independent' });
      independentProducts += 1;
    }
  }

  // Contar grupos con >=2 y >=3 supermercados distintos
  const marketsByCanonical = new Map<string, Set<string>>();
  for (const p of products) {
    const assigned = assignments.get(p.id);
    if (!assigned) {
      continue;
    }
    const set = marketsByCanonical.get(assigned.canonicalId) ?? new Set<string>();
    set.add(p.supermarket_slug);
    marketsByCanonical.set(assigned.canonicalId, set);
  }

  let multiSupermarketGroups = 0;
  let threePlusSupermarketGroups = 0;
  for (const set of marketsByCanonical.values()) {
    if (set.size >= 2) {
      multiSupermarketGroups += 1;
    }
    if (set.size >= 3) {
      threePlusSupermarketGroups += 1;
    }
  }

  return {
    canonicals,
    assignments,
    stats: {
      totalProducts: products.length,
      matchedLevel1Ean,
      matchedLevel2WhiteLabel,
      matchedLevel3Trgm,
      independentProducts,
      skippedNoUnit,
      multiSupermarketGroups,
      threePlusSupermarketGroups,
    },
  };
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

async function upsertCanonicalBatch(
  supabase: TypedSupabaseClient,
  candidates: CanonicalProductInsert[],
): Promise<Map<string, string>> {
  const keyToId = new Map<string, string>();
  const deduped = new Map<string, CanonicalProductInsert>();
  for (const c of candidates) {
    if (!deduped.has(c.canonical_key)) {
      deduped.set(c.canonical_key, c);
    }
  }

  for (const batch of chunkArray(
    Array.from(deduped.values()),
    CANONICAL_UPSERT_BATCH,
  )) {
    const { data, error } = await supabase
      .from('canonical_products')
      .upsert(batch, { onConflict: 'canonical_key' })
      .select('id, canonical_key');

    if (error) {
      throw new Error(`Error en upsert de canonical_products: ${error.message}`);
    }
    for (const row of data ?? []) {
      keyToId.set(row.canonical_key, row.id);
    }
  }

  return keyToId;
}

async function assignCanonicalProducts(
  supabase: TypedSupabaseClient,
  pairs: Array<{ product_id: string; canonical_product_id: string }>,
): Promise<number> {
  let totalUpdated = 0;
  for (const batch of chunkArray(pairs, ASSIGN_RPC_BATCH)) {
    const { data, error } = await supabase.rpc(
      'bulk_assign_canonical_products',
      { assignments: batch },
    );
    if (error) {
      throw new Error(
        `Error en bulk_assign_canonical_products: ${error.message}`,
      );
    }
    totalUpdated += Number(data ?? 0);
  }
  return totalUpdated;
}

/**
 * Ejecuta el emparejamiento en cascada de 3 niveles contra Supabase:
 * 1. EAN exacto (marcas de fabricante y EANs compartidos entre cadenas).
 * 2. Clave canónica determinista (marcas blancas).
 * 3. Similitud difusa `pg_trgm > 0.85` en PostgreSQL (`find_canonical_trgm_matches`) sobre la misma unidad base.
 */
export async function runProductMatching(
  options: MatchCliOptions,
  supabase: TypedSupabaseClient,
  logger: Pick<Console, 'log' | 'warn'> = console,
): Promise<{
  totalProducts: number;
  matchedLevel1Ean: number;
  matchedLevel2WhiteLabel: number;
  matchedLevel3Trgm: number;
  independentProducts: number;
  skippedNoUnit: number;
  productsAssigned: number;
  multiSupermarketGroups: number;
  threePlusSupermarketGroups: number;
}> {
  const { data: supermarkets, error: superError } = await supabase
    .from('supermarkets')
    .select('id, slug');
  if (superError) {
    throw new Error(`Error cargando supermarkets: ${superError.message}`);
  }
  const slugBySupermarketId = new Map(
    (supermarkets ?? []).map((s) => [s.id, s.slug]),
  );

  // Paginar todos los productos (>1.000 filas)
  const products: MatchProductInput[] = [];
  for (let offset = 0; ; offset += PRODUCT_PAGE_SIZE) {
    const { data: batch, error: prodError } = await supabase
      .from('supermarket_products')
      .select(
        'id, supermarket_id, external_sku, ean_barcode, brand, raw_name, category_name, unit_type, canonical_product_id',
      )
      .order('id', { ascending: true })
      .range(offset, offset + PRODUCT_PAGE_SIZE - 1);

    if (prodError) {
      throw new Error(
        `Error paginando supermarket_products (offset=${offset}): ${prodError.message}`,
      );
    }

    const rows = batch ?? [];
    for (const r of rows) {
      if (!r.supermarket_id) {
        continue;
      }
      products.push({
        id: r.id,
        supermarket_id: r.supermarket_id,
        supermarket_slug: slugBySupermarketId.get(r.supermarket_id) ?? 'unknown',
        external_sku: r.external_sku,
        ean_barcode: r.ean_barcode,
        brand: r.brand,
        raw_name: r.raw_name,
        category_name: r.category_name,
        unit_type: r.unit_type,
        canonical_product_id: r.canonical_product_id,
      });
    }

    if (rows.length < PRODUCT_PAGE_SIZE) {
      break;
    }
  }

  logger.log(`[Match] Productos leídos de Supabase: ${products.length}`);

  if (options.reset && !options.dryRun) {
    const { error: resetError } = await supabase
      .from('supermarket_products')
      .update({ canonical_product_id: null })
      .not('canonical_product_id', 'is', null);
    if (resetError) {
      throw new Error(`Error reseteando enlaces previos: ${resetError.message}`);
    }
  }

  // Detectar EANs compartidos entre >= 2 supermercados
  const supermarketsByEan = new Map<string, Set<string>>();
  for (const p of products) {
    const ean = cleanValidEan(p.ean_barcode);
    if (!ean) {
      continue;
    }
    const set = supermarketsByEan.get(ean) ?? new Set<string>();
    set.add(p.supermarket_slug);
    supermarketsByEan.set(ean, set);
  }

  // Preparar Niveles 1 y 2
  const level1Candidates: CanonicalProductInsert[] = [];
  const level1ProductToKey = new Map<string, string>();
  const level2Candidates: CanonicalProductInsert[] = [];
  const level2ProductToKey = new Map<string, string>();
  const orphansByMarket = new Map<string, MatchProductInput[]>();
  let skippedNoUnit = 0;

  for (const p of products) {
    const unit =
      p.unit_type && VALID_BASE_UNITS.has(p.unit_type as UnitType)
        ? (p.unit_type as UnitType)
        : null;
    if (!unit) {
      skippedNoUnit += 1;
      continue;
    }

    const ean = cleanValidEan(p.ean_barcode);
    const whiteLabel = isWhiteLabelProduct(p);
    const sharedAcrossMarkets =
      ean !== null && (supermarketsByEan.get(ean)?.size ?? 0) >= 2;

    if (ean && (!whiteLabel || sharedAcrossMarkets)) {
      const key = `ean:${ean}`;
      level1ProductToKey.set(p.id, key);
      level1Candidates.push({
        canonical_key: key,
        canonical_name: buildHumanCanonicalName(
          extractCoreProductTokens(p.raw_name).join(' ') || p.raw_name,
          whiteLabel ? null : p.brand,
        ),
        normalized_name: buildManufacturerComparisonName(p),
        brand: whiteLabel ? null : p.brand?.trim() || null,
        category: p.category_name,
        base_unit: unit,
        ean,
      });
      continue;
    }

    if (whiteLabel) {
      const key = buildWhiteLabelCanonicalKey(p);
      if (key) {
        const coreLabel = extractCoreProductTokens(p.raw_name).join(' ');
        level2ProductToKey.set(p.id, key);
        level2Candidates.push({
          canonical_key: key,
          canonical_name: buildHumanCanonicalName(coreLabel, null),
          normalized_name: coreLabel,
          brand: null,
          category: p.category_name,
          base_unit: unit,
          ean: null,
        });
        continue;
      }
    }

    const list = orphansByMarket.get(p.supermarket_slug) ?? [];
    list.push(p);
    orphansByMarket.set(p.supermarket_slug, list);
  }

  logger.log(
    `[Match] Nivel 1 (EAN): ${level1ProductToKey.size} | Nivel 2 (Marca blanca): ${level2ProductToKey.size} | Huérfanos para Nivel 3 (pg_trgm): ${Array.from(
      orphansByMarket.values(),
    ).reduce((acc, l) => acc + l.length, 0)}`,
  );

  if (options.dryRun) {
    const sim = matchCatalogInMemory(products);
    logger.log(
      `[Match] --dry-run completado: L1=${sim.stats.matchedLevel1Ean}, L2=${sim.stats.matchedLevel2WhiteLabel}, L3=${sim.stats.matchedLevel3Trgm}, independientes=${sim.stats.independentProducts}, grupos_2+=${sim.stats.multiSupermarketGroups}, grupos_3+=${sim.stats.threePlusSupermarketGroups}`,
    );
    return {
      ...sim.stats,
      productsAssigned: 0,
    };
  }

  // Persistir canónicos de Nivel 1 y Nivel 2
  const keyToId = await upsertCanonicalBatch(supabase, [
    ...level1Candidates,
    ...level2Candidates,
  ]);

  const finalAssignmentByProductId = new Map<string, string>();
  for (const [productId, key] of level1ProductToKey.entries()) {
    const id = keyToId.get(key);
    if (id) {
      finalAssignmentByProductId.set(productId, id);
    }
  }
  for (const [productId, key] of level2ProductToKey.entries()) {
    const id = keyToId.get(key);
    if (id) {
      finalAssignmentByProductId.set(productId, id);
    }
  }

  // NIVEL 3: pg_trgm (> 0.85) en PostgreSQL por lotes, ordenado por supermercado
  let matchedLevel3Trgm = 0;
  let independentProducts = 0;

  const orderedMarkets = Array.from(orphansByMarket.keys()).sort(
    (a, b) =>
      (SUPERMARKET_MATCH_ORDER[a] ?? 99) - (SUPERMARKET_MATCH_ORDER[b] ?? 99),
  );

  for (const marketSlug of orderedMarkets) {
    const orphans = orphansByMarket.get(marketSlug) ?? [];
    const unmatchedInMarket: MatchProductInput[] = [];

    const rpcCandidates = orphans
      .map((p) => ({
        product_id: p.id,
        normalized_name: buildManufacturerComparisonName(p),
        base_unit: p.unit_type as UnitType,
      }))
      .filter((c) => c.normalized_name.length >= 4);

    const matchedIdsInMarket = new Map<string, string>();
    for (const batch of chunkArray(rpcCandidates, TRGM_RPC_BATCH)) {
      const { data: matches, error: rpcError } = await supabase.rpc(
        'find_canonical_trgm_matches',
        {
          candidates: batch,
          min_similarity: TRGM_SIMILARITY_THRESHOLD,
        },
      );

      if (rpcError) {
        throw new Error(
          `Error en find_canonical_trgm_matches (${marketSlug}): ${rpcError.message}`,
        );
      }

      for (const row of matches ?? []) {
        matchedIdsInMarket.set(row.product_id, row.canonical_product_id);
      }
    }

    for (const p of orphans) {
      const canonicalId = matchedIdsInMarket.get(p.id);
      if (canonicalId) {
        finalAssignmentByProductId.set(p.id, canonicalId);
        matchedLevel3Trgm += 1;
      } else {
        unmatchedInMarket.push(p);
      }
    }

    // Los huérfanos sin coincidencia > 0.85 se registran independientes (para permitir cruces de cadenas posteriores)
    if (unmatchedInMarket.length > 0) {
      const independentCandidates: CanonicalProductInsert[] = [];
      const prodToIndKey = new Map<string, string>();

      for (const p of unmatchedInMarket) {
        const key = `ind:${p.supermarket_slug}:${p.external_sku}`;
        prodToIndKey.set(p.id, key);
        independentCandidates.push({
          canonical_key: key,
          canonical_name: buildHumanCanonicalName(
            extractCoreProductTokens(p.raw_name).join(' ') || p.raw_name,
            p.brand,
          ),
          normalized_name:
            buildManufacturerComparisonName(p) || normalizePlainText(p.raw_name),
          brand: p.brand?.trim() || null,
          category: p.category_name,
          base_unit: p.unit_type as UnitType,
          ean: cleanValidEan(p.ean_barcode),
        });
      }

      const indKeyToId = await upsertCanonicalBatch(
        supabase,
        independentCandidates,
      );
      for (const [productId, key] of prodToIndKey.entries()) {
        const id = indKeyToId.get(key);
        if (id) {
          finalAssignmentByProductId.set(productId, id);
          independentProducts += 1;
        }
      }
    }

    logger.log(
      `[Match] Nivel 3 (${marketSlug}): ${matchedIdsInMarket.size} enlazados por pg_trgm (>0.85), ${unmatchedInMarket.length} independientes.`,
    );
  }

  const assignmentPairs = Array.from(finalAssignmentByProductId.entries()).map(
    ([product_id, canonical_product_id]) => ({
      product_id,
      canonical_product_id,
    }),
  );

  const productsAssigned = await assignCanonicalProducts(
    supabase,
    assignmentPairs,
  );

  // Calcular cobertura multi-supermercado
  const marketsByCanonical = new Map<string, Set<string>>();
  for (const p of products) {
    const cid = finalAssignmentByProductId.get(p.id);
    if (!cid) {
      continue;
    }
    const set = marketsByCanonical.get(cid) ?? new Set<string>();
    set.add(p.supermarket_slug);
    marketsByCanonical.set(cid, set);
  }

  let multiSupermarketGroups = 0;
  let threePlusSupermarketGroups = 0;
  for (const set of marketsByCanonical.values()) {
    if (set.size >= 2) {
      multiSupermarketGroups += 1;
    }
    if (set.size >= 3) {
      threePlusSupermarketGroups += 1;
    }
  }

  logger.log(
    `[Match] Resumen final -> asignados=${productsAssigned}/${products.length}, L1_EAN=${level1ProductToKey.size}, L2_blanca=${level2ProductToKey.size}, L3_trgm=${matchedLevel3Trgm}, independientes=${independentProducts}, sin_unidad=${skippedNoUnit}, grupos_2+_super=${multiSupermarketGroups}, grupos_3+_super=${threePlusSupermarketGroups}`,
  );

  return {
    totalProducts: products.length,
    matchedLevel1Ean: level1ProductToKey.size,
    matchedLevel2WhiteLabel: level2ProductToKey.size,
    matchedLevel3Trgm,
    independentProducts,
    skippedNoUnit,
    productsAssigned,
    multiSupermarketGroups,
    threePlusSupermarketGroups,
  };
}

function loadLocalEnv(): void {
  if (existsSync('.env.local')) {
    process.loadEnvFile?.('.env.local');
  }
}

async function main(): Promise<void> {
  loadLocalEnv();
  const options = parseMatchCliArgs(process.argv.slice(2));
  const supabase = getSupabaseAdminClient();
  await runProductMatching(options, supabase);
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[Match] Error fatal: ${message}`);
    process.exitCode = 1;
  });
}
