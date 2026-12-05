import {
  computePricePer100gProtein,
  resolveNutritionForProducts,
  type ProductNutritionSummary,
} from '@/lib/nutrition-service';
import {
  DEFAULT_POSTAL_CODE,
  formatNetQuantity,
  isValidPostalCode,
  selectLatestPriceRecords,
} from '@/lib/search-service';
import type {
  CustomCategory,
  CustomCategoryInsert,
  CustomCategoryItem,
  CustomCategoryItemInsert,
  CustomCategoryItemUpdate,
  CustomCategoryUpdate,
  PriceWatchlist,
  ProductPriceTrendRow,
  PromoType,
  QualityTier,
  SupermarketSlug,
  TypedSupabaseClient,
  UnitType,
  UserProductExclusion,
} from '@/lib/supabase';

export const DEFAULT_CATEGORY_COLOR = '#16a34a';

export const CATEGORY_COLOR_PRESETS = [
  { label: 'Esmeralda', hex: '#16a34a' },
  { label: 'Azul', hex: '#0284c7' },
  { label: 'Ámbar', hex: '#d97706' },
  { label: 'Rosa', hex: '#e11d48' },
  { label: 'Violeta', hex: '#7c3aed' },
  { label: 'Pizarra', hex: '#475569' },
] as const;

export const QUALITY_TIER_META: Record<
  QualityTier,
  { label: string; shortLabel: string; description: string }
> = {
  1: {
    label: '★ Favorito',
    shortLabel: 'Favorito',
    description: 'Opción preferida cuando el precio es similar',
  },
  2: {
    label: 'Aceptable',
    shortLabel: 'Aceptable',
    description: 'Sustituto habitual equivalente',
  },
  3: {
    label: 'Solo en oferta',
    shortLabel: 'Solo oferta',
    description: 'Solo elegible si baja de precio o está en mínimo de 30 días',
  },
};

export class CustomCategoryServiceError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'CustomCategoryServiceError';
    this.statusCode = statusCode;
  }
}

export type IneligibleReason =
  | 'excluded'
  | 'exceeds_max_pack_size'
  | 'exceeds_max_unit_price'
  | 'tier_3_not_on_offer'
  | 'no_price_in_zone';

export type SubstituteEligibility = {
  isExcluded: boolean;
  exceedsMaxPackSize: boolean;
  exceedsMaxUnitPrice: boolean;
  waitingForOffer: boolean;
  hasActivePrice: boolean;
  isEligible: boolean;
  ineligibleReasons: IneligibleReason[];
};

export type EnrichedCategoryItem = {
  itemId: string;
  customCategoryId: string;
  productId: string;
  qualityTier: QualityTier;
  maxAcceptableUnitPrice: number | null;
  notes: string | null;
  createdAt: string;
  rawName: string;
  eanBarcode?: string | null;
  brand: string | null;
  categoryName: string | null;
  canonicalProductId: string | null;
  imageUrl: string | null;
  productUrl: string | null;
  netQuantity: number | null;
  unitType: UnitType | null;
  formattedFormat: string;
  supermarket: {
    id: string;
    slug: SupermarketSlug | string;
    name: string;
  };
  currentPrice: number | null;
  currentUnitPrice: number | null;
  loyaltyPrice: number | null;
  promoType: PromoType | string | null;
  promoMinUnits: number | null;
  lastUpdatedAt: string | null;
  deltaPrevPct: number | null;
  minUnitPrice30d: number | null;
  avgUnitPrice30d: number | null;
  isRecentDrop: boolean;
  is30dLow: boolean;
  isShrinkflation: boolean;
  isWatched: boolean;
  nutrition?: ProductNutritionSummary | null;
  pricePer100gProtein?: number | null;
  eligibility: SubstituteEligibility;
};

export type SubstituteProteinBarEntry = {
  item: EnrichedCategoryItem & { pricePer100gProtein: number };
  widthPct: number;
  savingsVsWorstPct: number;
  deltaVsBestPct: number;
  isBestEligible: boolean;
};

export type SubstituteProteinBarSection = {
  unitSuffix: '€/100 g prot.';
  minProteinPrice: number;
  maxProteinPrice: number;
  bestEligibleItemId: string | null;
  bestEligibleProteinPrice: number | null;
  eligibleCount: number;
  totalCount: number;
  bars: SubstituteProteinBarEntry[];
};

export type SubstituteBarEntry = {
  item: EnrichedCategoryItem;
  widthPct: number;
  savingsVsWorstPct: number;
  deltaVsBestPct: number;
  isBestEligible: boolean;
};

export type SubstituteBarSection = {
  unitType: UnitType;
  unitSuffix: string;
  minUnitPrice: number;
  maxUnitPrice: number;
  bestEligibleItemId: string | null;
  bestEligibleUnitPrice: number | null;
  eligibleCount: number;
  totalCount: number;
  bars: SubstituteBarEntry[];
};

export type CustomCategorySummary = {
  id: string;
  parentId: string | null;
  baseCanonicalId: string | null;
  name: string;
  description: string | null;
  colorHex: string;
  isSubstituteGroup: boolean;
  maxPackSize: number | null;
  isNonPerishable: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  itemCount: number;
  productIds: string[];
  supermarkets: Array<{ slug: string; name: string }>;
  bestUnitPrice: number | null;
  baseUnit: UnitType | null;
};

export type SuggestedSubstituteProduct = {
  productId: string;
  rawName: string;
  eanBarcode?: string | null;
  brand: string | null;
  imageUrl: string | null;
  formattedFormat: string;
  netQuantity: number | null;
  unitType: UnitType | null;
  price: number | null;
  unitPrice: number | null;
  supermarket: {
    slug: string;
    name: string;
  };
};

export type CustomCategoryDetail = {
  category: CustomCategory;
  postalCode: string;
  items: EnrichedCategoryItem[];
  barSections: SubstituteBarSection[];
  proteinBarSection?: SubstituteProteinBarSection | null;
  unpricedItems: EnrichedCategoryItem[];
  suggestedProducts: SuggestedSubstituteProduct[];
};

export type EnrichedProductExclusion = {
  id: string;
  productId: string;
  reason: string | null;
  createdAt: string;
  rawName: string;
  eanBarcode?: string | null;
  brand: string | null;
  imageUrl: string | null;
  formattedFormat: string;
  supermarket: {
    slug: string;
    name: string;
  };
};

export type UserComparatorGroupRef = {
  id: string;
  name: string;
  colorHex: string;
  maxPackSize: number | null;
  isNonPerishable: boolean;
  productIds: string[];
};

export type UserComparatorContext = {
  defaultPostalCode: string;
  groups: UserComparatorGroupRef[];
  watchedProductIds: string[];
  excludedProductIds: string[];
};

export type ServiceDeps = {
  supabase: TypedSupabaseClient;
  now?: Date;
};

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_COLOR_REGEX = /^#[0-9a-f]{6}$/i;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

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

export function isValidUuid(value: string): boolean {
  return UUID_REGEX.test(value.trim());
}

export function formatUnitSuffix(unitType: UnitType | string | null): string {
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

export type CustomCategoryInput = {
  name: string;
  description?: string | null;
  colorHex?: string | null;
  isSubstituteGroup?: boolean;
  maxPackSize?: number | string | null;
  isNonPerishable?: boolean;
  parentId?: string | null;
  baseCanonicalId?: string | null;
  sortOrder?: number;
};

export type ValidatedCustomCategoryInput = {
  name: string;
  description: string | null;
  color_hex: string;
  is_substitute_group: boolean;
  max_pack_size: number | null;
  is_non_perishable: boolean;
  parent_id: string | null;
  base_canonical_id: string | null;
  sort_order: number;
};

export function validateCustomCategoryInput(
  input: CustomCategoryInput,
): ValidatedCustomCategoryInput {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) {
    throw new CustomCategoryServiceError(
      'El nombre del grupo es obligatorio.',
      400,
    );
  }
  if (name.length > 100) {
    throw new CustomCategoryServiceError(
      'El nombre del grupo no puede superar los 100 caracteres.',
      400,
    );
  }

  let description: string | null = null;
  if (typeof input.description === 'string') {
    const trimmed = input.description.trim();
    if (trimmed.length > 300) {
      throw new CustomCategoryServiceError(
        'La descripción no puede superar los 300 caracteres.',
        400,
      );
    }
    description = trimmed || null;
  }

  const rawColor =
    typeof input.colorHex === 'string' ? input.colorHex.trim() : '';
  let colorHex = DEFAULT_CATEGORY_COLOR;
  if (rawColor) {
    if (!HEX_COLOR_REGEX.test(rawColor)) {
      throw new CustomCategoryServiceError(
        'El color del grupo debe ser un código hexadecimal válido (ej. #16a34a).',
        400,
      );
    }
    colorHex = rawColor.toLowerCase();
  }

  let maxPackSize: number | null = null;
  if (
    input.maxPackSize !== undefined &&
    input.maxPackSize !== null &&
    input.maxPackSize !== ''
  ) {
    const parsed = Number(input.maxPackSize);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      throw new CustomCategoryServiceError(
        'El tamaño máximo de envase debe ser un número positivo mayor que 0.',
        400,
      );
    }
    maxPackSize = round4(parsed);
  }

  const parentId =
    typeof input.parentId === 'string' && input.parentId.trim()
      ? input.parentId.trim()
      : null;
  if (parentId && !isValidUuid(parentId)) {
    throw new CustomCategoryServiceError('El grupo padre no es válido.', 400);
  }

  const baseCanonicalId =
    typeof input.baseCanonicalId === 'string' && input.baseCanonicalId.trim()
      ? input.baseCanonicalId.trim()
      : null;
  if (baseCanonicalId && !isValidUuid(baseCanonicalId)) {
    throw new CustomCategoryServiceError(
      'El producto canónico de referencia no es válido.',
      400,
    );
  }

  const sortOrder =
    typeof input.sortOrder === 'number' && Number.isFinite(input.sortOrder)
      ? Math.trunc(input.sortOrder)
      : 0;

  return {
    name,
    description,
    color_hex: colorHex,
    is_substitute_group: input.isSubstituteGroup ?? true,
    max_pack_size: maxPackSize,
    is_non_perishable: Boolean(input.isNonPerishable),
    parent_id: parentId,
    base_canonical_id: baseCanonicalId,
    sort_order: sortOrder,
  };
}

export type CategoryItemInput = {
  qualityTier?: number;
  maxAcceptableUnitPrice?: number | string | null;
  notes?: string | null;
};

export type ValidatedCategoryItemInput = {
  quality_tier: QualityTier;
  max_acceptable_unit_price: number | null;
  notes: string | null;
};

export function validateCategoryItemInput(
  input: CategoryItemInput,
): ValidatedCategoryItemInput {
  const rawTier = input.qualityTier ?? 2;
  if (rawTier !== 1 && rawTier !== 2 && rawTier !== 3) {
    throw new CustomCategoryServiceError(
      'El nivel de calidad debe ser 1 (Favorito), 2 (Aceptable) o 3 (Solo en oferta).',
      400,
    );
  }

  let maxAcceptableUnitPrice: number | null = null;
  if (
    input.maxAcceptableUnitPrice !== undefined &&
    input.maxAcceptableUnitPrice !== null &&
    input.maxAcceptableUnitPrice !== ''
  ) {
    const parsed = Number(input.maxAcceptableUnitPrice);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      throw new CustomCategoryServiceError(
        'El precio unitario máximo aceptable debe ser un número positivo mayor que 0.',
        400,
      );
    }
    maxAcceptableUnitPrice = round4(parsed);
  }

  let notes: string | null = null;
  if (typeof input.notes === 'string') {
    const trimmed = input.notes.trim();
    if (trimmed.length > 240) {
      throw new CustomCategoryServiceError(
        'Las notas del producto no pueden superar los 240 caracteres.',
        400,
      );
    }
    notes = trimmed || null;
  }

  return {
    quality_tier: rawTier,
    max_acceptable_unit_price: maxAcceptableUnitPrice,
    notes,
  };
}

/**
 * Evalúa las reglas subjetivas y prácticas de un sustituto (Sección 5 de PLAN-FASE3.md):
 * exclusiones, tamaño máximo de envase, tope de precio unitario y regla de quality_tier = 3.
 */
export function evaluateSubstituteEligibility(params: {
  isExcluded: boolean;
  maxPackSize: number | null;
  netQuantity: number | null;
  qualityTier: QualityTier;
  maxAcceptableUnitPrice: number | null;
  currentPrice: number | null;
  currentUnitPrice: number | null;
  isRecentDrop: boolean;
  is30dLow: boolean;
}): SubstituteEligibility {
  const hasActivePrice = params.currentPrice !== null;
  const exceedsMaxPackSize =
    params.maxPackSize !== null &&
    params.netQuantity !== null &&
    params.netQuantity > params.maxPackSize;
  const exceedsMaxUnitPrice =
    params.maxAcceptableUnitPrice !== null &&
    params.currentUnitPrice !== null &&
    params.currentUnitPrice > params.maxAcceptableUnitPrice;
  const waitingForOffer =
    params.qualityTier === 3 && !params.isRecentDrop && !params.is30dLow;

  const ineligibleReasons: IneligibleReason[] = [];
  if (!hasActivePrice) {
    ineligibleReasons.push('no_price_in_zone');
  }
  if (params.isExcluded) {
    ineligibleReasons.push('excluded');
  }
  if (exceedsMaxPackSize) {
    ineligibleReasons.push('exceeds_max_pack_size');
  }
  if (exceedsMaxUnitPrice) {
    ineligibleReasons.push('exceeds_max_unit_price');
  }
  if (waitingForOffer) {
    ineligibleReasons.push('tier_3_not_on_offer');
  }

  return {
    isExcluded: params.isExcluded,
    exceedsMaxPackSize,
    exceedsMaxUnitPrice,
    waitingForOffer,
    hasActivePrice,
    isEligible: ineligibleReasons.length === 0,
    ineligibleReasons,
  };
}

const UNIT_SORT_ORDER: Record<UnitType, number> = {
  kg: 0,
  l: 1,
  ud: 2,
};

/**
 * Calcula las barras horizontales proporcionales por unidad base (`€/kg`, `€/L`, `€/ud`),
 * evitando mezclar unidades incompatibles en una misma escala visual.
 */
export function computeSubstituteBarSections(
  items: EnrichedCategoryItem[],
  options: { includeIneligible?: boolean } = {},
): {
  sections: SubstituteBarSection[];
  unpricedItems: EnrichedCategoryItem[];
} {
  const includeIneligible = options.includeIneligible ?? true;
  const byUnit = new Map<UnitType, EnrichedCategoryItem[]>();
  const unpricedItems: EnrichedCategoryItem[] = [];

  for (const item of items) {
    if (
      item.currentPrice === null ||
      item.currentUnitPrice === null ||
      !item.unitType
    ) {
      unpricedItems.push(item);
      continue;
    }
    const list = byUnit.get(item.unitType) ?? [];
    list.push(item);
    byUnit.set(item.unitType, list);
  }

  const sections: SubstituteBarSection[] = [];
  const sortedUnits = Array.from(byUnit.keys()).sort(
    (a, b) => UNIT_SORT_ORDER[a] - UNIT_SORT_ORDER[b],
  );

  for (const unitType of sortedUnits) {
    const unitItems = byUnit.get(unitType) ?? [];
    const sorted = [...unitItems].sort((a, b) => {
      const aUnit = a.currentUnitPrice ?? Number.POSITIVE_INFINITY;
      const bUnit = b.currentUnitPrice ?? Number.POSITIVE_INFINITY;
      if (aUnit !== bUnit) {
        return aUnit - bUnit;
      }
      if (a.qualityTier !== b.qualityTier) {
        return a.qualityTier - b.qualityTier;
      }
      const aPrice = a.currentPrice ?? Number.POSITIVE_INFINITY;
      const bPrice = b.currentPrice ?? Number.POSITIVE_INFINITY;
      if (aPrice !== bPrice) {
        return aPrice - bPrice;
      }
      return a.rawName.localeCompare(b.rawName, 'es');
    });

    const visibleItems = includeIneligible
      ? sorted
      : sorted.filter((i) => i.eligibility.isEligible);

    if (visibleItems.length === 0) {
      continue;
    }

    const unitPrices = visibleItems.map((i) => i.currentUnitPrice as number);
    const minUnitPrice = Math.min(...unitPrices);
    const maxUnitPrice = Math.max(...unitPrices);
    const bestEligible = visibleItems.find((i) => i.eligibility.isEligible) ?? null;
    const bestEligibleUnitPrice = bestEligible?.currentUnitPrice ?? null;
    const referenceBestPrice = bestEligibleUnitPrice ?? minUnitPrice;

    const bars: SubstituteBarEntry[] = visibleItems.map((item) => {
      const price = item.currentUnitPrice as number;
      const widthPct =
        maxUnitPrice > 0
          ? Math.max(8, Math.min(100, Math.round((price / maxUnitPrice) * 100)))
          : 100;
      const savingsVsWorstPct =
        maxUnitPrice > price && maxUnitPrice > 0
          ? round1(((maxUnitPrice - price) / maxUnitPrice) * 100)
          : 0;
      const deltaVsBestPct =
        referenceBestPrice > 0 && price > referenceBestPrice
          ? round1(((price - referenceBestPrice) / referenceBestPrice) * 100)
          : 0;

      return {
        item,
        widthPct,
        savingsVsWorstPct,
        deltaVsBestPct,
        isBestEligible:
          bestEligible !== null && item.itemId === bestEligible.itemId,
      };
    });

    sections.push({
      unitType,
      unitSuffix: formatUnitSuffix(unitType),
      minUnitPrice,
      maxUnitPrice,
      bestEligibleItemId: bestEligible?.itemId ?? null,
      bestEligibleUnitPrice,
      eligibleCount: visibleItems.filter((i) => i.eligibility.isEligible).length,
      totalCount: visibleItems.length,
      bars,
    });
  }

  return { sections, unpricedItems };
}

/**
 * Calcula las barras horizontales proporcionales en `€/100 g de proteína` unificando
 * productos medidos en `kg` y `l` que dispongan de `proteins_100g > 0` en Open Food Facts.
 */
export function computeSubstituteProteinSection(
  items: EnrichedCategoryItem[],
  options: { includeIneligible?: boolean } = {},
): {
  proteinSection: SubstituteProteinBarSection | null;
  itemsWithoutProtein: EnrichedCategoryItem[];
} {
  const includeIneligible = options.includeIneligible ?? true;
  const pricedWithProtein: Array<
    EnrichedCategoryItem & { pricePer100gProtein: number }
  > = [];
  const itemsWithoutProtein: EnrichedCategoryItem[] = [];

  for (const item of items) {
    const computedProteinPrice =
      item.pricePer100gProtein !== undefined && item.pricePer100gProtein !== null
        ? item.pricePer100gProtein
        : computePricePer100gProtein({
            unitPrice: item.currentUnitPrice,
            unitType: item.unitType,
            proteins100g: item.nutrition?.proteins100g ?? null,
          });

    if (
      item.currentPrice === null ||
      computedProteinPrice === null ||
      !Number.isFinite(computedProteinPrice) ||
      computedProteinPrice <= 0
    ) {
      itemsWithoutProtein.push(item);
      continue;
    }

    pricedWithProtein.push({
      ...item,
      pricePer100gProtein: computedProteinPrice,
    });
  }

  const sorted = [...pricedWithProtein].sort((a, b) => {
    if (a.pricePer100gProtein !== b.pricePer100gProtein) {
      return a.pricePer100gProtein - b.pricePer100gProtein;
    }
    if (a.qualityTier !== b.qualityTier) {
      return a.qualityTier - b.qualityTier;
    }
    const aPrice = a.currentPrice ?? Number.POSITIVE_INFINITY;
    const bPrice = b.currentPrice ?? Number.POSITIVE_INFINITY;
    if (aPrice !== bPrice) {
      return aPrice - bPrice;
    }
    return a.rawName.localeCompare(b.rawName, 'es');
  });

  const visibleItems = includeIneligible
    ? sorted
    : sorted.filter((i) => i.eligibility.isEligible);

  if (visibleItems.length === 0) {
    return { proteinSection: null, itemsWithoutProtein };
  }

  const prices = visibleItems.map((i) => i.pricePer100gProtein);
  const minProteinPrice = Math.min(...prices);
  const maxProteinPrice = Math.max(...prices);
  const bestEligible = visibleItems.find((i) => i.eligibility.isEligible) ?? null;
  const bestEligibleProteinPrice = bestEligible?.pricePer100gProtein ?? null;
  const referenceBestPrice = bestEligibleProteinPrice ?? minProteinPrice;

  const bars: SubstituteProteinBarEntry[] = visibleItems.map((item) => {
    const price = item.pricePer100gProtein;
    const widthPct =
      maxProteinPrice > 0
        ? Math.max(8, Math.min(100, Math.round((price / maxProteinPrice) * 100)))
        : 100;
    const savingsVsWorstPct =
      maxProteinPrice > price && maxProteinPrice > 0
        ? round1(((maxProteinPrice - price) / maxProteinPrice) * 100)
        : 0;
    const deltaVsBestPct =
      referenceBestPrice > 0 && price > referenceBestPrice
        ? round1(((price - referenceBestPrice) / referenceBestPrice) * 100)
        : 0;

    return {
      item,
      widthPct,
      savingsVsWorstPct,
      deltaVsBestPct,
      isBestEligible:
        bestEligible !== null && item.itemId === bestEligible.itemId,
    };
  });

  return {
    proteinSection: {
      unitSuffix: '€/100 g prot.',
      minProteinPrice,
      maxProteinPrice,
      bestEligibleItemId: bestEligible?.itemId ?? null,
      bestEligibleProteinPrice,
      eligibleCount: visibleItems.filter((i) => i.eligibility.isEligible).length,
      totalCount: visibleItems.length,
      bars,
    },
    itemsWithoutProtein,
  };
}

export async function resolveUserPostalCode(
  userId: string,
  explicitPostalCode: string | null | undefined,
  deps: ServiceDeps,
): Promise<string> {
  const trimmed = explicitPostalCode?.trim();
  if (trimmed && isValidPostalCode(trimmed)) {
    return trimmed;
  }

  const { data } = await deps.supabase
    .from('user_profiles')
    .select('default_postal_code')
    .eq('user_id', userId)
    .maybeSingle();

  if (data?.default_postal_code && isValidPostalCode(data.default_postal_code)) {
    return data.default_postal_code;
  }

  return DEFAULT_POSTAL_CODE;
}

/**
 * Lista los grupos personalizados del usuario con resumen de productos,
 * supermercados presentes y mejor precio unitario vigente en el CP.
 */
export async function listUserCustomCategories(
  userId: string,
  params: { postalCode?: string } = {},
  deps: ServiceDeps,
): Promise<CustomCategorySummary[]> {
  const { supabase, now = new Date() } = deps;
  const postalCode =
    params.postalCode && isValidPostalCode(params.postalCode)
      ? params.postalCode.trim()
      : DEFAULT_POSTAL_CODE;

  const [catRes, itemsRes] = await Promise.all([
    supabase
      .from('custom_categories')
      .select('*')
      .eq('user_id', userId)
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: false }),
    supabase
      .from('custom_category_items')
      .select('custom_category_id, supermarket_product_id')
      .eq('user_id', userId),
  ]);

  if (catRes.error) {
    throw new CustomCategoryServiceError(
      `Error cargando grupos: ${catRes.error.message}`,
      500,
    );
  }
  if (itemsRes.error) {
    throw new CustomCategoryServiceError(
      `Error cargando productos de grupos: ${itemsRes.error.message}`,
      500,
    );
  }

  const categories = (catRes.data ?? []) as CustomCategory[];
  if (categories.length === 0) {
    return [];
  }

  const productIdsByCategory = new Map<string, string[]>();
  const allProductIds = new Set<string>();
  for (const row of itemsRes.data ?? []) {
    const list = productIdsByCategory.get(row.custom_category_id) ?? [];
    list.push(row.supermarket_product_id);
    productIdsByCategory.set(row.custom_category_id, list);
    allProductIds.add(row.supermarket_product_id);
  }

  const productMetaById = new Map<
    string,
    { supermarket_id: string | null; unit_type: UnitType | null }
  >();
  const supermarketsById = new Map<string, { slug: string; name: string }>();
  const latestUnitPriceByProductId = new Map<string, number>();

  if (allProductIds.size > 0) {
    const productIdsList = Array.from(allProductIds);
    const nowIso = now.toISOString();

    const [productsRes, marketsRes, zonesRes] = await Promise.all([
      supabase
        .from('supermarket_products')
        .select('id, supermarket_id, unit_type')
        .in('id', productIdsList),
      supabase.from('supermarkets').select('id, slug, name'),
      supabase
        .from('store_zones')
        .select('id, supermarket_id')
        .eq('postal_code', postalCode),
    ]);

    for (const m of marketsRes.data ?? []) {
      supermarketsById.set(m.id, { slug: m.slug, name: m.name });
    }
    for (const p of productsRes.data ?? []) {
      productMetaById.set(p.id, {
        supermarket_id: p.supermarket_id,
        unit_type: p.unit_type,
      });
    }

    const zoneIds = (zonesRes.data ?? []).map((z) => z.id);
    const zoneByMarketId = new Map(
      (zonesRes.data ?? [])
        .filter((z) => z.supermarket_id)
        .map((z) => [z.supermarket_id as string, z.id]),
    );

    if (zoneIds.length > 0) {
      const { data: priceRows } = await supabase
        .from('price_records')
        .select(
          'id, supermarket_product_id, store_zone_id, price, unit_price, valid_until, source_updated_at, recorded_at',
        )
        .in('store_zone_id', zoneIds)
        .in('supermarket_product_id', productIdsList)
        .or(`valid_until.is.null,valid_until.gte.${nowIso}`)
        .order('recorded_at', { ascending: false });

      const latest = selectLatestPriceRecords(priceRows ?? [], now);
      for (const productId of productIdsList) {
        const meta = productMetaById.get(productId);
        if (!meta?.supermarket_id) {
          continue;
        }
        const zoneId = zoneByMarketId.get(meta.supermarket_id);
        if (!zoneId) {
          continue;
        }
        const rec = latest.get(`${productId}:${zoneId}`);
        const unitPrice = toFiniteNumber(rec?.unit_price);
        if (unitPrice !== null) {
          latestUnitPriceByProductId.set(productId, unitPrice);
        }
      }
    }
  }

  return categories.map((cat) => {
    const productIds = productIdsByCategory.get(cat.id) ?? [];
    const seenMarkets = new Map<string, { slug: string; name: string }>();
    let bestUnitPrice: number | null = null;
    let baseUnit: UnitType | null = null;

    for (const pid of productIds) {
      const meta = productMetaById.get(pid);
      if (meta?.supermarket_id) {
        const market = supermarketsById.get(meta.supermarket_id);
        if (market && !seenMarkets.has(market.slug)) {
          seenMarkets.set(market.slug, market);
        }
      }
      const unitPrice = latestUnitPriceByProductId.get(pid);
      if (unitPrice !== undefined) {
        if (bestUnitPrice === null || unitPrice < bestUnitPrice) {
          bestUnitPrice = unitPrice;
          baseUnit = meta?.unit_type ?? null;
        }
      }
    }

    return {
      id: cat.id,
      parentId: cat.parent_id,
      baseCanonicalId: cat.base_canonical_id,
      name: cat.name,
      description: cat.description,
      colorHex: cat.color_hex ?? DEFAULT_CATEGORY_COLOR,
      isSubstituteGroup: cat.is_substitute_group,
      maxPackSize: toFiniteNumber(cat.max_pack_size),
      isNonPerishable: cat.is_non_perishable,
      sortOrder: cat.sort_order,
      createdAt: cat.created_at,
      updatedAt: cat.updated_at,
      itemCount: productIds.length,
      productIds,
      supermarkets: Array.from(seenMarkets.values()),
      bestUnitPrice,
      baseUnit,
    };
  });
}

export async function createCustomCategory(
  userId: string,
  input: CustomCategoryInput,
  deps: ServiceDeps,
): Promise<CustomCategory> {
  const validated = validateCustomCategoryInput(input);
  const payload: CustomCategoryInsert = {
    user_id: userId,
    ...validated,
  };

  const { data, error } = await deps.supabase
    .from('custom_categories')
    .insert(payload)
    .select('*')
    .single();

  if (error || !data) {
    throw new CustomCategoryServiceError(
      `No se pudo crear el grupo: ${error?.message ?? 'respuesta vacía'}`,
      500,
    );
  }

  return data as CustomCategory;
}

export async function updateCustomCategory(
  userId: string,
  categoryId: string,
  patch: Partial<CustomCategoryInput>,
  deps: ServiceDeps,
): Promise<CustomCategory> {
  if (!isValidUuid(categoryId)) {
    throw new CustomCategoryServiceError('Identificador de grupo inválido.', 400);
  }

  const { data: existing, error: fetchError } = await deps.supabase
    .from('custom_categories')
    .select('*')
    .eq('id', categoryId)
    .eq('user_id', userId)
    .maybeSingle();

  if (fetchError) {
    throw new CustomCategoryServiceError(
      `Error consultando el grupo: ${fetchError.message}`,
      500,
    );
  }
  if (!existing) {
    throw new CustomCategoryServiceError('Grupo no encontrado.', 404);
  }

  const merged = validateCustomCategoryInput({
    name: patch.name !== undefined ? patch.name : existing.name,
    description:
      patch.description !== undefined ? patch.description : existing.description,
    colorHex:
      patch.colorHex !== undefined ? patch.colorHex : existing.color_hex,
    isSubstituteGroup:
      patch.isSubstituteGroup !== undefined
        ? patch.isSubstituteGroup
        : existing.is_substitute_group,
    maxPackSize:
      patch.maxPackSize !== undefined
        ? patch.maxPackSize
        : existing.max_pack_size,
    isNonPerishable:
      patch.isNonPerishable !== undefined
        ? patch.isNonPerishable
        : existing.is_non_perishable,
    parentId:
      patch.parentId !== undefined ? patch.parentId : existing.parent_id,
    baseCanonicalId:
      patch.baseCanonicalId !== undefined
        ? patch.baseCanonicalId
        : existing.base_canonical_id,
    sortOrder:
      patch.sortOrder !== undefined ? patch.sortOrder : existing.sort_order,
  });

  if (merged.parent_id === categoryId) {
    throw new CustomCategoryServiceError(
      'Un grupo no puede ser padre de sí mismo.',
      400,
    );
  }

  const updatePayload: CustomCategoryUpdate = {
    ...merged,
    updated_at: (deps.now ?? new Date()).toISOString(),
  };

  const { data, error } = await deps.supabase
    .from('custom_categories')
    .update(updatePayload)
    .eq('id', categoryId)
    .eq('user_id', userId)
    .select('*')
    .single();

  if (error || !data) {
    throw new CustomCategoryServiceError(
      `No se pudo actualizar el grupo: ${error?.message ?? 'respuesta vacía'}`,
      500,
    );
  }

  return data as CustomCategory;
}

export async function deleteCustomCategory(
  userId: string,
  categoryId: string,
  deps: ServiceDeps,
): Promise<void> {
  if (!isValidUuid(categoryId)) {
    throw new CustomCategoryServiceError('Identificador de grupo inválido.', 400);
  }

  const { error } = await deps.supabase
    .from('custom_categories')
    .delete()
    .eq('id', categoryId)
    .eq('user_id', userId);

  if (error) {
    throw new CustomCategoryServiceError(
      `No se pudo eliminar el grupo: ${error.message}`,
      500,
    );
  }
}

export async function upsertCategoryItem(
  userId: string,
  categoryId: string,
  input: CategoryItemInput & { productId: string },
  deps: ServiceDeps,
): Promise<CustomCategoryItem> {
  if (!isValidUuid(categoryId)) {
    throw new CustomCategoryServiceError('Identificador de grupo inválido.', 400);
  }
  if (!input.productId || !isValidUuid(input.productId)) {
    throw new CustomCategoryServiceError(
      'Identificador de producto inválido.',
      400,
    );
  }

  // Verificar explícitamente que la categoría pertenece al usuario antes de insertar
  const { data: ownedCategory, error: ownerErr } = await deps.supabase
    .from('custom_categories')
    .select('id')
    .eq('id', categoryId)
    .eq('user_id', userId)
    .maybeSingle();

  if (ownerErr) {
    throw new CustomCategoryServiceError(
      `Error verificando permisos del grupo: ${ownerErr.message}`,
      500,
    );
  }
  if (!ownedCategory) {
    throw new CustomCategoryServiceError('Grupo no encontrado.', 404);
  }

  const validated = validateCategoryItemInput(input);
  const payload: CustomCategoryItemInsert = {
    user_id: userId,
    custom_category_id: categoryId,
    supermarket_product_id: input.productId,
    ...validated,
  };

  const { data, error } = await deps.supabase
    .from('custom_category_items')
    .upsert(payload, {
      onConflict: 'custom_category_id,supermarket_product_id',
    })
    .select('*')
    .single();

  if (error || !data) {
    throw new CustomCategoryServiceError(
      `No se pudo guardar el producto en el grupo: ${error?.message ?? 'respuesta vacía'}`,
      500,
    );
  }

  return data as CustomCategoryItem;
}

export async function updateCategoryItem(
  userId: string,
  categoryId: string,
  itemId: string,
  patch: CategoryItemInput,
  deps: ServiceDeps,
): Promise<CustomCategoryItem> {
  if (!isValidUuid(categoryId) || !isValidUuid(itemId)) {
    throw new CustomCategoryServiceError('Identificadores inválidos.', 400);
  }

  const validated = validateCategoryItemInput(patch);
  const updatePayload: CustomCategoryItemUpdate = {
    ...validated,
  };

  const { data, error } = await deps.supabase
    .from('custom_category_items')
    .update(updatePayload)
    .eq('id', itemId)
    .eq('custom_category_id', categoryId)
    .eq('user_id', userId)
    .select('*')
    .maybeSingle();

  if (error) {
    throw new CustomCategoryServiceError(
      `No se pudo actualizar el producto del grupo: ${error.message}`,
      500,
    );
  }
  if (!data) {
    throw new CustomCategoryServiceError(
      'Producto no encontrado en el grupo.',
      404,
    );
  }

  return data as CustomCategoryItem;
}

export async function removeCategoryItem(
  userId: string,
  categoryId: string,
  target: { itemId?: string; productId?: string },
  deps: ServiceDeps,
): Promise<void> {
  if (!isValidUuid(categoryId)) {
    throw new CustomCategoryServiceError('Identificador de grupo inválido.', 400);
  }

  if (target.itemId) {
    if (!isValidUuid(target.itemId)) {
      throw new CustomCategoryServiceError(
        'Identificador de ítem inválido.',
        400,
      );
    }
    const { error } = await deps.supabase
      .from('custom_category_items')
      .delete()
      .eq('id', target.itemId)
      .eq('custom_category_id', categoryId)
      .eq('user_id', userId);

    if (error) {
      throw new CustomCategoryServiceError(
        `No se pudo quitar el producto del grupo: ${error.message}`,
        500,
      );
    }
    return;
  }

  if (target.productId) {
    if (!isValidUuid(target.productId)) {
      throw new CustomCategoryServiceError(
        'Identificador de producto inválido.',
        400,
      );
    }
    const { error } = await deps.supabase
      .from('custom_category_items')
      .delete()
      .eq('supermarket_product_id', target.productId)
      .eq('custom_category_id', categoryId)
      .eq('user_id', userId);

    if (error) {
      throw new CustomCategoryServiceError(
        `No se pudo quitar el producto del grupo: ${error.message}`,
        500,
      );
    }
    return;
  }

  throw new CustomCategoryServiceError(
    'Indica itemId o productId para quitar el producto del grupo.',
    400,
  );
}

/**
 * Carga el detalle completo de un grupo de sustitutos en `/grupos/[id]` con:
 * precios vigentes en el CP, tendencias vía RPC `get_product_price_trends`,
 * evaluación de elegibilidad, barras proporcionales y equivalentes sugeridos.
 */
export async function fetchCustomCategoryDetail(
  params: {
    userId: string;
    categoryId: string;
    postalCode?: string;
  },
  deps: ServiceDeps,
): Promise<CustomCategoryDetail | null> {
  const { supabase, now = new Date() } = deps;
  const { userId, categoryId } = params;

  if (!isValidUuid(categoryId)) {
    return null;
  }

  const postalCode =
    params.postalCode && isValidPostalCode(params.postalCode)
      ? params.postalCode.trim()
      : DEFAULT_POSTAL_CODE;

  const { data: category, error: catError } = await supabase
    .from('custom_categories')
    .select('*')
    .eq('id', categoryId)
    .eq('user_id', userId)
    .maybeSingle();

  if (catError) {
    throw new CustomCategoryServiceError(
      `Error cargando el grupo: ${catError.message}`,
      500,
    );
  }
  if (!category) {
    return null;
  }

  const [itemsRes, exclusionsRes, watchRes, marketsRes, zonesRes] =
    await Promise.all([
      supabase
        .from('custom_category_items')
        .select('*')
        .eq('custom_category_id', categoryId)
        .eq('user_id', userId)
        .order('created_at', { ascending: true }),
      supabase
        .from('user_product_exclusions')
        .select('supermarket_product_id')
        .eq('user_id', userId),
      supabase
        .from('price_watchlists')
        .select('supermarket_product_id')
        .eq('user_id', userId)
        .eq('is_active', true)
        .not('supermarket_product_id', 'is', null),
      supabase.from('supermarkets').select('id, slug, name'),
      supabase
        .from('store_zones')
        .select('id, supermarket_id')
        .eq('postal_code', postalCode),
    ]);

  if (itemsRes.error) {
    throw new CustomCategoryServiceError(
      `Error cargando productos del grupo: ${itemsRes.error.message}`,
      500,
    );
  }

  const rawItems = (itemsRes.data ?? []) as CustomCategoryItem[];
  const excludedIds = new Set(
    (exclusionsRes.data ?? []).map((e) => e.supermarket_product_id),
  );
  const watchedIds = new Set(
    (watchRes.data ?? [])
      .map((w) => w.supermarket_product_id)
      .filter((id): id is string => Boolean(id)),
  );
  const supermarketsById = new Map(
    (marketsRes.data ?? []).map((m) => [m.id, m]),
  );
  const zoneIds = (zonesRes.data ?? []).map((z) => z.id);
  const zoneByMarketId = new Map(
    (zonesRes.data ?? [])
      .filter((z) => z.supermarket_id)
      .map((z) => [z.supermarket_id as string, z.id]),
  );

  const productIds = rawItems.map((i) => i.supermarket_product_id);
  const maxPackSize = toFiniteNumber(category.max_pack_size);

  const enrichedItems: EnrichedCategoryItem[] = [];
  const canonicalIdsInGroup = new Set<string>();
  if (category.base_canonical_id) {
    canonicalIdsInGroup.add(category.base_canonical_id);
  }

  if (productIds.length > 0) {
    const nowIso = now.toISOString();

    const [productsRes, priceRes, trendsRes] = await Promise.all([
      supabase
        .from('supermarket_products')
        .select(
          'id, supermarket_id, ean_barcode, raw_name, brand, category_name, canonical_product_id, image_url, product_url, net_quantity, unit_type',
        )
        .in('id', productIds),
      zoneIds.length > 0
        ? supabase
            .from('price_records')
            .select(
              'id, supermarket_product_id, store_zone_id, price, unit_price, base_quantity, loyalty_price, promo_type, promo_min_units, valid_until, source_updated_at, recorded_at',
            )
            .in('store_zone_id', zoneIds)
            .in('supermarket_product_id', productIds)
            .or(`valid_until.is.null,valid_until.gte.${nowIso}`)
            .order('recorded_at', { ascending: false })
        : Promise.resolve({ data: [], error: null }),
      supabase.rpc('get_product_price_trends', {
        target_postal_code: postalCode,
        only_drops: false,
        only_shrinkflation: false,
        max_rows: 200,
        product_ids: productIds,
      }),
    ]);

    const fetchedProducts = productsRes.data ?? [];
    const productsById = new Map(fetchedProducts.map((p) => [p.id, p]));
    const latestPrices = selectLatestPriceRecords(priceRes.data ?? [], now);
    const trendByProductId = new Map<string, ProductPriceTrendRow>();
    for (const row of (trendsRes.data ?? []) as ProductPriceTrendRow[]) {
      if (!trendByProductId.has(row.supermarket_product_id)) {
        trendByProductId.set(row.supermarket_product_id, row);
      }
    }

    // Resolver nutrición por EAN directo + herencia canónica (canonical_products.ean y hermanos)
    const groupCanonicalIds = Array.from(
      new Set(
        fetchedProducts
          .map((p) => p.canonical_product_id)
          .filter((id): id is string => Boolean(id)),
      ),
    );
    const canonicalEanById = new Map<string, string | null>();
    if (groupCanonicalIds.length > 0) {
      const [canonRes, siblingEansRes] = await Promise.all([
        supabase
          .from('canonical_products')
          .select('id, ean')
          .in('id', groupCanonicalIds),
        supabase
          .from('supermarket_products')
          .select('canonical_product_id, ean_barcode')
          .in('canonical_product_id', groupCanonicalIds)
          .not('ean_barcode', 'is', null)
          .limit(200),
      ]);
      for (const c of canonRes.data ?? []) {
        canonicalEanById.set(c.id, c.ean);
      }
      for (const s of siblingEansRes.data ?? []) {
        if (
          s.canonical_product_id &&
          s.ean_barcode &&
          !canonicalEanById.get(s.canonical_product_id)
        ) {
          canonicalEanById.set(s.canonical_product_id, s.ean_barcode);
        }
      }
    }

    const nutritionByProductId = await resolveNutritionForProducts({
      products: fetchedProducts,
      canonicalEanById,
      supabase,
    });

    for (const item of rawItems) {
      const product = productsById.get(item.supermarket_product_id);
      if (!product || !product.supermarket_id) {
        continue;
      }
      const market = supermarketsById.get(product.supermarket_id);
      if (!market) {
        continue;
      }
      if (product.canonical_product_id) {
        canonicalIdsInGroup.add(product.canonical_product_id);
      }

      const zoneId = zoneByMarketId.get(product.supermarket_id);
      const latest = zoneId
        ? latestPrices.get(`${product.id}:${zoneId}`)
        : undefined;
      const trend = trendByProductId.get(product.id);

      const netQuantity = toFiniteNumber(product.net_quantity);
      const currentPrice =
        toFiniteNumber(latest?.price) ?? toFiniteNumber(trend?.current_price);
      const currentUnitPrice =
        toFiniteNumber(latest?.unit_price) ??
        toFiniteNumber(trend?.current_unit_price);
      const isRecentDrop = Boolean(trend?.is_recent_drop);
      const is30dLow = Boolean(trend?.is_30d_low);
      const isExcluded = excludedIds.has(product.id);
      const maxAcceptableUnitPrice = toFiniteNumber(
        item.max_acceptable_unit_price,
      );
      const nutrition = nutritionByProductId.get(product.id) ?? null;
      const pricePer100gProtein = computePricePer100gProtein({
        unitPrice: currentUnitPrice,
        unitType: product.unit_type,
        proteins100g: nutrition?.proteins100g ?? null,
      });

      const eligibility = evaluateSubstituteEligibility({
        isExcluded,
        maxPackSize,
        netQuantity,
        qualityTier: item.quality_tier,
        maxAcceptableUnitPrice,
        currentPrice,
        currentUnitPrice,
        isRecentDrop,
        is30dLow,
      });

      enrichedItems.push({
        itemId: item.id,
        customCategoryId: item.custom_category_id,
        productId: product.id,
        qualityTier: item.quality_tier,
        maxAcceptableUnitPrice,
        notes: item.notes,
        createdAt: item.created_at,
        rawName: product.raw_name,
        eanBarcode: product.ean_barcode,
        brand: product.brand,
        categoryName: product.category_name,
        canonicalProductId: product.canonical_product_id,
        imageUrl: product.image_url,
        productUrl: product.product_url,
        netQuantity,
        unitType: product.unit_type,
        formattedFormat: formatNetQuantity(netQuantity, product.unit_type),
        supermarket: {
          id: market.id,
          slug: market.slug,
          name: market.name,
        },
        currentPrice,
        currentUnitPrice,
        loyaltyPrice:
          toFiniteNumber(latest?.loyalty_price) ??
          toFiniteNumber(trend?.loyalty_price),
        promoType: latest?.promo_type ?? trend?.promo_type ?? 'none',
        promoMinUnits:
          toFiniteNumber(latest?.promo_min_units) ??
          toFiniteNumber(trend?.promo_min_units),
        lastUpdatedAt:
          latest?.source_updated_at ??
          latest?.recorded_at ??
          trend?.last_updated_at ??
          null,
        deltaPrevPct: toFiniteNumber(trend?.delta_prev_pct),
        minUnitPrice30d: toFiniteNumber(trend?.min_unit_price_30d),
        avgUnitPrice30d: toFiniteNumber(trend?.avg_unit_price_30d),
        isRecentDrop,
        is30dLow,
        isShrinkflation: Boolean(trend?.is_shrinkflation),
        isWatched: watchedIds.has(product.id),
        nutrition,
        pricePer100gProtein,
        eligibility,
      });
    }
  }

  // Sugerencias automáticas de equivalentes en otros supermercados por canonical_product_id
  const suggestedProducts: SuggestedSubstituteProduct[] = [];
  if (canonicalIdsInGroup.size > 0 && zoneIds.length > 0) {
    const existingSet = new Set(productIds);
    const { data: siblingRows } = await supabase
      .from('supermarket_products')
      .select(
        'id, supermarket_id, raw_name, brand, image_url, net_quantity, unit_type',
      )
      .in('canonical_product_id', Array.from(canonicalIdsInGroup))
      .limit(30);

    const candidates = (siblingRows ?? []).filter(
      (p) =>
        p.supermarket_id &&
        !existingSet.has(p.id) &&
        !excludedIds.has(p.id) &&
        zoneByMarketId.has(p.supermarket_id),
    );

    if (candidates.length > 0) {
      const candidateIds = candidates.map((c) => c.id);
      const nowIso = now.toISOString();
      const { data: candPrices } = await supabase
        .from('price_records')
        .select(
          'id, supermarket_product_id, store_zone_id, price, unit_price, valid_until, source_updated_at, recorded_at',
        )
        .in('store_zone_id', zoneIds)
        .in('supermarket_product_id', candidateIds)
        .or(`valid_until.is.null,valid_until.gte.${nowIso}`)
        .order('recorded_at', { ascending: false });

      const latestCandPrices = selectLatestPriceRecords(candPrices ?? [], now);

      for (const c of candidates) {
        if (!c.supermarket_id) {
          continue;
        }
        const market = supermarketsById.get(c.supermarket_id);
        const zoneId = zoneByMarketId.get(c.supermarket_id);
        if (!market || !zoneId) {
          continue;
        }
        const latest = latestCandPrices.get(`${c.id}:${zoneId}`);
        const netQty = toFiniteNumber(c.net_quantity);
        suggestedProducts.push({
          productId: c.id,
          rawName: c.raw_name,
          brand: c.brand,
          imageUrl: c.image_url,
          formattedFormat: formatNetQuantity(netQty, c.unit_type),
          netQuantity: netQty,
          unitType: c.unit_type,
          price: toFiniteNumber(latest?.price),
          unitPrice: toFiniteNumber(latest?.unit_price),
          supermarket: {
            slug: market.slug,
            name: market.name,
          },
        });
      }

      suggestedProducts.sort((a, b) => {
        const aUnit = a.unitPrice ?? Number.POSITIVE_INFINITY;
        const bUnit = b.unitPrice ?? Number.POSITIVE_INFINITY;
        return aUnit - bUnit;
      });
    }
  }

  const { sections: barSections, unpricedItems } = computeSubstituteBarSections(
    enrichedItems,
    { includeIneligible: true },
  );
  const { proteinSection: proteinBarSection } = computeSubstituteProteinSection(
    enrichedItems,
    { includeIneligible: true },
  );

  return {
    category: category as CustomCategory,
    postalCode,
    items: enrichedItems,
    barSections,
    proteinBarSection,
    unpricedItems,
    suggestedProducts: suggestedProducts.slice(0, 8),
  };
}

export async function listUserExclusions(
  userId: string,
  deps: ServiceDeps,
): Promise<EnrichedProductExclusion[]> {
  const { supabase } = deps;
  const { data: rows, error } = await supabase
    .from('user_product_exclusions')
    .select('*')
    .eq('user_id', userId)
    .order('created_at', { ascending: false });

  if (error) {
    throw new CustomCategoryServiceError(
      `Error cargando productos descartados: ${error.message}`,
      500,
    );
  }

  const exclusions = (rows ?? []) as UserProductExclusion[];
  if (exclusions.length === 0) {
    return [];
  }

  const productIds = exclusions.map((e) => e.supermarket_product_id);
  const [productsRes, marketsRes] = await Promise.all([
    supabase
      .from('supermarket_products')
      .select(
        'id, supermarket_id, raw_name, brand, image_url, net_quantity, unit_type',
      )
      .in('id', productIds),
    supabase.from('supermarkets').select('id, slug, name'),
  ]);

  const productsById = new Map((productsRes.data ?? []).map((p) => [p.id, p]));
  const marketsById = new Map((marketsRes.data ?? []).map((m) => [m.id, m]));

  const result: EnrichedProductExclusion[] = [];
  for (const row of exclusions) {
    const product = productsById.get(row.supermarket_product_id);
    if (!product || !product.supermarket_id) {
      continue;
    }
    const market = marketsById.get(product.supermarket_id);
    if (!market) {
      continue;
    }
    result.push({
      id: row.id,
      productId: product.id,
      reason: row.reason,
      createdAt: row.created_at,
      rawName: product.raw_name,
      brand: product.brand,
      imageUrl: product.image_url,
      formattedFormat: formatNetQuantity(
        toFiniteNumber(product.net_quantity),
        product.unit_type,
      ),
      supermarket: {
        slug: market.slug,
        name: market.name,
      },
    });
  }

  return result;
}

export async function excludeProduct(
  userId: string,
  input: { productId: string; reason?: string | null },
  deps: ServiceDeps,
): Promise<UserProductExclusion> {
  if (!input.productId || !isValidUuid(input.productId)) {
    throw new CustomCategoryServiceError(
      'Identificador de producto inválido.',
      400,
    );
  }

  const reason =
    typeof input.reason === 'string' && input.reason.trim()
      ? input.reason.trim().slice(0, 200)
      : null;

  const { data, error } = await deps.supabase
    .from('user_product_exclusions')
    .upsert(
      {
        user_id: userId,
        supermarket_product_id: input.productId,
        reason,
      },
      { onConflict: 'user_id,supermarket_product_id' },
    )
    .select('*')
    .single();

  if (error || !data) {
    throw new CustomCategoryServiceError(
      `No se pudo descartar el producto: ${error?.message ?? 'respuesta vacía'}`,
      500,
    );
  }

  return data as UserProductExclusion;
}

export async function restoreExcludedProduct(
  userId: string,
  productId: string,
  deps: ServiceDeps,
): Promise<void> {
  if (!productId || !isValidUuid(productId)) {
    throw new CustomCategoryServiceError(
      'Identificador de producto inválido.',
      400,
    );
  }

  const { error } = await deps.supabase
    .from('user_product_exclusions')
    .delete()
    .eq('user_id', userId)
    .eq('supermarket_product_id', productId);

  if (error) {
    throw new CustomCategoryServiceError(
      `No se pudo restaurar el producto: ${error.message}`,
      500,
    );
  }
}

/**
 * Activa o actualiza el seguimiento de precio sobre un producto concreto en `price_watchlists`.
 * Nota: `price_watchlists` no tiene restricción UNIQUE(user_id, supermarket_product_id),
 * por lo que primero consulta la fila existente y hace UPDATE o INSERT según corresponda.
 */
export async function upsertProductWatchlist(
  userId: string,
  input: {
    productId: string;
    targetUnitPrice?: number | string | null;
    minDropPercent?: number | string | null;
  },
  deps: ServiceDeps,
): Promise<PriceWatchlist> {
  if (!input.productId || !isValidUuid(input.productId)) {
    throw new CustomCategoryServiceError(
      'Identificador de producto inválido.',
      400,
    );
  }

  let targetUnitPrice: number | null = null;
  if (
    input.targetUnitPrice !== undefined &&
    input.targetUnitPrice !== null &&
    input.targetUnitPrice !== ''
  ) {
    const parsed = Number(input.targetUnitPrice);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      throw new CustomCategoryServiceError(
        'El precio objetivo debe ser un número positivo mayor que 0.',
        400,
      );
    }
    targetUnitPrice = round4(parsed);
  }

  let minDropPercent = 5;
  if (
    input.minDropPercent !== undefined &&
    input.minDropPercent !== null &&
    input.minDropPercent !== ''
  ) {
    const parsed = Number(input.minDropPercent);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
      throw new CustomCategoryServiceError(
        'El porcentaje mínimo de bajada debe estar entre 0 y 100.',
        400,
      );
    }
    minDropPercent = Math.round(parsed * 100) / 100;
  }

  const { data: existingRows, error: findError } = await deps.supabase
    .from('price_watchlists')
    .select('id')
    .eq('user_id', userId)
    .eq('supermarket_product_id', input.productId)
    .order('created_at', { ascending: false })
    .limit(1);

  if (findError) {
    throw new CustomCategoryServiceError(
      `Error consultando el seguimiento de precio: ${findError.message}`,
      500,
    );
  }

  const existingId = existingRows?.[0]?.id;
  if (existingId) {
    const { data, error } = await deps.supabase
      .from('price_watchlists')
      .update({
        is_active: true,
        target_unit_price: targetUnitPrice,
        min_drop_percent: minDropPercent,
      })
      .eq('id', existingId)
      .eq('user_id', userId)
      .select('*')
      .single();

    if (error || !data) {
      throw new CustomCategoryServiceError(
        `No se pudo actualizar el seguimiento de precio: ${error?.message ?? 'respuesta vacía'}`,
        500,
      );
    }

    return data as PriceWatchlist;
  }

  const { data, error } = await deps.supabase
    .from('price_watchlists')
    .insert({
      user_id: userId,
      supermarket_product_id: input.productId,
      custom_category_id: null,
      target_unit_price: targetUnitPrice,
      min_drop_percent: minDropPercent,
      is_active: true,
    })
    .select('*')
    .single();

  if (error || !data) {
    throw new CustomCategoryServiceError(
      `No se pudo activar el seguimiento de precio: ${error?.message ?? 'respuesta vacía'}`,
      500,
    );
  }

  return data as PriceWatchlist;
}

export async function removeProductWatchlist(
  userId: string,
  productId: string,
  deps: ServiceDeps,
): Promise<void> {
  if (!productId || !isValidUuid(productId)) {
    throw new CustomCategoryServiceError(
      'Identificador de producto inválido.',
      400,
    );
  }

  const { error } = await deps.supabase
    .from('price_watchlists')
    .delete()
    .eq('user_id', userId)
    .eq('supermarket_product_id', productId);

  if (error) {
    throw new CustomCategoryServiceError(
      `No se pudo dejar de seguir el producto: ${error.message}`,
      500,
    );
  }
}

/**
 * Carga ligera del contexto personal del usuario para hidratar las acciones rápidas
 * de `PriceComparator.tsx` en `/` cuando existe sesión activa.
 */
export async function fetchUserComparatorContext(
  userId: string,
  deps: ServiceDeps,
): Promise<UserComparatorContext> {
  const { supabase } = deps;
  const [profileRes, groupsRes, itemsRes, watchRes, exclRes] =
    await Promise.all([
      supabase
        .from('user_profiles')
        .select('default_postal_code')
        .eq('user_id', userId)
        .maybeSingle(),
      supabase
        .from('custom_categories')
        .select('id, name, color_hex, max_pack_size, is_non_perishable')
        .eq('user_id', userId)
        .order('sort_order', { ascending: true })
        .order('created_at', { ascending: false }),
      supabase
        .from('custom_category_items')
        .select('custom_category_id, supermarket_product_id')
        .eq('user_id', userId),
      supabase
        .from('price_watchlists')
        .select('supermarket_product_id')
        .eq('user_id', userId)
        .eq('is_active', true)
        .not('supermarket_product_id', 'is', null),
      supabase
        .from('user_product_exclusions')
        .select('supermarket_product_id')
        .eq('user_id', userId),
    ]);

  const productIdsByGroup = new Map<string, string[]>();
  for (const row of itemsRes.data ?? []) {
    const list = productIdsByGroup.get(row.custom_category_id) ?? [];
    list.push(row.supermarket_product_id);
    productIdsByGroup.set(row.custom_category_id, list);
  }

  const defaultPostalCode =
    profileRes.data?.default_postal_code &&
    isValidPostalCode(profileRes.data.default_postal_code)
      ? profileRes.data.default_postal_code
      : DEFAULT_POSTAL_CODE;

  return {
    defaultPostalCode,
    groups: (groupsRes.data ?? []).map((g) => ({
      id: g.id,
      name: g.name,
      colorHex: g.color_hex ?? DEFAULT_CATEGORY_COLOR,
      maxPackSize: toFiniteNumber(g.max_pack_size),
      isNonPerishable: g.is_non_perishable,
      productIds: productIdsByGroup.get(g.id) ?? [],
    })),
    watchedProductIds: Array.from(
      new Set(
        (watchRes.data ?? [])
          .map((w) => w.supermarket_product_id)
          .filter((id): id is string => Boolean(id)),
      ),
    ),
    excludedProductIds: Array.from(
      new Set((exclRes.data ?? []).map((e) => e.supermarket_product_id)),
    ),
  };
}
