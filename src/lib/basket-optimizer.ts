import {
  evaluateSubstituteEligibility,
  formatUnitSuffix,
  isValidUuid,
  resolveUserPostalCode,
  type ServiceDeps,
} from '@/lib/custom-categories-service';
import {
  buildCollaboratorsFromRows,
  canRoleEditList,
  resolveEffectiveListRole,
  type CollaborationServiceDeps,
  type ShoppingListCollaborator,
} from '@/lib/list-collaboration-service';
import {
  DEFAULT_POSTAL_CODE,
  formatNetQuantity,
  isValidPostalCode,
  selectLatestPriceRecords,
} from '@/lib/search-service';
import {
  buildShoppingListSectionTree,
  ShoppingListServiceError,
  type EnrichedShoppingListItem,
  type ShoppingListItemKind,
  type SupermarketRef,
} from '@/lib/shopping-lists-service';
import type {
  CustomCategory,
  CustomCategoryItem,
  ExpenseScope,
  ProductPriceTrendRow,
  PromoType,
  QualityTier,
  QuantityUnit,
  ShoppingList,
  ShoppingListItem,
  ShoppingListMember,
  ShoppingListRole,
  ShoppingListSection,
  UnitType,
  UserProfile,
} from '@/lib/supabase';

export { formatUnitSuffix, isValidUuid, resolveUserPostalCode };

export const FAVORITE_TIER1_BIAS_PCT = 0.03;
export const DEFAULT_MIN_SPLIT_SAVINGS_EUR = 5.0;
export const DEFAULT_MAX_STORES_PER_TRIP = 2;

export type LoyaltyCardOption = {
  code: string;
  label: string;
  supermarketSlug: string;
};

export const LOYALTY_CARD_OPTIONS: readonly LoyaltyCardOption[] = [
  { code: 'club_dia', label: 'Club Dia', supermarketSlug: 'dia' },
  { code: 'mundo_consum', label: 'Mundo Consum', supermarketSlug: 'consum' },
  {
    code: 'club_carrefour',
    label: 'El Club Carrefour',
    supermarketSlug: 'carrefour',
  },
  { code: 'tarjeta_bm', label: 'Cuenta BM', supermarketSlug: 'bm' },
  { code: 'club_alcampo', label: 'Club Alcampo', supermarketSlug: 'alcampo' },
  {
    code: 'tarjeta_eci',
    label: 'Tarjeta El Corte Inglés',
    supermarketSlug: 'eci',
  },
  {
    code: 'lidl_plus',
    label: 'Lidl Plus',
    supermarketSlug: 'lidl',
  },
] as const;

export const PROMO_TYPE_META: Record<
  PromoType,
  { label: string; shortLabel: string; defaultMinUnits: number }
> = {
  none: { label: 'Sin promoción', shortLabel: '', defaultMinUnits: 1 },
  '3x2': { label: 'Promoción 3×2', shortLabel: '3×2', defaultMinUnits: 3 },
  '2nd_50_pct': {
    label: '2ª unidad al -50 %',
    shortLabel: '2ª al -50 %',
    defaultMinUnits: 2,
  },
  '2nd_70_pct': {
    label: '2ª unidad al -70 %',
    shortLabel: '2ª al -70 %',
    defaultMinUnits: 2,
  },
  pack_discount: {
    label: 'Oferta directa',
    shortLabel: 'Oferta',
    defaultMinUnits: 1,
  },
};

export type OptimizerPreferences = {
  loyaltyCards: string[];
  minSplitSavingsEur: number;
  maxStoresPerTrip: number;
  preferredSupermarketIds: string[];
  preferFavoritesBias: boolean;
};

export type OptimizerPreferencesInput = {
  loyaltyCards?: string[];
  minSplitSavingsEur?: number | string;
  maxStoresPerTrip?: number | string;
  preferredSupermarketIds?: string[];
};

export type ValidatedOptimizerPreferences = {
  loyalty_cards: string[];
  min_split_savings_eur: number;
  max_stores_per_trip: number;
  preferred_supermarket_ids: string[];
};

export type OptimizerCandidateInput = {
  productId: string;
  rawName: string;
  brand: string | null;
  imageUrl: string | null;
  productUrl: string | null;
  netQuantity: number | null;
  unitType: UnitType | null;
  qualityTier: QualityTier | null;
  maxAcceptableUnitPrice: number | null;
  currentPrice: number | null;
  currentUnitPrice: number | null;
  loyaltyPrice: number | null;
  promoType: PromoType | string | null;
  promoMinUnits: number | null;
  validUntil: string | null;
  isRecentDrop: boolean;
  is30dLow: boolean;
  isShrinkflation: boolean;
  supermarket: SupermarketRef;
};

export type OptimizerListItemInput = {
  itemId: string;
  userId: string;
  kind: ShoppingListItemKind;
  displayName: string;
  sectionBreadcrumb: string | null;
  quantity: number;
  quantityUnit: QuantityUnit;
  lockedSupermarketId: string | null;
  expenseScope: ExpenseScope;
  assignedToUserId: string | null;
  isChecked: boolean;
  maxPackSize: number | null;
  customCategoryId: string | null;
  supermarketProductId: string | null;
  notes: string | null;
  candidates: OptimizerCandidateInput[];
};

export type BasketOptimizerInput = {
  items: OptimizerListItemInput[];
  supermarkets: SupermarketRef[];
  excludedProductIds: ReadonlySet<string>;
  loyaltyCards: readonly string[];
  minSplitSavingsEur?: number;
  maxStoresPerTrip?: number;
  preferredSupermarketIds?: readonly string[];
  preferFavoritesBias?: boolean;
};

export type EffectiveLinePricing = {
  packs: number;
  regularLineTotal: number;
  effectiveLineTotal: number;
  regularUnitPrice: number | null;
  effectiveUnitPrice: number | null;
  lineSavings: number;
  appliedLoyaltyCard: boolean;
  appliedPromo: boolean;
  appliedPromoType: PromoType;
  promoLabel: string | null;
};

export type OptimizedItemAllocation = {
  itemId: string;
  displayName: string;
  kind: ShoppingListItemKind;
  sectionBreadcrumb: string | null;
  quantity: number;
  quantityUnit: QuantityUnit;
  expenseScope: ExpenseScope;
  assignedToUserId: string;
  lockedSupermarketId: string | null;
  supermarket: SupermarketRef;
  productId: string;
  rawName: string;
  brand: string | null;
  imageUrl: string | null;
  productUrl: string | null;
  formattedFormat: string;
  netQuantity: number | null;
  unitType: UnitType | null;
  qualityTier: QualityTier | null;
  packs: number;
  regularPackPrice: number;
  regularLineTotal: number;
  effectiveLineTotal: number;
  regularUnitPrice: number | null;
  effectiveUnitPrice: number | null;
  lineSavings: number;
  appliedLoyaltyCard: boolean;
  loyaltyPrice: number | null;
  appliedPromo: boolean;
  appliedPromoType: PromoType;
  promoLabel: string | null;
  isRecentDrop: boolean;
  is30dLow: boolean;
  estimatedWeightKg: number;
  selectionScore: number;
};

export type MissingOptimizationItem = {
  itemId: string;
  displayName: string;
  kind: ShoppingListItemKind;
  reason: 'no_eligible_candidate' | 'locked_store_unavailable' | 'not_in_store';
  lockedSupermarketId: string | null;
};

export type UnpricedLabelItem = {
  itemId: string;
  displayName: string;
  sectionBreadcrumb: string | null;
  quantity: number;
  quantityUnit: QuantityUnit;
  expenseScope: ExpenseScope;
  notes: string | null;
};

export type StoreBasketAllocation = {
  supermarket: SupermarketRef;
  items: OptimizedItemAllocation[];
  itemCount: number;
  subtotal: number;
  regularSubtotal: number;
  promoAndLoyaltySavings: number;
  estimatedWeightKg: number;
  sharedSubtotal: number;
  personalSubtotal: number;
};

export type SingleStoreOption = {
  supermarket: SupermarketRef;
  coveredCount: number;
  totalOptimizableCount: number;
  coverageRatio: number;
  coveragePct: number;
  missingItems: MissingOptimizationItem[];
  totalPrice: number;
  regularTotalPrice: number;
  promoAndLoyaltySavings: number;
  estimatedWeightKg: number;
  sharedTotal: number;
  personalTotal: number;
  personalTotalsByUser: Record<string, number>;
  allocations: OptimizedItemAllocation[];
};

export type MultiStorePlan = {
  storeCount: number;
  stores: StoreBasketAllocation[];
  allocations: OptimizedItemAllocation[];
  coveredCount: number;
  totalOptimizableCount: number;
  coverageRatio: number;
  coveragePct: number;
  missingItems: MissingOptimizationItem[];
  totalPrice: number;
  regularTotalPrice: number;
  promoAndLoyaltySavings: number;
  savingsVsBestSingleEur: number;
  estimatedWeightKg: number;
  sharedTotal: number;
  personalTotal: number;
  personalTotalsByUser: Record<string, number>;
};

export type HybridRecommendationType =
  | 'single_store'
  | 'single_store_below_threshold'
  | 'split_worth_it'
  | 'split_for_coverage';

export type RecommendedHybridPlan = MultiStorePlan & {
  worthSplitting: boolean;
  recommendationType: HybridRecommendationType;
  savingsVsSingleStoreEur: number;
  explanation: string;
};

export type OptimizationResult = {
  totalActiveItemsCount: number;
  totalOptimizableCount: number;
  unpricedLabelItems: UnpricedLabelItem[];
  singleStoreOptions: SingleStoreOption[];
  optimalSplit: MultiStorePlan;
  recommendedHybrid: RecommendedHybridPlan;
  appliedPreferences: OptimizerPreferences;
};

export type OptimizerListItemMeta = {
  itemId: string;
  displayName: string;
  kind: ShoppingListItemKind;
  quantity: number;
  quantityUnit: QuantityUnit;
  sectionBreadcrumb: string | null;
  lockedSupermarketId: string | null;
  expenseScope: ExpenseScope;
  assignedToUserId: string | null;
  availableSupermarketIds: string[];
};

export type BasketOptimizationPageData = {
  list: ShoppingList;
  currentUserId: string;
  isOwner: boolean;
  currentUserRole: ShoppingListRole;
  canEdit: boolean;
  collaborators: ShoppingListCollaborator[];
  postalCode: string;
  availableSupermarkets: SupermarketRef[];
  savedPreferences: OptimizerPreferences;
  itemsMeta: OptimizerListItemMeta[];
  optimization: OptimizationResult;
};

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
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

function formatEurEs(value: number): string {
  return new Intl.NumberFormat('es-ES', {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

/**
 * Normaliza el tipo de promoción a uno de los valores permitidos por el esquema.
 */
export function normalizePromoType(
  promoType: PromoType | string | null | undefined,
): PromoType {
  switch (promoType?.trim().toLowerCase()) {
    case '3x2':
      return '3x2';
    case '2nd_50_pct':
      return '2nd_50_pct';
    case '2nd_70_pct':
      return '2nd_70_pct';
    case 'pack_discount':
      return 'pack_discount';
    default:
      return 'none';
  }
}

/**
 * Comprueba si el usuario dispone de tarjeta de fidelidad para el supermercado indicado.
 * Acepta códigos estándar (`club_dia`, `mundo_consum`, `tarjeta_bm`, `club_carrefour`,
 * `el_club_carrefour`) así como el slug directo (`dia`, `consum`, etc.).
 */
export function hasLoyaltyCardForSupermarket(
  loyaltyCards: readonly string[],
  supermarketSlug: string,
): boolean {
  const slug = supermarketSlug.trim().toLowerCase();
  if (!slug || loyaltyCards.length === 0) {
    return false;
  }

  for (const rawCard of loyaltyCards) {
    const card = rawCard.trim().toLowerCase();
    if (!card) {
      continue;
    }
    if (
      card === slug ||
      card.endsWith(`_${slug}`) ||
      card.startsWith(`${slug}_`)
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Calcula packs necesarios, coste total efectivo y precio unitario efectivo
 * aplicando tarjeta club (`loyalty_price`) y promociones por volumen
 * (`3x2`, `2nd_50_pct`, `2nd_70_pct`, `pack_discount`).
 */
export function computeEffectiveLinePricing(params: {
  quantity: number;
  quantityUnit: QuantityUnit;
  regularPrice: number;
  regularUnitPrice: number | null;
  netQuantity: number | null;
  unitType: UnitType | null;
  loyaltyPrice: number | null;
  promoType: PromoType | string | null;
  promoMinUnits: number | null;
  hasLoyaltyCard: boolean;
}): EffectiveLinePricing {
  const {
    quantity,
    quantityUnit,
    regularPrice,
    regularUnitPrice,
    netQuantity,
    unitType,
    loyaltyPrice,
    promoMinUnits,
    hasLoyaltyCard,
  } = params;

  let packs: number;
  if (
    (quantityUnit === 'kg' || quantityUnit === 'l') &&
    unitType === quantityUnit &&
    netQuantity !== null &&
    netQuantity > 0
  ) {
    packs = Math.max(1, Math.ceil(quantity / netQuantity - 1e-9));
  } else {
    packs = Math.max(1, Math.ceil(quantity - 1e-9));
  }

  const regularLineTotal = round2(packs * regularPrice);

  const appliedLoyaltyCard =
    hasLoyaltyCard &&
    loyaltyPrice !== null &&
    Number.isFinite(loyaltyPrice) &&
    loyaltyPrice > 0 &&
    loyaltyPrice < regularPrice;

  const basePackPrice = appliedLoyaltyCard ? loyaltyPrice : regularPrice;
  const normalizedPromo = normalizePromoType(params.promoType);
  const meta = PROMO_TYPE_META[normalizedPromo];
  const requiredMinUnits = Math.max(
    meta.defaultMinUnits,
    promoMinUnits !== null && Number.isInteger(promoMinUnits) && promoMinUnits >= 1
      ? promoMinUnits
      : meta.defaultMinUnits,
  );

  let effectiveLineTotal = round2(packs * basePackPrice);
  let appliedPromo = false;

  if (normalizedPromo !== 'none' && packs >= requiredMinUnits) {
    if (normalizedPromo === '3x2') {
      const freePacks = Math.floor(packs / 3);
      if (freePacks > 0) {
        effectiveLineTotal = round2((packs - freePacks) * basePackPrice);
        appliedPromo = true;
      }
    } else if (normalizedPromo === '2nd_50_pct') {
      const discountedPairs = Math.floor(packs / 2);
      if (discountedPairs > 0) {
        const fullUnits = packs - discountedPairs;
        effectiveLineTotal = round2(
          fullUnits * basePackPrice + discountedPairs * basePackPrice * 0.5,
        );
        appliedPromo = true;
      }
    } else if (normalizedPromo === '2nd_70_pct') {
      const discountedPairs = Math.floor(packs / 2);
      if (discountedPairs > 0) {
        const fullUnits = packs - discountedPairs;
        effectiveLineTotal = round2(
          fullUnits * basePackPrice + discountedPairs * basePackPrice * 0.3,
        );
        appliedPromo = true;
      }
    } else if (normalizedPromo === 'pack_discount') {
      effectiveLineTotal = round2(packs * basePackPrice);
      appliedPromo = true;
    }
  }

  let effectiveUnitPrice: number | null = regularUnitPrice;
  if (netQuantity !== null && netQuantity > 0) {
    effectiveUnitPrice = round4(effectiveLineTotal / (packs * netQuantity));
  } else if (regularUnitPrice !== null && regularLineTotal > 0) {
    effectiveUnitPrice = round4(
      regularUnitPrice * (effectiveLineTotal / regularLineTotal),
    );
  }

  return {
    packs,
    regularLineTotal,
    effectiveLineTotal,
    regularUnitPrice,
    effectiveUnitPrice,
    lineSavings: round2(Math.max(0, regularLineTotal - effectiveLineTotal)),
    appliedLoyaltyCard,
    appliedPromo,
    appliedPromoType: appliedPromo ? normalizedPromo : 'none',
    promoLabel: appliedPromo ? meta.shortLabel : null,
  };
}

/**
 * Estima el peso en kg de una línea de cesta tratando `1 L ≈ 1 kg`.
 * Las unidades contables (`ud`) sin peso/volumen no inflan artificialmente el peso.
 */
export function computeEstimatedWeightKg(params: {
  packs: number | null;
  netQuantity: number | null;
  unitType: UnitType | null;
  quantity: number;
  quantityUnit: QuantityUnit;
}): number {
  const { packs, netQuantity, unitType, quantity, quantityUnit } = params;

  if (unitType === 'kg' || unitType === 'l') {
    if (netQuantity !== null && netQuantity > 0 && packs !== null && packs > 0) {
      return round2(packs * netQuantity);
    }
    if (quantityUnit === 'kg' || quantityUnit === 'l') {
      return round2(Math.max(0, quantity));
    }
    return 0;
  }

  if (quantityUnit === 'kg' || quantityUnit === 'l') {
    return round2(Math.max(0, quantity));
  }

  return 0;
}

type EvaluatedCandidate = OptimizedItemAllocation;

function compareEvaluatedCandidates(
  a: EvaluatedCandidate,
  b: EvaluatedCandidate,
): number {
  if (a.selectionScore !== b.selectionScore) {
    return a.selectionScore - b.selectionScore;
  }
  if (a.effectiveLineTotal !== b.effectiveLineTotal) {
    return a.effectiveLineTotal - b.effectiveLineTotal;
  }
  const aUnit = a.effectiveUnitPrice ?? Number.POSITIVE_INFINITY;
  const bUnit = b.effectiveUnitPrice ?? Number.POSITIVE_INFINITY;
  if (aUnit !== bUnit) {
    return aUnit - bUnit;
  }
  const aTier = a.qualityTier ?? 2;
  const bTier = b.qualityTier ?? 2;
  if (aTier !== bTier) {
    return aTier - bTier;
  }
  return a.productId.localeCompare(b.productId);
}

function summarizeExpenses(allocations: readonly OptimizedItemAllocation[]): {
  totalPrice: number;
  regularTotalPrice: number;
  promoAndLoyaltySavings: number;
  estimatedWeightKg: number;
  sharedTotal: number;
  personalTotal: number;
  personalTotalsByUser: Record<string, number>;
} {
  let totalPrice = 0;
  let regularTotalPrice = 0;
  let estimatedWeightKg = 0;
  let sharedTotal = 0;
  let personalTotal = 0;
  const personalMap = new Map<string, number>();

  for (const alloc of allocations) {
    totalPrice += alloc.effectiveLineTotal;
    regularTotalPrice += alloc.regularLineTotal;
    estimatedWeightKg += alloc.estimatedWeightKg;

    if (alloc.expenseScope === 'personal') {
      personalTotal += alloc.effectiveLineTotal;
      personalMap.set(
        alloc.assignedToUserId,
        round2((personalMap.get(alloc.assignedToUserId) ?? 0) + alloc.effectiveLineTotal),
      );
    } else {
      sharedTotal += alloc.effectiveLineTotal;
    }
  }

  const personalTotalsByUser: Record<string, number> = {};
  for (const [uid, amount] of Array.from(personalMap.entries()).sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    personalTotalsByUser[uid] = round2(amount);
  }

  const roundedTotal = round2(totalPrice);
  const roundedRegular = round2(regularTotalPrice);

  return {
    totalPrice: roundedTotal,
    regularTotalPrice: roundedRegular,
    promoAndLoyaltySavings: round2(Math.max(0, roundedRegular - roundedTotal)),
    estimatedWeightKg: round2(estimatedWeightKg),
    sharedTotal: round2(sharedTotal),
    personalTotal: round2(personalTotal),
    personalTotalsByUser,
  };
}

function buildMultiStorePlan(params: {
  allocations: OptimizedItemAllocation[];
  missingItems: MissingOptimizationItem[];
  totalOptimizableCount: number;
  savingsVsBestSingleEur: number;
}): MultiStorePlan {
  const {
    allocations,
    missingItems,
    totalOptimizableCount,
    savingsVsBestSingleEur,
  } = params;

  const byStore = new Map<
    string,
    { supermarket: SupermarketRef; items: OptimizedItemAllocation[] }
  >();

  for (const alloc of allocations) {
    const bucket = byStore.get(alloc.supermarket.id) ?? {
      supermarket: alloc.supermarket,
      items: [],
    };
    bucket.items.push(alloc);
    byStore.set(alloc.supermarket.id, bucket);
  }

  const stores: StoreBasketAllocation[] = Array.from(byStore.values())
    .map((bucket) => {
      const sortedItems = [...bucket.items].sort((a, b) => {
        const aSec = a.sectionBreadcrumb ?? '\uffff';
        const bSec = b.sectionBreadcrumb ?? '\uffff';
        if (aSec !== bSec) {
          return aSec.localeCompare(bSec, 'es');
        }
        return a.displayName.localeCompare(b.displayName, 'es');
      });
      const stats = summarizeExpenses(sortedItems);
      return {
        supermarket: bucket.supermarket,
        items: sortedItems,
        itemCount: sortedItems.length,
        subtotal: stats.totalPrice,
        regularSubtotal: stats.regularTotalPrice,
        promoAndLoyaltySavings: stats.promoAndLoyaltySavings,
        estimatedWeightKg: stats.estimatedWeightKg,
        sharedSubtotal: stats.sharedTotal,
        personalSubtotal: stats.personalTotal,
      };
    })
    .sort((a, b) => {
      if (b.itemCount !== a.itemCount) {
        return b.itemCount - a.itemCount;
      }
      if (b.subtotal !== a.subtotal) {
        return b.subtotal - a.subtotal;
      }
      return a.supermarket.name.localeCompare(b.supermarket.name, 'es');
    });

  const totals = summarizeExpenses(allocations);
  const coveredCount = allocations.length;
  const coverageRatio =
    totalOptimizableCount > 0
      ? round4(coveredCount / totalOptimizableCount)
      : 1;

  return {
    storeCount: stores.length,
    stores,
    allocations,
    coveredCount,
    totalOptimizableCount,
    coverageRatio,
    coveragePct: round1(coverageRatio * 100),
    missingItems,
    totalPrice: totals.totalPrice,
    regularTotalPrice: totals.regularTotalPrice,
    promoAndLoyaltySavings: totals.promoAndLoyaltySavings,
    savingsVsBestSingleEur: round2(Math.max(0, savingsVsBestSingleEur)),
    estimatedWeightKg: totals.estimatedWeightKg,
    sharedTotal: totals.sharedTotal,
    personalTotal: totals.personalTotal,
    personalTotalsByUser: totals.personalTotalsByUser,
  };
}

function generateStoreSubsets(
  storeIds: string[],
  maxSize: number,
  requiredIds: ReadonlySet<string>,
): string[][] {
  const requiredList = storeIds.filter((id) => requiredIds.has(id));
  const optionalList = storeIds.filter((id) => !requiredIds.has(id));

  if (requiredList.length >= maxSize) {
    return [requiredList];
  }

  const results: string[][] = [];
  if (requiredList.length > 0) {
    results.push([...requiredList]);
  }

  const remainingSlots = maxSize - requiredList.length;

  function backtrack(startIdx: number, current: string[]) {
    if (current.length > 0) {
      results.push([...requiredList, ...current]);
    }
    if (current.length === remainingSlots) {
      return;
    }
    for (let i = startIdx; i < optionalList.length; i += 1) {
      current.push(optionalList[i]);
      backtrack(i + 1, current);
      current.pop();
    }
  }

  backtrack(0, []);

  // Si no hay tiendas requeridas ni opcionales
  if (results.length === 0 && storeIds.length === 0) {
    return [[]];
  }

  return results;
}

/**
 * Motor determinista de optimización de cesta (Sección 5 de PLAN-FASE3.md).
 * Evalúa exclusiones, `max_pack_size`, `quality_tier = 3`, `max_acceptable_unit_price`
 * sobre el precio unitario efectivo, promociones (`3x2`, `2nd_50_pct`, `2nd_70_pct`),
 * tarjetas club (`loyalty_cards`), peso estimado (`1 L ≈ 1 kg`), división Común/Personal
 * y devuelve los 3 escenarios (`singleStoreOptions`, `optimalSplit`, `recommendedHybrid`).
 */
export function optimizeShoppingBasket(
  input: BasketOptimizerInput,
): OptimizationResult {
  const minSplitSavingsEur = Math.max(
    0,
    round2(input.minSplitSavingsEur ?? DEFAULT_MIN_SPLIT_SAVINGS_EUR),
  );
  const maxStoresPerTrip = Math.min(
    5,
    Math.max(1, Math.trunc(input.maxStoresPerTrip ?? DEFAULT_MAX_STORES_PER_TRIP)),
  );
  const preferFavoritesBias = input.preferFavoritesBias ?? true;
  const preferredSet = new Set(input.preferredSupermarketIds ?? []);
  const loyaltyCards = Array.from(
    new Set(
      input.loyaltyCards
        .map((c) => c.trim().toLowerCase())
        .filter(Boolean),
    ),
  );

  const activeItems = input.items.filter((item) => !item.isChecked);
  const unpricedLabelItems: UnpricedLabelItem[] = [];
  const optimizableItems: OptimizerListItemInput[] = [];

  for (const item of activeItems) {
    if (item.kind === 'label') {
      unpricedLabelItems.push({
        itemId: item.itemId,
        displayName: item.displayName,
        sectionBreadcrumb: item.sectionBreadcrumb,
        quantity: item.quantity,
        quantityUnit: item.quantityUnit,
        expenseScope: item.expenseScope,
        notes: item.notes,
      });
    } else {
      optimizableItems.push(item);
    }
  }

  // Por cada ítem optimizable, calcular el mejor candidato elegible en cada supermercado
  const bestByItemAndStore = new Map<string, Map<string, EvaluatedCandidate>>();
  const candidateStoreMap = new Map<string, SupermarketRef>();

  for (const market of input.supermarkets) {
    if (preferredSet.size === 0 || preferredSet.has(market.id)) {
      candidateStoreMap.set(market.id, market);
    }
  }

  for (const item of optimizableItems) {
    const perStore = new Map<string, EvaluatedCandidate>();

    for (const candidate of item.candidates) {
      const storeId = candidate.supermarket.id;
      const allowedByPreference =
        preferredSet.size === 0 ||
        preferredSet.has(storeId) ||
        item.lockedSupermarketId === storeId;

      if (!allowedByPreference) {
        continue;
      }

      if (candidate.currentPrice === null || candidate.currentPrice <= 0) {
        continue;
      }

      const hasCard = hasLoyaltyCardForSupermarket(
        loyaltyCards,
        candidate.supermarket.slug,
      );

      const pricing = computeEffectiveLinePricing({
        quantity: item.quantity,
        quantityUnit: item.quantityUnit,
        regularPrice: candidate.currentPrice,
        regularUnitPrice: candidate.currentUnitPrice,
        netQuantity: candidate.netQuantity,
        unitType: candidate.unitType,
        loyaltyPrice: candidate.loyaltyPrice,
        promoType: candidate.promoType,
        promoMinUnits: candidate.promoMinUnits,
        hasLoyaltyCard: hasCard,
      });

      const isExcluded = input.excludedProductIds.has(candidate.productId);
      const eligibility =
        item.kind === 'substitute_group'
          ? evaluateSubstituteEligibility({
              isExcluded,
              maxPackSize: item.maxPackSize,
              netQuantity: candidate.netQuantity,
              qualityTier: candidate.qualityTier ?? 2,
              maxAcceptableUnitPrice: candidate.maxAcceptableUnitPrice,
              currentPrice: candidate.currentPrice,
              currentUnitPrice: pricing.effectiveUnitPrice,
              isRecentDrop: candidate.isRecentDrop,
              is30dLow: candidate.is30dLow,
            })
          : {
              isEligible: !isExcluded && candidate.currentPrice > 0,
            };

      if (!eligibility.isEligible) {
        continue;
      }

      const biasMultiplier =
        preferFavoritesBias && candidate.qualityTier === 1
          ? 1 - FAVORITE_TIER1_BIAS_PCT
          : 1;
      const selectionScore = round4(pricing.effectiveLineTotal * biasMultiplier);

      const estimatedWeightKg = computeEstimatedWeightKg({
        packs: pricing.packs,
        netQuantity: candidate.netQuantity,
        unitType: candidate.unitType,
        quantity: item.quantity,
        quantityUnit: item.quantityUnit,
      });

      const evaluated: EvaluatedCandidate = {
        itemId: item.itemId,
        displayName: item.displayName,
        kind: item.kind,
        sectionBreadcrumb: item.sectionBreadcrumb,
        quantity: item.quantity,
        quantityUnit: item.quantityUnit,
        expenseScope: item.expenseScope,
        assignedToUserId: item.assignedToUserId ?? item.userId,
        lockedSupermarketId: item.lockedSupermarketId,
        supermarket: candidate.supermarket,
        productId: candidate.productId,
        rawName: candidate.rawName,
        brand: candidate.brand,
        imageUrl: candidate.imageUrl,
        productUrl: candidate.productUrl,
        formattedFormat: formatNetQuantity(
          candidate.netQuantity,
          candidate.unitType,
        ),
        netQuantity: candidate.netQuantity,
        unitType: candidate.unitType,
        qualityTier: candidate.qualityTier,
        packs: pricing.packs,
        regularPackPrice: candidate.currentPrice,
        regularLineTotal: pricing.regularLineTotal,
        effectiveLineTotal: pricing.effectiveLineTotal,
        regularUnitPrice: pricing.regularUnitPrice,
        effectiveUnitPrice: pricing.effectiveUnitPrice,
        lineSavings: pricing.lineSavings,
        appliedLoyaltyCard: pricing.appliedLoyaltyCard,
        loyaltyPrice: candidate.loyaltyPrice,
        appliedPromo: pricing.appliedPromo,
        appliedPromoType: pricing.appliedPromoType,
        promoLabel: pricing.promoLabel,
        isRecentDrop: candidate.isRecentDrop,
        is30dLow: candidate.is30dLow,
        estimatedWeightKg,
        selectionScore,
      };

      const existing = perStore.get(storeId);
      if (!existing || compareEvaluatedCandidates(evaluated, existing) < 0) {
        perStore.set(storeId, evaluated);
      }

      if (!candidateStoreMap.has(storeId)) {
        candidateStoreMap.set(storeId, candidate.supermarket);
      }
    }

    bestByItemAndStore.set(item.itemId, perStore);
  }

  const totalOptimizableCount = optimizableItems.length;
  const allStores = Array.from(candidateStoreMap.values());

  // 1. Escenario: singleStoreOptions (ranking de compra única por supermercado)
  const singleStoreOptions: SingleStoreOption[] = allStores
    .map((market) => {
      const allocations: OptimizedItemAllocation[] = [];
      const missingItems: MissingOptimizationItem[] = [];

      for (const item of optimizableItems) {
        const storeCandidate = bestByItemAndStore
          .get(item.itemId)
          ?.get(market.id);
        if (storeCandidate) {
          allocations.push(storeCandidate);
        } else {
          missingItems.push({
            itemId: item.itemId,
            displayName: item.displayName,
            kind: item.kind,
            reason: 'not_in_store',
            lockedSupermarketId: item.lockedSupermarketId,
          });
        }
      }

      const totals = summarizeExpenses(allocations);
      const coveredCount = allocations.length;
      const coverageRatio =
        totalOptimizableCount > 0
          ? round4(coveredCount / totalOptimizableCount)
          : 1;

      return {
        supermarket: market,
        coveredCount,
        totalOptimizableCount,
        coverageRatio,
        coveragePct: round1(coverageRatio * 100),
        missingItems,
        totalPrice: totals.totalPrice,
        regularTotalPrice: totals.regularTotalPrice,
        promoAndLoyaltySavings: totals.promoAndLoyaltySavings,
        estimatedWeightKg: totals.estimatedWeightKg,
        sharedTotal: totals.sharedTotal,
        personalTotal: totals.personalTotal,
        personalTotalsByUser: totals.personalTotalsByUser,
        allocations,
      };
    })
    .filter((opt) => totalOptimizableCount === 0 || opt.coveredCount > 0)
    .sort((a, b) => {
      if (b.coveredCount !== a.coveredCount) {
        return b.coveredCount - a.coveredCount;
      }
      if (a.totalPrice !== b.totalPrice) {
        return a.totalPrice - b.totalPrice;
      }
      return a.supermarket.name.localeCompare(b.supermarket.name, 'es');
    });

  // Helper para evaluar un subconjunto concreto de tiendas respetando lockedSupermarketId
  function evaluateStoreSubset(allowedStoreIds: ReadonlySet<string>): {
    allocations: OptimizedItemAllocation[];
    missingItems: MissingOptimizationItem[];
    totalPrice: number;
    totalSelectionScore: number;
    activeStoreCount: number;
  } {
    const allocations: OptimizedItemAllocation[] = [];
    const missingItems: MissingOptimizationItem[] = [];
    let totalPrice = 0;
    let totalSelectionScore = 0;
    const usedStores = new Set<string>();

    for (const item of optimizableItems) {
      const perStore = bestByItemAndStore.get(item.itemId);
      if (!perStore || perStore.size === 0) {
        missingItems.push({
          itemId: item.itemId,
          displayName: item.displayName,
          kind: item.kind,
          reason: 'no_eligible_candidate',
          lockedSupermarketId: item.lockedSupermarketId,
        });
        continue;
      }

      if (item.lockedSupermarketId) {
        const lockedCandidate = allowedStoreIds.has(item.lockedSupermarketId)
          ? perStore.get(item.lockedSupermarketId)
          : undefined;
        if (lockedCandidate) {
          allocations.push(lockedCandidate);
          totalPrice += lockedCandidate.effectiveLineTotal;
          totalSelectionScore += lockedCandidate.selectionScore;
          usedStores.add(lockedCandidate.supermarket.id);
        } else {
          missingItems.push({
            itemId: item.itemId,
            displayName: item.displayName,
            kind: item.kind,
            reason: 'locked_store_unavailable',
            lockedSupermarketId: item.lockedSupermarketId,
          });
        }
        continue;
      }

      let best: EvaluatedCandidate | null = null;
      for (const [storeId, cand] of perStore.entries()) {
        if (!allowedStoreIds.has(storeId)) {
          continue;
        }
        if (!best || compareEvaluatedCandidates(cand, best) < 0) {
          best = cand;
        }
      }

      if (best) {
        allocations.push(best);
        totalPrice += best.effectiveLineTotal;
        totalSelectionScore += best.selectionScore;
        usedStores.add(best.supermarket.id);
      } else {
        missingItems.push({
          itemId: item.itemId,
          displayName: item.displayName,
          kind: item.kind,
          reason: 'not_in_store',
          lockedSupermarketId: null,
        });
      }
    }

    return {
      allocations,
      missingItems,
      totalPrice: round2(totalPrice),
      totalSelectionScore: round4(totalSelectionScore),
      activeStoreCount: usedStores.size,
    };
  }

  // 2. Escenario: optimalSplit (ahorro máximo combinando todos los supermercados permitidos)
  const allStoreIdSet = new Set(allStores.map((s) => s.id));
  const rawOptimal = evaluateStoreSubset(allStoreIdSet);

  const bestSingleForComparison = singleStoreOptions[0] ?? null;
  const optimalSavingsVsSingle =
    bestSingleForComparison &&
    bestSingleForComparison.coveredCount === rawOptimal.allocations.length
      ? round2(
          Math.max(0, bestSingleForComparison.totalPrice - rawOptimal.totalPrice),
        )
      : 0;

  const optimalSplit = buildMultiStorePlan({
    allocations: rawOptimal.allocations,
    missingItems: rawOptimal.missingItems,
    totalOptimizableCount,
    savingsVsBestSingleEur: optimalSavingsVsSingle,
  });

  // 3. Escenario: recommendedHybrid (respeta maxStoresPerTrip y minSplitSavingsEur)
  const requiredLockedStoreIds = new Set<string>();
  for (const item of optimizableItems) {
    if (
      item.lockedSupermarketId &&
      bestByItemAndStore.get(item.itemId)?.has(item.lockedSupermarketId)
    ) {
      requiredLockedStoreIds.add(item.lockedSupermarketId);
    }
  }

  const activeStoreIds = allStores
    .filter((s) =>
      optimizableItems.some((item) =>
        bestByItemAndStore.get(item.itemId)?.has(s.id),
      ),
    )
    .map((s) => s.id);

  // Limitar combinatoria si hubiera > 10 cadenas en el futuro
  const boundedStoreIds =
    activeStoreIds.length <= 10
      ? activeStoreIds
      : Array.from(
          new Set([
            ...requiredLockedStoreIds,
            ...singleStoreOptions.slice(0, 10).map((o) => o.supermarket.id),
          ]),
        );

  const effectiveSubsetCap = Math.max(
    maxStoresPerTrip,
    requiredLockedStoreIds.size,
  );
  const subsets = generateStoreSubsets(
    boundedStoreIds,
    effectiveSubsetCap,
    requiredLockedStoreIds,
  );

  type SubsetEval = ReturnType<typeof evaluateStoreSubset> & {
    subsetSize: number;
  };

  const bestByStoreCount = new Map<number, SubsetEval>();
  for (const subset of subsets) {
    const evalResult = evaluateStoreSubset(new Set(subset));
    const count = Math.max(1, evalResult.activeStoreCount);
    const candidateEval: SubsetEval = { ...evalResult, subsetSize: count };
    const existing = bestByStoreCount.get(count);

    if (
      !existing ||
      candidateEval.allocations.length > existing.allocations.length ||
      (candidateEval.allocations.length === existing.allocations.length &&
        (candidateEval.totalSelectionScore < existing.totalSelectionScore ||
          (candidateEval.totalSelectionScore === existing.totalSelectionScore &&
            candidateEval.totalPrice < existing.totalPrice)))
    ) {
      bestByStoreCount.set(count, candidateEval);
    }
  }

  const availableCounts = Array.from(bestByStoreCount.keys()).sort(
    (a, b) => a - b,
  );

  let recommendedHybrid: RecommendedHybridPlan;

  if (totalOptimizableCount === 0 || availableCounts.length === 0) {
    recommendedHybrid = {
      ...buildMultiStorePlan({
        allocations: [],
        missingItems: rawOptimal.missingItems,
        totalOptimizableCount,
        savingsVsBestSingleEur: 0,
      }),
      worthSplitting: false,
      recommendationType: 'single_store',
      savingsVsSingleStoreEur: 0,
      explanation:
        'Añade productos o grupos de sustitutos pendientes a la lista para calcular la cesta óptima.',
    };
  } else {
    const maxReachableCoverage = Math.max(
      ...availableCounts.map((c) => bestByStoreCount.get(c)!.allocations.length),
    );

    // Menor número de tiendas capaz de alcanzar la máxima cobertura posible dentro de maxStoresPerTrip
    const minCountForCoverage =
      availableCounts.find(
        (c) => bestByStoreCount.get(c)!.allocations.length === maxReachableCoverage,
      ) ?? availableCounts[0];

    let chosenEval = bestByStoreCount.get(minCountForCoverage)!;
    const baseEval = chosenEval;

    // Evaluar si añadir supermercados adicionales (hasta maxStoresPerTrip) ahorra >= minSplitSavingsEur
    for (const k of availableCounts) {
      if (k <= chosenEval.subsetSize || k > effectiveSubsetCap) {
        continue;
      }
      const nextEval = bestByStoreCount.get(k)!;
      if (nextEval.allocations.length < chosenEval.allocations.length) {
        continue;
      }
      const stepSavings = round2(chosenEval.totalPrice - nextEval.totalPrice);
      const extraStores = nextEval.subsetSize - chosenEval.subsetSize;
      const requiredThreshold = round2(minSplitSavingsEur * extraStores);
      if (stepSavings >= requiredThreshold && stepSavings > 0) {
        chosenEval = nextEval;
      }
    }

    const bestOverallEval = availableCounts.reduce<SubsetEval>((best, k) => {
      const cur = bestByStoreCount.get(k)!;
      if (
        cur.allocations.length > best.allocations.length ||
        (cur.allocations.length === best.allocations.length &&
          cur.totalPrice < best.totalPrice)
      ) {
        return cur;
      }
      return best;
    }, baseEval);

    const savingsVsBase = round2(
      Math.max(0, baseEval.totalPrice - chosenEval.totalPrice),
    );
    const potentialSplitSavings = round2(
      Math.max(0, baseEval.totalPrice - bestOverallEval.totalPrice),
    );

    const basePlan = buildMultiStorePlan({
      allocations: chosenEval.allocations,
      missingItems: chosenEval.missingItems,
      totalOptimizableCount,
      savingsVsBestSingleEur: savingsVsBase,
    });

    const storeNames = basePlan.stores.map((s) => s.supermarket.name).join(' + ');

    let recommendationType: HybridRecommendationType;
    let worthSplitting: boolean;
    let explanation: string;

    if (chosenEval.subsetSize > 1) {
      worthSplitting = true;
      if (minCountForCoverage > 1) {
        recommendationType = 'split_for_coverage';
        explanation = `Recomendamos comprar en ${chosenEval.subsetSize} supermercados (${storeNames}) para completar los ${chosenEval.allocations.length}/${totalOptimizableCount} ítems de tu lista${
          savingsVsBase > 0
            ? ` con un ahorro adicional de ${formatEurEs(savingsVsBase)}`
            : ''
        }.`;
      } else {
        recommendationType = 'split_worth_it';
        explanation = `Compensa dividir la compra en ${chosenEval.subsetSize} supermercados (${storeNames}): ahorras ${formatEurEs(savingsVsBase)} frente a comprar todo en una sola tienda, superando tu mínimo de ${formatEurEs(minSplitSavingsEur)}.`;
      }
    } else {
      worthSplitting = false;
      if (maxStoresPerTrip === 1) {
        recommendationType = 'single_store';
        explanation = `Con tu límite de 1 supermercado por viaje, la mejor opción es ${storeNames} por ${formatEurEs(basePlan.totalPrice)}.`;
      } else if (potentialSplitSavings > 0) {
        recommendationType = 'single_store_below_threshold';
        explanation = `No compensa desplazarse a un segundo supermercado: dividir ahorraría ${formatEurEs(potentialSplitSavings)}, por debajo de tu mínimo configurado de ${formatEurEs(minSplitSavingsEur)}. Te recomendamos comprar todo en ${storeNames}.`;
      } else {
        recommendationType = 'single_store';
        explanation = `Toda tu cesta ya obtiene el mejor precio en ${storeNames} (${formatEurEs(basePlan.totalPrice)}) sin necesidad de dividir la compra.`;
      }
    }

    recommendedHybrid = {
      ...basePlan,
      worthSplitting,
      recommendationType,
      savingsVsSingleStoreEur: savingsVsBase,
      explanation,
    };
  }

  return {
    totalActiveItemsCount: activeItems.length,
    totalOptimizableCount,
    unpricedLabelItems,
    singleStoreOptions,
    optimalSplit,
    recommendedHybrid,
    appliedPreferences: {
      loyaltyCards,
      minSplitSavingsEur,
      maxStoresPerTrip,
      preferredSupermarketIds: Array.from(preferredSet),
      preferFavoritesBias,
    },
  };
}

/**
 * Valida las preferencias del optimizador antes de guardarlas en `user_profiles`.
 */
export function validateOptimizerPreferencesInput(
  input: OptimizerPreferencesInput,
): ValidatedOptimizerPreferences {
  const loyaltyCards = Array.isArray(input.loyaltyCards)
    ? Array.from(
        new Set(
          input.loyaltyCards
            .filter((c): c is string => typeof c === 'string')
            .map((c) => c.trim().toLowerCase())
            .filter((c) => c.length > 0 && c.length <= 40),
        ),
      )
    : [];

  const minSavingsRaw =
    input.minSplitSavingsEur !== undefined
      ? Number(input.minSplitSavingsEur)
      : DEFAULT_MIN_SPLIT_SAVINGS_EUR;
  if (!Number.isFinite(minSavingsRaw) || minSavingsRaw < 0 || minSavingsRaw > 500) {
    throw new ShoppingListServiceError(
      'El ahorro mínimo para dividir compra debe estar entre 0 € y 500 €.',
      400,
    );
  }

  const maxStoresRaw =
    input.maxStoresPerTrip !== undefined
      ? Number(input.maxStoresPerTrip)
      : DEFAULT_MAX_STORES_PER_TRIP;
  if (
    !Number.isInteger(maxStoresRaw) ||
    maxStoresRaw < 1 ||
    maxStoresRaw > 5
  ) {
    throw new ShoppingListServiceError(
      'El máximo de supermercados por viaje debe ser un entero entre 1 y 5.',
      400,
    );
  }

  const preferredSupermarketIds: string[] = [];
  if (Array.isArray(input.preferredSupermarketIds)) {
    const seen = new Set<string>();
    for (const rawId of input.preferredSupermarketIds) {
      if (typeof rawId !== 'string' || !isValidUuid(rawId)) {
        throw new ShoppingListServiceError(
          'Uno de los supermercados preferidos no es válido.',
          400,
        );
      }
      const trimmed = rawId.trim();
      if (!seen.has(trimmed)) {
        seen.add(trimmed);
        preferredSupermarketIds.push(trimmed);
      }
    }
  }

  return {
    loyalty_cards: loyaltyCards,
    min_split_savings_eur: round2(minSavingsRaw),
    max_stores_per_trip: maxStoresRaw,
    preferred_supermarket_ids: preferredSupermarketIds,
  };
}

/**
 * Actualiza las preferencias del optimizador en `user_profiles` bajo RLS.
 */
export async function updateUserOptimizerPreferences(
  userId: string,
  input: OptimizerPreferencesInput,
  deps: ServiceDeps,
): Promise<OptimizerPreferences> {
  const validated = validateOptimizerPreferencesInput(input);
  const nowIso = (deps.now ?? new Date()).toISOString();

  const { data, error } = await deps.supabase
    .from('user_profiles')
    .upsert(
      {
        user_id: userId,
        ...validated,
        updated_at: nowIso,
      },
      { onConflict: 'user_id' },
    )
    .select('*')
    .single();

  if (error || !data) {
    throw new ShoppingListServiceError(
      `No se pudieron guardar tus preferencias: ${error?.message ?? 'respuesta vacía'}`,
      500,
    );
  }

  const profile = data as UserProfile;
  return {
    loyaltyCards: profile.loyalty_cards ?? [],
    minSplitSavingsEur:
      toFiniteNumber(profile.min_split_savings_eur) ??
      DEFAULT_MIN_SPLIT_SAVINGS_EUR,
    maxStoresPerTrip:
      toFiniteNumber(profile.max_stores_per_trip) ??
      DEFAULT_MAX_STORES_PER_TRIP,
    preferredSupermarketIds: profile.preferred_supermarket_ids ?? [],
    preferFavoritesBias: true,
  };
}

export type ItemSupermarketAssignment = {
  itemId: string;
  supermarketId: string | null;
};

/**
 * Aplica la asignación de supermercados elegida por el usuario (o bloqueo/desbloqueo manual)
 * actualizando `locked_supermarket_id` en `shopping_list_items` bajo RLS (`private.can_edit_list`).
 */
export async function applyBasketOptimizationAssignment(
  _userId: string,
  listId: string,
  assignments: ItemSupermarketAssignment[],
  deps: ServiceDeps,
): Promise<{ updatedCount: number }> {
  if (!isValidUuid(listId)) {
    throw new ShoppingListServiceError('Identificador de lista inválido.', 400);
  }
  if (!Array.isArray(assignments) || assignments.length === 0) {
    throw new ShoppingListServiceError(
      'Indica al menos una asignación de ítem para aplicar.',
      400,
    );
  }

  const { data: listRow, error: listErr } = await deps.supabase
    .from('shopping_lists')
    .select('id')
    .eq('id', listId)
    .maybeSingle();

  if (listErr) {
    throw new ShoppingListServiceError(
      `Error verificando la lista: ${listErr.message}`,
      500,
    );
  }
  if (!listRow) {
    throw new ShoppingListServiceError('Lista de compra no encontrada.', 404);
  }

  const sanitized: ItemSupermarketAssignment[] = [];
  for (const entry of assignments) {
    if (!entry || typeof entry.itemId !== 'string' || !isValidUuid(entry.itemId)) {
      throw new ShoppingListServiceError(
        'Identificador de ítem inválido en la asignación.',
        400,
      );
    }
    let supermarketId: string | null = null;
    if (entry.supermarketId !== null && entry.supermarketId !== '') {
      if (
        typeof entry.supermarketId !== 'string' ||
        !isValidUuid(entry.supermarketId)
      ) {
        throw new ShoppingListServiceError(
          'Identificador de supermercado inválido en la asignación.',
          400,
        );
      }
      supermarketId = entry.supermarketId.trim();
    }
    sanitized.push({
      itemId: entry.itemId.trim(),
      supermarketId,
    });
  }

  const nowIso = (deps.now ?? new Date()).toISOString();
  let updatedCount = 0;

  for (const entry of sanitized) {
    const { data, error } = await deps.supabase
      .from('shopping_list_items')
      .update({
        locked_supermarket_id: entry.supermarketId,
        updated_at: nowIso,
      })
      .eq('id', entry.itemId)
      .eq('shopping_list_id', listId)
      .select('id')
      .maybeSingle();

    if (error) {
      throw new ShoppingListServiceError(
        `No se pudo aplicar la asignación del ítem: ${error.message}`,
        500,
      );
    }
    if (data) {
      updatedCount += 1;
    }
  }

  if (sanitized.length > 0 && updatedCount === 0) {
    throw new ShoppingListServiceError(
      'No tienes permisos de edición en esta lista o los ítems indicados no existen.',
      403,
    );
  }

  if (updatedCount > 0) {
    try {
      await deps.supabase
        .from('shopping_lists')
        .update({ updated_at: nowIso })
        .eq('id', listId);
    } catch {
      // Best-effort timestamp touch.
    }
  }

  return { updatedCount };
}

type ProductRow = {
  id: string;
  supermarket_id: string | null;
  raw_name: string;
  brand: string | null;
  canonical_product_id: string | null;
  image_url: string | null;
  product_url: string | null;
  net_quantity: number | null;
  unit_type: UnitType | null;
};

type ExtendedPriceRecord = {
  id?: string;
  supermarket_product_id: string | null;
  store_zone_id: string | null;
  price: number;
  unit_price: number | null;
  loyalty_price?: number | null;
  promo_type?: PromoType | string | null;
  promo_min_units?: number | null;
  valid_until?: string | null;
  source_updated_at?: string | null;
  recorded_at: string | null;
};

async function fetchTrendsForProducts(
  postalCode: string,
  productIds: string[],
  deps: ServiceDeps,
): Promise<Map<string, ProductPriceTrendRow>> {
  const map = new Map<string, ProductPriceTrendRow>();
  if (productIds.length === 0) {
    return map;
  }

  const chunkSize = 400;
  for (let i = 0; i < productIds.length; i += chunkSize) {
    const chunk = productIds.slice(i, i + chunkSize);
    const { data, error } = await deps.supabase.rpc('get_product_price_trends', {
      target_postal_code: postalCode,
      only_drops: false,
      only_shrinkflation: false,
      max_rows: 500,
      product_ids: chunk,
    });

    if (error || !data) {
      continue;
    }

    for (const row of data as ProductPriceTrendRow[]) {
      if (!map.has(row.supermarket_product_id)) {
        map.set(row.supermarket_product_id, row);
      }
    }
  }

  return map;
}

/**
 * Carga la lista, preferencias del usuario, candidatos (sustitutos y hermanos canónicos),
 * precios vigentes con promos/fidelidad y ejecuta `optimizeShoppingBasket`.
 */
export async function fetchListOptimizationData(
  params: {
    userId: string;
    listId: string;
    postalCode?: string;
    currentUserEmail?: string | null;
    overrides?: Partial<OptimizerPreferences>;
  },
  deps: CollaborationServiceDeps,
): Promise<BasketOptimizationPageData | null> {
  const { supabase, now = new Date() } = deps;
  const { userId, listId, overrides } = params;

  if (!isValidUuid(listId)) {
    return null;
  }

  const postalCode =
    params.postalCode && isValidPostalCode(params.postalCode)
      ? params.postalCode.trim()
      : DEFAULT_POSTAL_CODE;

  const { data: listRow, error: listErr } = await supabase
    .from('shopping_lists')
    .select('*')
    .eq('id', listId)
    .maybeSingle();

  if (listErr) {
    throw new ShoppingListServiceError(
      `Error cargando la lista: ${listErr.message}`,
      500,
    );
  }
  if (!listRow) {
    return null;
  }
  const list = listRow as ShoppingList;

  const [
    sectionsRes,
    itemsRes,
    membersRes,
    marketsRes,
    zonesRes,
    exclusionsRes,
    profileRes,
  ] = await Promise.all([
    supabase
      .from('shopping_list_sections')
      .select('*')
      .eq('shopping_list_id', listId)
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: true }),
    supabase
      .from('shopping_list_items')
      .select('*')
      .eq('shopping_list_id', listId)
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: true }),
    supabase
      .from('shopping_list_members')
      .select('*')
      .eq('shopping_list_id', listId)
      .order('created_at', { ascending: true }),
    supabase.from('supermarkets').select('id, slug, name').order('name'),
    supabase
      .from('store_zones')
      .select('id, supermarket_id')
      .eq('postal_code', postalCode),
    supabase
      .from('user_product_exclusions')
      .select('supermarket_product_id')
      .eq('user_id', userId),
    supabase
      .from('user_profiles')
      .select('*')
      .eq('user_id', userId)
      .maybeSingle(),
  ]);

  if (sectionsRes.error) {
    throw new ShoppingListServiceError(
      `Error cargando secciones: ${sectionsRes.error.message}`,
      500,
    );
  }
  if (itemsRes.error) {
    throw new ShoppingListServiceError(
      `Error cargando ítems: ${itemsRes.error.message}`,
      500,
    );
  }

  const sections = (sectionsRes.data ?? []) as ShoppingListSection[];
  const rawItems = (itemsRes.data ?? []) as ShoppingListItem[];
  const memberRows = (membersRes.data ?? []) as ShoppingListMember[];
  const collaborators = await buildCollaboratorsFromRows({
    list,
    memberRows,
    currentUserId: userId,
    deps: {
      ...deps,
      currentUserEmail: params.currentUserEmail ?? deps.currentUserEmail ?? null,
    },
  });
  const currentUserRole =
    resolveEffectiveListRole({
      listOwnerId: list.user_id,
      currentUserId: userId,
      memberRows,
    }) ?? 'viewer';
  const canEdit = canRoleEditList(currentUserRole);
  const availableSupermarkets: SupermarketRef[] = (marketsRes.data ?? []).map(
    (m) => ({
      id: m.id,
      slug: m.slug,
      name: m.name,
    }),
  );
  const marketById = new Map(availableSupermarkets.map((m) => [m.id, m]));
  const zoneIds = (zonesRes.data ?? []).map((z) => z.id);
  const zoneByMarketId = new Map(
    (zonesRes.data ?? [])
      .filter((z) => z.supermarket_id)
      .map((z) => [z.supermarket_id as string, z.id]),
  );
  const excludedProductIds = new Set(
    (exclusionsRes.data ?? []).map((e) => e.supermarket_product_id),
  );

  const profile = (profileRes.data ?? null) as UserProfile | null;
  const savedPreferences: OptimizerPreferences = {
    loyaltyCards: profile?.loyalty_cards ?? [],
    minSplitSavingsEur:
      toFiniteNumber(profile?.min_split_savings_eur) ??
      DEFAULT_MIN_SPLIT_SAVINGS_EUR,
    maxStoresPerTrip:
      toFiniteNumber(profile?.max_stores_per_trip) ??
      DEFAULT_MAX_STORES_PER_TRIP,
    preferredSupermarketIds: profile?.preferred_supermarket_ids ?? [],
    preferFavoritesBias: true,
  };

  const effectivePreferences: OptimizerPreferences = {
    loyaltyCards: overrides?.loyaltyCards ?? savedPreferences.loyaltyCards,
    minSplitSavingsEur:
      overrides?.minSplitSavingsEur ?? savedPreferences.minSplitSavingsEur,
    maxStoresPerTrip:
      overrides?.maxStoresPerTrip ?? savedPreferences.maxStoresPerTrip,
    preferredSupermarketIds:
      overrides?.preferredSupermarketIds ??
      savedPreferences.preferredSupermarketIds,
    preferFavoritesBias:
      overrides?.preferFavoritesBias ?? savedPreferences.preferFavoritesBias,
  };

  // Breadcrumbs de secciones reutilizando el árbol del Sprint 14
  const { breadcrumbBySectionId } = buildShoppingListSectionTree(
    sections,
    [] as EnrichedShoppingListItem[],
  );

  const referencedCategoryIds = Array.from(
    new Set(
      rawItems
        .map((i) => i.custom_category_id)
        .filter((id): id is string => Boolean(id)),
    ),
  );

  const categoriesById = new Map<string, CustomCategory>();
  const categoryItemsByCategoryId = new Map<string, CustomCategoryItem[]>();
  const allProductIdsSet = new Set<string>();

  for (const item of rawItems) {
    if (item.supermarket_product_id) {
      allProductIdsSet.add(item.supermarket_product_id);
    }
  }

  if (referencedCategoryIds.length > 0) {
    const [catsRes, catItemsRes] = await Promise.all([
      supabase
        .from('custom_categories')
        .select('*')
        .in('id', referencedCategoryIds),
      supabase
        .from('custom_category_items')
        .select('*')
        .in('custom_category_id', referencedCategoryIds),
    ]);

    for (const cat of (catsRes.data ?? []) as CustomCategory[]) {
      categoriesById.set(cat.id, cat);
    }
    for (const row of (catItemsRes.data ?? []) as CustomCategoryItem[]) {
      const bucket =
        categoryItemsByCategoryId.get(row.custom_category_id) ?? [];
      bucket.push(row);
      categoryItemsByCategoryId.set(row.custom_category_id, bucket);
      allProductIdsSet.add(row.supermarket_product_id);
    }
  }

  const productsById = new Map<string, ProductRow>();
  const siblingsByCanonicalId = new Map<string, ProductRow[]>();

  if (allProductIdsSet.size > 0) {
    const { data: prodRows } = await supabase
      .from('supermarket_products')
      .select(
        'id, supermarket_id, raw_name, brand, canonical_product_id, image_url, product_url, net_quantity, unit_type',
      )
      .in('id', Array.from(allProductIdsSet));

    const canonicalIdsToExpand = new Set<string>();
    for (const row of (prodRows ?? []) as ProductRow[]) {
      productsById.set(row.id, row);
    }

    for (const item of rawItems) {
      if (item.supermarket_product_id) {
        const prod = productsById.get(item.supermarket_product_id);
        if (prod?.canonical_product_id) {
          canonicalIdsToExpand.add(prod.canonical_product_id);
        }
      }
    }

    if (canonicalIdsToExpand.size > 0) {
      const { data: siblingRows } = await supabase
        .from('supermarket_products')
        .select(
          'id, supermarket_id, raw_name, brand, canonical_product_id, image_url, product_url, net_quantity, unit_type',
        )
        .in('canonical_product_id', Array.from(canonicalIdsToExpand));

      for (const sib of (siblingRows ?? []) as ProductRow[]) {
        productsById.set(sib.id, sib);
        allProductIdsSet.add(sib.id);
        if (sib.canonical_product_id) {
          const listForCanonical =
            siblingsByCanonicalId.get(sib.canonical_product_id) ?? [];
          listForCanonical.push(sib);
          siblingsByCanonicalId.set(sib.canonical_product_id, listForCanonical);
        }
      }
    }
  }

  const allProductIds = Array.from(allProductIdsSet);
  const nowIso = now.toISOString();

  const [priceRes, trendByProductId] = await Promise.all([
    allProductIds.length > 0 && zoneIds.length > 0
      ? supabase
          .from('price_records')
          .select(
            'id, supermarket_product_id, store_zone_id, price, unit_price, loyalty_price, promo_type, promo_min_units, valid_until, source_updated_at, recorded_at',
          )
          .in('store_zone_id', zoneIds)
          .in('supermarket_product_id', allProductIds)
          .or(`valid_until.is.null,valid_until.gte.${nowIso}`)
          .order('recorded_at', { ascending: false })
      : Promise.resolve({ data: [], error: null }),
    fetchTrendsForProducts(postalCode, allProductIds, deps),
  ]);

  const latestPrices = selectLatestPriceRecords(
    (priceRes.data ?? []) as ExtendedPriceRecord[],
    now,
  ) as Map<string, ExtendedPriceRecord>;

  function toCandidate(
    prod: ProductRow,
    qualityTier: QualityTier | null,
    maxAcceptableUnitPrice: number | null,
  ): OptimizerCandidateInput | null {
    if (!prod.supermarket_id) {
      return null;
    }
    const market = marketById.get(prod.supermarket_id);
    if (!market) {
      return null;
    }
    const zoneId = zoneByMarketId.get(prod.supermarket_id);
    const latest = zoneId ? latestPrices.get(`${prod.id}:${zoneId}`) : undefined;
    const trend = trendByProductId.get(prod.id);

    const currentPrice =
      toFiniteNumber(latest?.price) ?? toFiniteNumber(trend?.current_price);
    const currentUnitPrice =
      toFiniteNumber(latest?.unit_price) ??
      toFiniteNumber(trend?.current_unit_price);
    const loyaltyPrice =
      toFiniteNumber(latest?.loyalty_price) ??
      toFiniteNumber(trend?.loyalty_price);
    const promoType = latest?.promo_type ?? trend?.promo_type ?? 'none';
    const promoMinUnits =
      toFiniteNumber(latest?.promo_min_units) ??
      toFiniteNumber(trend?.promo_min_units);
    const validUntil = latest?.valid_until ?? trend?.valid_until ?? null;

    return {
      productId: prod.id,
      rawName: prod.raw_name,
      brand: prod.brand,
      imageUrl: prod.image_url,
      productUrl: prod.product_url,
      netQuantity: toFiniteNumber(prod.net_quantity),
      unitType: prod.unit_type,
      qualityTier,
      maxAcceptableUnitPrice,
      currentPrice,
      currentUnitPrice,
      loyaltyPrice,
      promoType,
      promoMinUnits,
      validUntil,
      isRecentDrop: Boolean(trend?.is_recent_drop),
      is30dLow: Boolean(trend?.is_30d_low),
      isShrinkflation: Boolean(trend?.is_shrinkflation),
      supermarket: market,
    };
  }

  const optimizerItems: OptimizerListItemInput[] = [];
  const itemsMeta: OptimizerListItemMeta[] = [];

  for (const item of rawItems) {
    const quantity = toFiniteNumber(item.quantity) ?? 1;
    const sectionBreadcrumb = item.section_id
      ? breadcrumbBySectionId.get(item.section_id) ?? null
      : null;

    if (item.custom_category_id) {
      const cat = categoriesById.get(item.custom_category_id) ?? null;
      const rawCatItems =
        categoryItemsByCategoryId.get(item.custom_category_id) ?? [];
      const candidates: OptimizerCandidateInput[] = [];

      for (const catItem of rawCatItems) {
        const prod = productsById.get(catItem.supermarket_product_id);
        if (!prod) {
          continue;
        }
        const cand = toCandidate(
          prod,
          catItem.quality_tier,
          toFiniteNumber(catItem.max_acceptable_unit_price),
        );
        if (cand) {
          candidates.push(cand);
        }
      }

      const displayName =
        cat?.name ?? item.custom_label ?? 'Grupo de sustitutos';
      optimizerItems.push({
        itemId: item.id,
        userId: item.user_id,
        kind: 'substitute_group',
        displayName,
        sectionBreadcrumb,
        quantity,
        quantityUnit: item.quantity_unit,
        lockedSupermarketId: item.locked_supermarket_id,
        expenseScope: item.expense_scope,
        assignedToUserId: item.assigned_to_user_id,
        isChecked: item.is_checked,
        maxPackSize: toFiniteNumber(cat?.max_pack_size),
        customCategoryId: item.custom_category_id,
        supermarketProductId: null,
        notes: item.notes,
        candidates,
      });

      if (!item.is_checked) {
        itemsMeta.push({
          itemId: item.id,
          displayName,
          kind: 'substitute_group',
          quantity,
          quantityUnit: item.quantity_unit,
          sectionBreadcrumb,
          lockedSupermarketId: item.locked_supermarket_id,
          expenseScope: item.expense_scope,
          assignedToUserId:
            item.expense_scope === 'personal'
              ? item.assigned_to_user_id ?? item.user_id
              : null,
          availableSupermarketIds: Array.from(
            new Set(
              candidates
                .filter((c) => c.currentPrice !== null)
                .map((c) => c.supermarket.id),
            ),
          ),
        });
      }
      continue;
    }

    if (item.supermarket_product_id) {
      const baseProd = productsById.get(item.supermarket_product_id) ?? null;
      const candidates: OptimizerCandidateInput[] = [];

      if (baseProd) {
        const siblings = baseProd.canonical_product_id
          ? siblingsByCanonicalId.get(baseProd.canonical_product_id) ?? [baseProd]
          : [baseProd];

        const seenIds = new Set<string>();
        for (const prod of [baseProd, ...siblings]) {
          if (seenIds.has(prod.id)) {
            continue;
          }
          seenIds.add(prod.id);
          const cand = toCandidate(prod, null, null);
          if (cand) {
            candidates.push(cand);
          }
        }
      }

      const displayName =
        baseProd?.raw_name ?? item.custom_label ?? 'Producto del catálogo';
      optimizerItems.push({
        itemId: item.id,
        userId: item.user_id,
        kind: 'product',
        displayName,
        sectionBreadcrumb,
        quantity,
        quantityUnit: item.quantity_unit,
        lockedSupermarketId: item.locked_supermarket_id,
        expenseScope: item.expense_scope,
        assignedToUserId: item.assigned_to_user_id,
        isChecked: item.is_checked,
        maxPackSize: null,
        customCategoryId: null,
        supermarketProductId: item.supermarket_product_id,
        notes: item.notes,
        candidates,
      });

      if (!item.is_checked) {
        itemsMeta.push({
          itemId: item.id,
          displayName,
          kind: 'product',
          quantity,
          quantityUnit: item.quantity_unit,
          sectionBreadcrumb,
          lockedSupermarketId: item.locked_supermarket_id,
          expenseScope: item.expense_scope,
          assignedToUserId:
            item.expense_scope === 'personal'
              ? item.assigned_to_user_id ?? item.user_id
              : null,
          availableSupermarketIds: Array.from(
            new Set(
              candidates
                .filter((c) => c.currentPrice !== null)
                .map((c) => c.supermarket.id),
            ),
          ),
        });
      }
      continue;
    }

    // Ítem de nota libre
    const displayName = item.custom_label ?? 'Ítem libre';
    optimizerItems.push({
      itemId: item.id,
      userId: item.user_id,
      kind: 'label',
      displayName,
      sectionBreadcrumb,
      quantity,
      quantityUnit: item.quantity_unit,
      lockedSupermarketId: item.locked_supermarket_id,
      expenseScope: item.expense_scope,
      assignedToUserId: item.assigned_to_user_id,
      isChecked: item.is_checked,
      maxPackSize: null,
      customCategoryId: null,
      supermarketProductId: null,
      notes: item.notes,
      candidates: [],
    });
  }

  const optimization = optimizeShoppingBasket({
    items: optimizerItems,
    supermarkets: availableSupermarkets,
    excludedProductIds,
    loyaltyCards: effectivePreferences.loyaltyCards,
    minSplitSavingsEur: effectivePreferences.minSplitSavingsEur,
    maxStoresPerTrip: effectivePreferences.maxStoresPerTrip,
    preferredSupermarketIds: effectivePreferences.preferredSupermarketIds,
    preferFavoritesBias: effectivePreferences.preferFavoritesBias,
  });

  return {
    list,
    currentUserId: userId,
    isOwner: list.user_id === userId,
    currentUserRole,
    canEdit,
    collaborators,
    postalCode,
    availableSupermarkets,
    savedPreferences,
    itemsMeta,
    optimization,
  };
}
