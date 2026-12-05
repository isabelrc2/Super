import type {
  ProductNutrition,
  TypedSupabaseClient,
  UnitType,
} from '@/lib/supabase';

export const NUTRISCORE_GRADES = ['a', 'b', 'c', 'd', 'e'] as const;
export type NutriscoreGrade = (typeof NUTRISCORE_GRADES)[number];

export type NutritionOrigin = 'direct' | 'canonical';

export type NutritionFilterOption = {
  tag: string;
  slug: string;
  label: string;
  shortLabel: string;
};

export const DIET_FILTER_OPTIONS: readonly NutritionFilterOption[] = [
  { tag: 'en:vegan', slug: 'vegan', label: 'Vegano', shortLabel: 'Vegano' },
  {
    tag: 'en:vegetarian',
    slug: 'vegetarian',
    label: 'Vegetariano',
    shortLabel: 'Vegetariano',
  },
  {
    tag: 'en:gluten-free',
    slug: 'gluten-free',
    label: 'Sin gluten',
    shortLabel: 'Sin gluten',
  },
  {
    tag: 'en:lactose-free',
    slug: 'lactose-free',
    label: 'Sin lactosa',
    shortLabel: 'Sin lactosa',
  },
  {
    tag: 'en:no-added-sugar',
    slug: 'no-added-sugar',
    label: 'Sin azúcares añadidos',
    shortLabel: 'Sin azúcar añad.',
  },
  {
    tag: 'en:palm-oil-free',
    slug: 'palm-oil-free',
    label: 'Sin aceite de palma',
    shortLabel: 'Sin palma',
  },
  {
    tag: 'en:organic',
    slug: 'organic',
    label: 'Ecológico / Bio',
    shortLabel: 'Eco / Bio',
  },
] as const;

export const ALLERGEN_EXCLUSION_OPTIONS: readonly NutritionFilterOption[] = [
  { tag: 'en:gluten', slug: 'gluten', label: 'Gluten', shortLabel: 'Gluten' },
  {
    tag: 'en:milk',
    slug: 'milk',
    label: 'Leche / lácteos',
    shortLabel: 'Leche',
  },
  { tag: 'en:eggs', slug: 'eggs', label: 'Huevo', shortLabel: 'Huevo' },
  {
    tag: 'en:nuts',
    slug: 'nuts',
    label: 'Frutos secos',
    shortLabel: 'Frutos secos',
  },
  {
    tag: 'en:peanuts',
    slug: 'peanuts',
    label: 'Cacahuetes',
    shortLabel: 'Cacahuetes',
  },
  {
    tag: 'en:soybeans',
    slug: 'soybeans',
    label: 'Soja',
    shortLabel: 'Soja',
  },
  { tag: 'en:fish', slug: 'fish', label: 'Pescado', shortLabel: 'Pescado' },
  {
    tag: 'en:crustaceans',
    slug: 'crustaceans',
    label: 'Crustáceos',
    shortLabel: 'Crustáceos',
  },
  {
    tag: 'en:molluscs',
    slug: 'molluscs',
    label: 'Moluscos',
    shortLabel: 'Moluscos',
  },
  {
    tag: 'en:sesame-seeds',
    slug: 'sesame-seeds',
    label: 'Sésamo',
    shortLabel: 'Sésamo',
  },
] as const;

export type ProductNutritionSummary = {
  ean: string;
  origin: NutritionOrigin;
  nutriscoreGrade: NutriscoreGrade | null;
  novaGroup: 1 | 2 | 3 | 4 | null;
  allergens: string[];
  dietLabels: string[];
  energyKcal100g: number | null;
  proteins100g: number | null;
  sugars100g: number | null;
  salt100g: number | null;
  ingredientsText: string | null;
  hasAllergenEvidence: boolean;
};

export type NutritionFilterInput = {
  diet?: string[] | string | null;
  excludeAllergens?: string[] | string | null;
  maxNutriscore?: string | null;
};

export type ResolvedNutritionFilters = {
  dietLabels: string[];
  excludeAllergens: string[];
  maxNutriscore: NutriscoreGrade | null;
};

const NUTRISCORE_RANK: Record<NutriscoreGrade, number> = {
  a: 1,
  b: 2,
  c: 3,
  d: 4,
  e: 5,
};

const DIET_ALIAS_MAP = new Map<string, string>([
  ['vegan', 'en:vegan'],
  ['en:vegan', 'en:vegan'],
  ['vegano', 'en:vegan'],
  ['vegetarian', 'en:vegetarian'],
  ['en:vegetarian', 'en:vegetarian'],
  ['vegetariano', 'en:vegetarian'],
  ['gluten-free', 'en:gluten-free'],
  ['en:gluten-free', 'en:gluten-free'],
  ['no-gluten', 'en:gluten-free'],
  ['en:no-gluten', 'en:gluten-free'],
  ['sin-gluten', 'en:gluten-free'],
  ['lactose-free', 'en:lactose-free'],
  ['en:lactose-free', 'en:lactose-free'],
  ['no-lactose', 'en:lactose-free'],
  ['en:no-lactose', 'en:lactose-free'],
  ['sin-lactosa', 'en:lactose-free'],
  ['no-added-sugar', 'en:no-added-sugar'],
  ['en:no-added-sugar', 'en:no-added-sugar'],
  ['no-sugar', 'en:no-added-sugar'],
  ['en:no-sugar', 'en:no-added-sugar'],
  ['palm-oil-free', 'en:palm-oil-free'],
  ['en:palm-oil-free', 'en:palm-oil-free'],
  ['organic', 'en:organic'],
  ['en:organic', 'en:organic'],
  ['eu-organic', 'en:organic'],
  ['en:eu-organic', 'en:organic'],
  ['bio', 'en:organic'],
  ['eco', 'en:organic'],
]);

const ALLERGEN_ALIAS_MAP = new Map<string, string>([
  ['gluten', 'en:gluten'],
  ['en:gluten', 'en:gluten'],
  ['milk', 'en:milk'],
  ['en:milk', 'en:milk'],
  ['leche', 'en:milk'],
  ['lactose', 'en:milk'],
  ['eggs', 'en:eggs'],
  ['en:eggs', 'en:eggs'],
  ['egg', 'en:eggs'],
  ['huevo', 'en:eggs'],
  ['nuts', 'en:nuts'],
  ['en:nuts', 'en:nuts'],
  ['peanuts', 'en:peanuts'],
  ['en:peanuts', 'en:peanuts'],
  ['soybeans', 'en:soybeans'],
  ['en:soybeans', 'en:soybeans'],
  ['soy', 'en:soybeans'],
  ['soja', 'en:soybeans'],
  ['fish', 'en:fish'],
  ['en:fish', 'en:fish'],
  ['crustaceans', 'en:crustaceans'],
  ['en:crustaceans', 'en:crustaceans'],
  ['molluscs', 'en:molluscs'],
  ['en:molluscs', 'en:molluscs'],
  ['sesame', 'en:sesame-seeds'],
  ['sesame-seeds', 'en:sesame-seeds'],
  ['en:sesame-seeds', 'en:sesame-seeds'],
  ['mustard', 'en:mustard'],
  ['en:mustard', 'en:mustard'],
  ['celery', 'en:celery'],
  ['en:celery', 'en:celery'],
  ['sulphites', 'en:sulphur-dioxide-and-sulphites'],
  ['en:sulphur-dioxide-and-sulphites', 'en:sulphur-dioxide-and-sulphites'],
  ['lupin', 'en:lupin'],
  ['en:lupin', 'en:lupin'],
]);

const DIET_LABEL_MAP = new Map<string, string>(
  DIET_FILTER_OPTIONS.map((o) => [o.tag, o.shortLabel]),
);

const ALLERGEN_LABEL_MAP = new Map<string, string>([
  ...ALLERGEN_EXCLUSION_OPTIONS.map((o) => [o.tag, o.shortLabel] as const),
  ['en:mustard', 'Mostaza'],
  ['en:celery', 'Apio'],
  ['en:sulphur-dioxide-and-sulphites', 'Sulfitos'],
  ['en:lupin', 'Altramuces'],
]);

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function toFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

export function normalizeNutriscoreGrade(
  value: string | null | undefined,
): NutriscoreGrade | null {
  if (!value) {
    return null;
  }
  const lower = value.trim().toLowerCase();
  if (
    lower === 'a' ||
    lower === 'b' ||
    lower === 'c' ||
    lower === 'd' ||
    lower === 'e'
  ) {
    return lower;
  }
  return null;
}

export function normalizeNovaGroup(
  value: number | string | null | undefined,
): 1 | 2 | 3 | 4 | null {
  const num = toFiniteNumber(value);
  if (num === null) {
    return null;
  }
  const intVal = Math.round(num);
  if (intVal === 1 || intVal === 2 || intVal === 3 || intVal === 4) {
    return intVal;
  }
  return null;
}

export function normalizeNutritionEan(raw: string | null | undefined): string {
  if (!raw) {
    return '';
  }
  return raw.trim().replace(/[\s-]+/g, '');
}

export function isValidNutritionEan(raw: string | null | undefined): boolean {
  const normalized = normalizeNutritionEan(raw);
  return /^\d{8,14}$/.test(normalized);
}

/**
 * Genera candidatos EAN equivalentes contemplando UPC-A (12) ↔ EAN-13 con cero inicial.
 */
export function buildNutritionEanCandidates(
  raw: string | null | undefined,
): string[] {
  const normalized = normalizeNutritionEan(raw);
  if (!/^\d{8,14}$/.test(normalized)) {
    return [];
  }
  const candidates = new Set<string>([normalized]);
  if (normalized.length === 12) {
    candidates.add(`0${normalized}`);
  } else if (normalized.length === 13 && normalized.startsWith('0')) {
    candidates.add(normalized.slice(1));
  }
  return Array.from(candidates);
}

function splitParamTokens(input: string[] | string | null | undefined): string[] {
  if (!input) {
    return [];
  }
  const rawList = Array.isArray(input) ? input : [input];
  const tokens: string[] = [];
  for (const item of rawList) {
    for (const part of item.split(',')) {
      const cleaned = part.trim().toLowerCase();
      if (cleaned) {
        tokens.push(cleaned);
      }
    }
  }
  return tokens;
}

export function parseDietFilterParam(
  input: string[] | string | null | undefined,
): string[] {
  const result = new Set<string>();
  for (const token of splitParamTokens(input)) {
    const mapped = DIET_ALIAS_MAP.get(token);
    if (mapped) {
      result.add(mapped);
    } else if (/^[a-z]{2}:[a-z0-9-]+$/.test(token)) {
      result.add(token);
    }
  }
  return Array.from(result);
}

export function parseExcludeAllergensParam(
  input: string[] | string | null | undefined,
): string[] {
  const result = new Set<string>();
  for (const token of splitParamTokens(input)) {
    const mapped = ALLERGEN_ALIAS_MAP.get(token);
    if (mapped) {
      result.add(mapped);
    } else if (/^[a-z]{2}:[a-z0-9-]+$/.test(token)) {
      result.add(token);
    }
  }
  return Array.from(result);
}

export function parseMaxNutriscoreParam(
  input: string | null | undefined,
): NutriscoreGrade | null {
  return normalizeNutriscoreGrade(input);
}

export function resolveNutritionFilters(
  input: NutritionFilterInput = {},
): ResolvedNutritionFilters {
  return {
    dietLabels: parseDietFilterParam(input.diet),
    excludeAllergens: parseExcludeAllergensParam(input.excludeAllergens),
    maxNutriscore: parseMaxNutriscoreParam(input.maxNutriscore),
  };
}

export function hasActiveNutritionFilters(
  filters: ResolvedNutritionFilters | null | undefined,
): boolean {
  if (!filters) {
    return false;
  }
  return (
    filters.dietLabels.length > 0 ||
    filters.excludeAllergens.length > 0 ||
    filters.maxNutriscore !== null
  );
}

export function formatDietLabelEs(tag: string): string {
  const known = DIET_LABEL_MAP.get(tag.toLowerCase());
  if (known) {
    return known;
  }
  return tag.replace(/^[a-z]{2}:/i, '').replace(/-/g, ' ');
}

export function formatAllergenLabelEs(tag: string): string {
  const known = ALLERGEN_LABEL_MAP.get(tag.toLowerCase());
  if (known) {
    return known;
  }
  return tag.replace(/^[a-z]{2}:/i, '').replace(/-/g, ' ');
}

/**
 * Devuelve `true` si la fila de `product_nutrition` contiene datos nutricionales
 * o de etiquetado reales (distinguiéndola de las filas vacías de caché negativa).
 */
export function hasSubstantiveNutritionData(row: ProductNutrition): boolean {
  const grade = normalizeNutriscoreGrade(row.nutriscore_grade);
  const nova = normalizeNovaGroup(row.nova_group);
  const hasMacros =
    toFiniteNumber(row.energy_kcal_100g) !== null ||
    toFiniteNumber(row.proteins_100g) !== null ||
    toFiniteNumber(row.sugars_100g) !== null ||
    toFiniteNumber(row.salt_100g) !== null;
  const hasIngredients = Boolean(
    row.ingredients_text && row.ingredients_text.trim().length > 0,
  );
  const hasAllergens = Array.isArray(row.allergens) && row.allergens.length > 0;
  const hasDietLabels =
    Array.isArray(row.diet_labels) && row.diet_labels.length > 0;

  return (
    grade !== null ||
    nova !== null ||
    hasMacros ||
    hasIngredients ||
    hasAllergens ||
    hasDietLabels
  );
}

export function toProductNutritionSummary(
  row: ProductNutrition,
  origin: NutritionOrigin = 'direct',
): ProductNutritionSummary | null {
  if (!hasSubstantiveNutritionData(row)) {
    return null;
  }

  const allergens = Array.isArray(row.allergens)
    ? Array.from(
        new Set(
          row.allergens
            .map((a) => a.trim().toLowerCase())
            .filter(Boolean),
        ),
      )
    : [];
  const dietLabels = Array.isArray(row.diet_labels)
    ? Array.from(
        new Set(
          row.diet_labels
            .map((d) => d.trim().toLowerCase())
            .filter(Boolean),
        ),
      )
    : [];
  const energyKcal100g = toFiniteNumber(row.energy_kcal_100g);
  const proteins100g = toFiniteNumber(row.proteins_100g);
  const sugars100g = toFiniteNumber(row.sugars_100g);
  const salt100g = toFiniteNumber(row.salt_100g);
  const ingredientsText = row.ingredients_text?.trim() || null;

  const hasAllergenEvidence = Boolean(
    ingredientsText ||
      allergens.length > 0 ||
      dietLabels.length > 0 ||
      proteins100g !== null ||
      energyKcal100g !== null,
  );

  return {
    ean: row.ean,
    origin,
    nutriscoreGrade: normalizeNutriscoreGrade(row.nutriscore_grade),
    novaGroup: normalizeNovaGroup(row.nova_group),
    allergens,
    dietLabels,
    energyKcal100g,
    proteins100g,
    sugars100g,
    salt100g,
    ingredientsText,
    hasAllergenEvidence,
  };
}

/**
 * Evalúa si un producto cumple los filtros dietéticos, de alérgenos y Nutri-Score activos.
 * Seguridad alimentaria estricta: si hay cualquier filtro activo y `nutrition === null`,
 * devuelve `false` (nunca se asume apto un producto sin ficha verificada).
 */
export function matchesNutritionFilters(
  nutrition: ProductNutritionSummary | null | undefined,
  filters: ResolvedNutritionFilters,
): boolean {
  if (!hasActiveNutritionFilters(filters)) {
    return true;
  }

  if (!nutrition) {
    return false;
  }

  if (filters.dietLabels.length > 0) {
    const labelSet = new Set(nutrition.dietLabels);
    for (const required of filters.dietLabels) {
      if (!labelSet.has(required)) {
        return false;
      }
    }
  }

  if (filters.excludeAllergens.length > 0) {
    if (!nutrition.hasAllergenEvidence) {
      return false;
    }
    const allergenSet = new Set(nutrition.allergens);
    for (const excluded of filters.excludeAllergens) {
      if (allergenSet.has(excluded)) {
        return false;
      }
    }
  }

  if (filters.maxNutriscore !== null) {
    if (!nutrition.nutriscoreGrade) {
      return false;
    }
    if (
      NUTRISCORE_RANK[nutrition.nutriscoreGrade] >
      NUTRISCORE_RANK[filters.maxNutriscore]
    ) {
      return false;
    }
  }

  return true;
}

/**
 * Calcula el coste por 100 g de proteína (`€/100 g prot.`) a partir del precio unitario
 * (`€/kg` o `€/L`) y `proteins_100g` (g de proteína por 100 g o 100 ml).
 *
 * Fórmula: `(unitPrice * 10) / proteins100g`, ya que 1 kg (o 1 L ≈ 1000 ml)
 * equivale a 10 porciones de 100 g/ml → `proteins100g / 10` bloques de 100 g de proteína.
 * Devuelve `null` para unidades contables (`ud`), formatos sin unidad o `proteins100g <= 0`.
 */
export function computePricePer100gProtein(params: {
  unitPrice: number | null | undefined;
  unitType: UnitType | string | null | undefined;
  proteins100g: number | null | undefined;
}): number | null {
  const unitPrice = toFiniteNumber(params.unitPrice);
  const proteins100g = toFiniteNumber(params.proteins100g);
  const normalizedUnit = params.unitType?.toLowerCase() ?? null;

  if (unitPrice === null || unitPrice <= 0) {
    return null;
  }
  if (proteins100g === null || proteins100g <= 0 || proteins100g > 100) {
    return null;
  }
  if (normalizedUnit !== 'kg' && normalizedUnit !== 'l') {
    return null;
  }

  return round4((unitPrice * 10) / proteins100g);
}

export type ProductEanReference = {
  id: string;
  ean_barcode?: string | null;
  canonical_product_id?: string | null;
};

const NUTRITION_BATCH_SIZE = 200;

/**
 * Resuelve en lote `ProductNutritionSummary` por `productId` desde `public.product_nutrition`
 * (consulta indexada por PK `ean`, cero llamadas externas) cruzando:
 * 1. EAN directo del producto (`supermarket_products.ean_barcode`).
 * 2. EAN canónico (`canonical_products.ean` o primer hermano con EAN en el mismo `canonical_product_id`).
 */
export async function resolveNutritionForProducts(params: {
  products: ProductEanReference[];
  canonicalEanById?: Map<string, string | null>;
  supabase: TypedSupabaseClient;
}): Promise<Map<string, ProductNutritionSummary>> {
  const { products, supabase } = params;
  const result = new Map<string, ProductNutritionSummary>();
  if (products.length === 0) {
    return result;
  }

  // Mapa canónico efectivo: canonical_products.ean + respaldo en hermanos con ean_barcode
  const canonicalEanCandidatesById = new Map<string, string[]>();
  if (params.canonicalEanById) {
    for (const [canonId, ean] of params.canonicalEanById.entries()) {
      const candidates = buildNutritionEanCandidates(ean);
      if (candidates.length > 0) {
        canonicalEanCandidatesById.set(canonId, candidates);
      }
    }
  }

  for (const product of products) {
    if (!product.canonical_product_id || !product.ean_barcode) {
      continue;
    }
    const existing = canonicalEanCandidatesById.get(product.canonical_product_id);
    if (!existing || existing.length === 0) {
      const candidates = buildNutritionEanCandidates(product.ean_barcode);
      if (candidates.length > 0) {
        canonicalEanCandidatesById.set(product.canonical_product_id, candidates);
      }
    }
  }

  const allLookupEans = new Set<string>();
  const directCandidatesByProductId = new Map<string, string[]>();

  for (const product of products) {
    const direct = buildNutritionEanCandidates(product.ean_barcode);
    if (direct.length > 0) {
      directCandidatesByProductId.set(product.id, direct);
      for (const code of direct) {
        allLookupEans.add(code);
      }
    }
    if (product.canonical_product_id) {
      const canonCodes =
        canonicalEanCandidatesById.get(product.canonical_product_id) ?? [];
      for (const code of canonCodes) {
        allLookupEans.add(code);
      }
    }
  }

  if (allLookupEans.size === 0) {
    return result;
  }

  const eanList = Array.from(allLookupEans);
  const nutritionByEan = new Map<string, ProductNutrition>();

  for (let i = 0; i < eanList.length; i += NUTRITION_BATCH_SIZE) {
    const batch = eanList.slice(i, i + NUTRITION_BATCH_SIZE);
    const { data, error } = await supabase
      .from('product_nutrition')
      .select(
        'ean, nutriscore_grade, nova_group, allergens, diet_labels, energy_kcal_100g, proteins_100g, sugars_100g, salt_100g, ingredients_text, fetched_at',
      )
      .in('ean', batch);

    if (error) {
      // No degradar la búsqueda ni la vista de grupos si falla la tabla satélite
      return result;
    }

    for (const row of (data ?? []) as ProductNutrition[]) {
      nutritionByEan.set(row.ean, row);
    }
  }

  if (nutritionByEan.size === 0) {
    return result;
  }

  for (const product of products) {
    const directCandidates = directCandidatesByProductId.get(product.id) ?? [];
    let resolved: ProductNutritionSummary | null = null;

    for (const code of directCandidates) {
      const row = nutritionByEan.get(code);
      if (row) {
        resolved = toProductNutritionSummary(row, 'direct');
        if (resolved) {
          break;
        }
      }
    }

    if (!resolved && product.canonical_product_id) {
      const canonCandidates =
        canonicalEanCandidatesById.get(product.canonical_product_id) ?? [];
      for (const code of canonCandidates) {
        const row = nutritionByEan.get(code);
        if (row) {
          resolved = toProductNutritionSummary(row, 'canonical');
          if (resolved) {
            break;
          }
        }
      }
    }

    if (resolved) {
      result.set(product.id, resolved);
    }
  }

  return result;
}
