import {
  DEFAULT_CATEGORY_COLOR,
  evaluateSubstituteEligibility,
  formatUnitSuffix,
  isValidUuid,
  listUserCustomCategories,
  resolveUserPostalCode,
  type CustomCategorySummary,
  type ServiceDeps,
} from '@/lib/custom-categories-service';
import {
  buildCollaboratorsFromRows,
  canRoleEditList,
  computeListItemsExpenseBreakdown,
  resolveEffectiveListRole,
  type CollaborationServiceDeps,
  type HouseholdExpenseBreakdown,
  type ShoppingListCollaborator,
} from '@/lib/list-collaboration-service';
import {
  DEFAULT_POSTAL_CODE,
  formatNetQuantity,
  isValidPostalCode,
  selectLatestPriceRecords,
} from '@/lib/search-service';
import type {
  CustomCategory,
  CustomCategoryItem,
  ExpenseScope,
  ProductPriceTrendRow,
  QualityTier,
  QuantityUnit,
  ShoppingList,
  ShoppingListInsert,
  ShoppingListItem,
  ShoppingListItemInsert,
  ShoppingListItemUpdate,
  ShoppingListMember,
  ShoppingListMode,
  ShoppingListRole,
  ShoppingListSection,
  ShoppingListSectionInsert,
  ShoppingListSectionUpdate,
  ShoppingListUpdate,
  SupermarketSlug,
  UnitType,
} from '@/lib/supabase';

export { formatUnitSuffix, isValidUuid, resolveUserPostalCode };

export class ShoppingListServiceError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'ShoppingListServiceError';
    this.statusCode = statusCode;
  }
}

export const LIST_MODE_META: Record<
  ShoppingListMode,
  { label: string; shortLabel: string; description: string }
> = {
  general: {
    label: 'Lista general (Multi-súper)',
    shortLabel: 'General',
    description:
      'Combina productos y grupos de sustitutos eligiendo la mejor opción en tu CP.',
  },
  supermarket: {
    label: 'Por supermercado',
    shortLabel: 'Supermercado',
    description:
      'Prioriza sustitutos y búsqueda en una cadena concreta (ej. Mercadona, Dia o Consum).',
  },
  category: {
    label: 'Por categoría / grupo',
    shortLabel: 'Categoría',
    description:
      'Organiza compras temáticas ligadas a un grupo propio o sus subgrupos.',
  },
};

export type ShoppingListItemKind = 'product' | 'substitute_group' | 'label';

export type SupermarketRef = {
  id: string;
  slug: SupermarketSlug | string;
  name: string;
};

export type CategoryRef = {
  id: string;
  name: string;
  colorHex: string;
  maxPackSize: number | null;
  isNonPerishable: boolean;
};

export type ShoppingListSummary = {
  id: string;
  userId: string;
  isOwner: boolean;
  currentUserRole: ShoppingListRole;
  canEdit: boolean;
  memberCount: number;
  name: string;
  listMode: ShoppingListMode;
  supermarketId: string | null;
  customCategoryId: string | null;
  isArchived: boolean;
  createdAt: string;
  updatedAt: string;
  supermarket: SupermarketRef | null;
  category: { id: string; name: string; colorHex: string } | null;
  sectionCount: number;
  totalItemsCount: number;
  checkedItemsCount: number;
  pendingItemsCount: number;
};

export type ResolvedItemOffer = {
  productId: string;
  rawName: string;
  brand: string | null;
  imageUrl: string | null;
  productUrl: string | null;
  formattedFormat: string;
  netQuantity: number | null;
  unitType: UnitType | null;
  currentPrice: number | null;
  currentUnitPrice: number | null;
  isRecentDrop: boolean;
  is30dLow: boolean;
  isShrinkflation: boolean;
  qualityTier: QualityTier | null;
  supermarket: SupermarketRef;
};

export type SubstituteCandidateInput = {
  productId: string;
  rawName: string;
  brand: string | null;
  imageUrl: string | null;
  productUrl: string | null;
  netQuantity: number | null;
  unitType: UnitType | null;
  qualityTier: QualityTier;
  maxAcceptableUnitPrice: number | null;
  currentPrice: number | null;
  currentUnitPrice: number | null;
  isRecentDrop: boolean;
  is30dLow: boolean;
  isShrinkflation: boolean;
  supermarket: SupermarketRef;
};

export type EnrichedShoppingListItem = {
  id: string;
  userId: string;
  shoppingListId: string;
  sectionId: string | null;
  sectionBreadcrumb: string | null;
  supermarketProductId: string | null;
  customCategoryId: string | null;
  customLabel: string | null;
  kind: ShoppingListItemKind;
  displayName: string;
  quantity: number;
  quantityUnit: QuantityUnit;
  lockedSupermarketId: string | null;
  lockedSupermarket: SupermarketRef | null;
  expenseScope: ExpenseScope;
  assignedToUserId: string | null;
  effectiveAssignedUserId?: string | null;
  isChecked: boolean;
  sortOrder: number;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  groupMeta: CategoryRef | null;
  resolvedOffer: ResolvedItemOffer | null;
  alternativeOffers: ResolvedItemOffer[];
  eligibleSubstituteCount: number;
  totalSubstituteCount: number;
  matchesTargetSupermarket: boolean;
  estimatedPacks: number | null;
  estimatedLineTotal: number | null;
  effectiveSupermarket: SupermarketRef | null;
};

export type ShoppingListSectionNode = {
  id: string;
  shoppingListId: string;
  parentSectionId: string | null;
  name: string;
  sortOrder: number;
  depth: number;
  breadcrumb: string;
  items: EnrichedShoppingListItem[];
  children: ShoppingListSectionNode[];
  directItemsCount: number;
  totalItemsCount: number;
  checkedItemsCount: number;
  estimatedSubtotal: number;
};

export type SupermarketAisleGroup = {
  key: string;
  supermarket: SupermarketRef | null;
  label: string;
  items: EnrichedShoppingListItem[];
  pendingCount: number;
  estimatedSubtotal: number;
};

export type ShoppingListTotals = {
  totalItemsCount: number;
  pendingItemsCount: number;
  checkedItemsCount: number;
  pricedPendingCount: number;
  unpricedPendingCount: number;
  estimatedTotal: number;
  sharedTotal: number;
  personalTotal: number;
};

export type ShoppingListDetail = {
  list: ShoppingList;
  currentUserId: string;
  isOwner: boolean;
  currentUserRole: ShoppingListRole;
  canEdit: boolean;
  collaborators: ShoppingListCollaborator[];
  expenseBreakdown: HouseholdExpenseBreakdown;
  postalCode: string;
  targetSupermarket: SupermarketRef | null;
  targetCategory: { id: string; name: string; colorHex: string } | null;
  sections: ShoppingListSection[];
  sectionTree: ShoppingListSectionNode[];
  unsectionedItems: EnrichedShoppingListItem[];
  items: EnrichedShoppingListItem[];
  supermarketGroups: SupermarketAisleGroup[];
  checkedItems: EnrichedShoppingListItem[];
  availableSupermarkets: SupermarketRef[];
  availableGroups: CustomCategorySummary[];
  totals: ShoppingListTotals;
};

export type ShoppingListsOverview = {
  postalCode: string;
  lists: ShoppingListSummary[];
  supermarkets: SupermarketRef[];
  groups: CustomCategorySummary[];
};

const VALID_LIST_MODES: ReadonlySet<string> = new Set([
  'general',
  'supermarket',
  'category',
]);
const VALID_QUANTITY_UNITS: ReadonlySet<string> = new Set(['ud', 'kg', 'l']);
const VALID_EXPENSE_SCOPES: ReadonlySet<string> = new Set([
  'shared',
  'personal',
]);

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function toFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function normalizeOptionalUuid(
  value: string | null | undefined,
  fieldLabel: string,
): string | null {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  if (typeof value !== 'string') {
    throw new ShoppingListServiceError(`${fieldLabel} no es válido.`, 400);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  if (!isValidUuid(trimmed)) {
    throw new ShoppingListServiceError(`${fieldLabel} no es válido.`, 400);
  }
  return trimmed;
}

export type ShoppingListInput = {
  name: string;
  listMode?: ShoppingListMode | string;
  supermarketId?: string | null;
  customCategoryId?: string | null;
  isArchived?: boolean;
};

export type ValidatedShoppingListInput = {
  name: string;
  list_mode: ShoppingListMode;
  supermarket_id: string | null;
  custom_category_id: string | null;
  is_archived: boolean;
};

export function validateShoppingListInput(
  input: ShoppingListInput,
): ValidatedShoppingListInput {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) {
    throw new ShoppingListServiceError(
      'El nombre de la lista es obligatorio.',
      400,
    );
  }
  if (name.length > 120) {
    throw new ShoppingListServiceError(
      'El nombre de la lista no puede superar los 120 caracteres.',
      400,
    );
  }

  const rawMode = input.listMode ?? 'general';
  if (typeof rawMode !== 'string' || !VALID_LIST_MODES.has(rawMode)) {
    throw new ShoppingListServiceError(
      'El modo de lista debe ser general, supermarket o category.',
      400,
    );
  }
  const listMode = rawMode as ShoppingListMode;

  let supermarketId: string | null = null;
  let customCategoryId: string | null = null;

  if (listMode === 'supermarket') {
    supermarketId = normalizeOptionalUuid(
      input.supermarketId,
      'El supermercado de la lista',
    );
    if (!supermarketId) {
      throw new ShoppingListServiceError(
        'Selecciona un supermercado para crear una lista en modo supermercado.',
        400,
      );
    }
  } else if (listMode === 'category') {
    customCategoryId = normalizeOptionalUuid(
      input.customCategoryId,
      'La categoría o grupo de la lista',
    );
    if (!customCategoryId) {
      throw new ShoppingListServiceError(
        'Selecciona un grupo o categoría propia para crear una lista por categoría.',
        400,
      );
    }
  }

  return {
    name,
    list_mode: listMode,
    supermarket_id: supermarketId,
    custom_category_id: customCategoryId,
    is_archived: Boolean(input.isArchived),
  };
}

export type ListSectionInput = {
  name: string;
  parentSectionId?: string | null;
  sortOrder?: number;
};

export type ValidatedListSectionInput = {
  name: string;
  parent_section_id: string | null;
  sort_order: number;
};

export function validateListSectionInput(
  input: ListSectionInput,
): ValidatedListSectionInput {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) {
    throw new ShoppingListServiceError(
      'El nombre de la sección es obligatorio.',
      400,
    );
  }
  if (name.length > 100) {
    throw new ShoppingListServiceError(
      'El nombre de la sección no puede superar los 100 caracteres.',
      400,
    );
  }

  const parentSectionId = normalizeOptionalUuid(
    input.parentSectionId,
    'La sección padre',
  );

  const sortOrder =
    typeof input.sortOrder === 'number' && Number.isFinite(input.sortOrder)
      ? Math.trunc(input.sortOrder)
      : 0;

  return {
    name,
    parent_section_id: parentSectionId,
    sort_order: sortOrder,
  };
}

/**
 * Detecta si asignar `candidateParentId` como padre de `sectionId`
 * produciría una auto-referencia o un ciclo en el árbol de subsecciones.
 */
export function detectSectionCycle(
  sections: Array<{ id: string; parent_section_id: string | null }>,
  sectionId: string,
  candidateParentId: string | null,
): boolean {
  if (!candidateParentId) {
    return false;
  }
  if (candidateParentId === sectionId) {
    return true;
  }

  const parentById = new Map<string, string | null>();
  for (const section of sections) {
    parentById.set(section.id, section.parent_section_id);
  }

  const visited = new Set<string>([sectionId]);
  let cursor: string | null = candidateParentId;

  while (cursor) {
    if (visited.has(cursor)) {
      return true;
    }
    visited.add(cursor);
    cursor = parentById.get(cursor) ?? null;
  }

  return false;
}

export type ListItemInput = {
  sectionId?: string | null;
  supermarketProductId?: string | null;
  customCategoryId?: string | null;
  customLabel?: string | null;
  quantity?: number | string;
  quantityUnit?: QuantityUnit | string;
  lockedSupermarketId?: string | null;
  expenseScope?: ExpenseScope | string;
  assignedToUserId?: string | null;
  isChecked?: boolean;
  sortOrder?: number;
  notes?: string | null;
};

export type ValidatedListItemInput = {
  section_id: string | null;
  supermarket_product_id: string | null;
  custom_category_id: string | null;
  custom_label: string | null;
  quantity: number;
  quantity_unit: QuantityUnit;
  locked_supermarket_id: string | null;
  expense_scope: ExpenseScope;
  assigned_to_user_id: string | null;
  is_checked: boolean;
  sort_order: number;
  notes: string | null;
};

export function validateListItemInput(
  input: ListItemInput,
): ValidatedListItemInput {
  const supermarketProductId = normalizeOptionalUuid(
    input.supermarketProductId,
    'El producto concreto',
  );
  const customCategoryId = normalizeOptionalUuid(
    input.customCategoryId,
    'El grupo de sustitutos',
  );

  if (supermarketProductId && customCategoryId) {
    throw new ShoppingListServiceError(
      'Un ítem debe ser un producto concreto o un grupo de sustitutos, no ambos a la vez.',
      400,
    );
  }

  let customLabel: string | null = null;
  if (typeof input.customLabel === 'string') {
    const trimmed = input.customLabel.trim();
    if (trimmed.length > 160) {
      throw new ShoppingListServiceError(
        'La etiqueta del ítem no puede superar los 160 caracteres.',
        400,
      );
    }
    customLabel = trimmed || null;
  }

  if (!supermarketProductId && !customCategoryId && !customLabel) {
    throw new ShoppingListServiceError(
      'Indica un producto concreto, un grupo de sustitutos o una etiqueta libre.',
      400,
    );
  }

  const rawQuantity = input.quantity !== undefined ? Number(input.quantity) : 1;
  if (!Number.isFinite(rawQuantity) || rawQuantity <= 0 || rawQuantity > 9999) {
    throw new ShoppingListServiceError(
      'La cantidad debe ser un número positivo mayor que 0.',
      400,
    );
  }

  const rawUnit = input.quantityUnit ?? 'ud';
  if (typeof rawUnit !== 'string' || !VALID_QUANTITY_UNITS.has(rawUnit)) {
    throw new ShoppingListServiceError(
      'La unidad de cantidad debe ser ud, kg o l.',
      400,
    );
  }

  const rawScope = input.expenseScope ?? 'shared';
  if (typeof rawScope !== 'string' || !VALID_EXPENSE_SCOPES.has(rawScope)) {
    throw new ShoppingListServiceError(
      'El ámbito de gasto debe ser shared (Común) o personal (Personal).',
      400,
    );
  }

  let notes: string | null = null;
  if (typeof input.notes === 'string') {
    const trimmed = input.notes.trim();
    if (trimmed.length > 240) {
      throw new ShoppingListServiceError(
        'Las notas del ítem no pueden superar los 240 caracteres.',
        400,
      );
    }
    notes = trimmed || null;
  }

  const sectionId = normalizeOptionalUuid(input.sectionId, 'La sección');
  const lockedSupermarketId = normalizeOptionalUuid(
    input.lockedSupermarketId,
    'El supermercado bloqueado',
  );
  const assignedToUserId = normalizeOptionalUuid(
    input.assignedToUserId,
    'El usuario asignado',
  );

  const sortOrder =
    typeof input.sortOrder === 'number' && Number.isFinite(input.sortOrder)
      ? Math.trunc(input.sortOrder)
      : 0;

  return {
    section_id: sectionId,
    supermarket_product_id: supermarketProductId,
    custom_category_id: customCategoryId,
    custom_label: customLabel,
    quantity: round2(rawQuantity),
    quantity_unit: rawUnit as QuantityUnit,
    locked_supermarket_id: lockedSupermarketId,
    expense_scope: rawScope as ExpenseScope,
    assigned_to_user_id: rawScope === 'personal' ? assignedToUserId : null,
    is_checked: Boolean(input.isChecked),
    sort_order: sortOrder,
    notes,
  };
}

/**
 * Calcula packs estimados y coste estimado de una línea de lista de forma determinista.
 */
export function computeListItemPricing(params: {
  quantity: number;
  quantityUnit: QuantityUnit;
  currentPrice: number | null;
  currentUnitPrice: number | null;
  productNetQuantity: number | null;
  productUnitType: UnitType | null;
}): {
  estimatedPacks: number | null;
  estimatedLineTotal: number | null;
  effectiveUnitPrice: number | null;
} {
  const {
    quantity,
    quantityUnit,
    currentPrice,
    currentUnitPrice,
    productNetQuantity,
    productUnitType,
  } = params;

  if (currentPrice === null && currentUnitPrice === null) {
    return {
      estimatedPacks: null,
      estimatedLineTotal: null,
      effectiveUnitPrice: null,
    };
  }

  if (quantityUnit === 'ud') {
    if (currentPrice !== null) {
      const packs = Math.max(1, Math.ceil(quantity - 1e-9));
      return {
        estimatedPacks: packs,
        estimatedLineTotal: round2(packs * currentPrice),
        effectiveUnitPrice: currentUnitPrice,
      };
    }
    if (currentUnitPrice !== null) {
      return {
        estimatedPacks: null,
        estimatedLineTotal: round2(quantity * currentUnitPrice),
        effectiveUnitPrice: currentUnitPrice,
      };
    }
  }

  if (quantityUnit === 'kg' || quantityUnit === 'l') {
    if (
      productUnitType === quantityUnit &&
      productNetQuantity !== null &&
      productNetQuantity > 0 &&
      currentPrice !== null
    ) {
      const packs = Math.max(1, Math.ceil(quantity / productNetQuantity - 1e-9));
      return {
        estimatedPacks: packs,
        estimatedLineTotal: round2(packs * currentPrice),
        effectiveUnitPrice: currentUnitPrice,
      };
    }
    if (productUnitType === quantityUnit && currentUnitPrice !== null) {
      return {
        estimatedPacks: null,
        estimatedLineTotal: round2(quantity * currentUnitPrice),
        effectiveUnitPrice: currentUnitPrice,
      };
    }
    if (currentPrice !== null) {
      const packs = Math.max(1, Math.ceil(quantity - 1e-9));
      return {
        estimatedPacks: packs,
        estimatedLineTotal: round2(packs * currentPrice),
        effectiveUnitPrice: currentUnitPrice,
      };
    }
  }

  return {
    estimatedPacks: null,
    estimatedLineTotal: null,
    effectiveUnitPrice: currentUnitPrice,
  };
}

function toResolvedOffer(candidate: SubstituteCandidateInput): ResolvedItemOffer {
  return {
    productId: candidate.productId,
    rawName: candidate.rawName,
    brand: candidate.brand,
    imageUrl: candidate.imageUrl,
    productUrl: candidate.productUrl,
    formattedFormat: formatNetQuantity(candidate.netQuantity, candidate.unitType),
    netQuantity: candidate.netQuantity,
    unitType: candidate.unitType,
    currentPrice: candidate.currentPrice,
    currentUnitPrice: candidate.currentUnitPrice,
    isRecentDrop: candidate.isRecentDrop,
    is30dLow: candidate.is30dLow,
    isShrinkflation: candidate.isShrinkflation,
    qualityTier: candidate.qualityTier,
    supermarket: candidate.supermarket,
  };
}

function compareSubstituteCandidates(
  a: SubstituteCandidateInput,
  b: SubstituteCandidateInput,
): number {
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
}

/**
 * Resuelve el mejor sustituto elegible de un grupo aplicando `evaluateSubstituteEligibility()`
 * y priorizando `targetSupermarketId` cuando el ítem está bloqueado o la lista es de supermercado.
 */
export function resolveSubstituteGroupForListItem(params: {
  candidates: SubstituteCandidateInput[];
  excludedProductIds: ReadonlySet<string>;
  maxPackSize: number | null;
  targetSupermarketId: string | null;
}): {
  resolvedOffer: ResolvedItemOffer | null;
  alternativeOffers: ResolvedItemOffer[];
  eligibleCount: number;
  totalCount: number;
  matchesTargetSupermarket: boolean;
} {
  const { candidates, excludedProductIds, maxPackSize, targetSupermarketId } =
    params;

  const eligible: SubstituteCandidateInput[] = [];
  for (const candidate of candidates) {
    const eligibility = evaluateSubstituteEligibility({
      isExcluded: excludedProductIds.has(candidate.productId),
      maxPackSize,
      netQuantity: candidate.netQuantity,
      qualityTier: candidate.qualityTier,
      maxAcceptableUnitPrice: candidate.maxAcceptableUnitPrice,
      currentPrice: candidate.currentPrice,
      currentUnitPrice: candidate.currentUnitPrice,
      isRecentDrop: candidate.isRecentDrop,
      is30dLow: candidate.is30dLow,
    });

    if (eligibility.isEligible) {
      eligible.push(candidate);
    }
  }

  const sortedEligible = [...eligible].sort(compareSubstituteCandidates);
  if (sortedEligible.length === 0) {
    return {
      resolvedOffer: null,
      alternativeOffers: [],
      eligibleCount: 0,
      totalCount: candidates.length,
      matchesTargetSupermarket: targetSupermarketId === null,
    };
  }

  if (targetSupermarketId) {
    const inTarget = sortedEligible.filter(
      (c) => c.supermarket.id === targetSupermarketId,
    );
    if (inTarget.length > 0) {
      const winner = inTarget[0];
      const rest = sortedEligible
        .filter((c) => c.productId !== winner.productId)
        .slice(0, 3)
        .map(toResolvedOffer);

      return {
        resolvedOffer: toResolvedOffer(winner),
        alternativeOffers: rest,
        eligibleCount: sortedEligible.length,
        totalCount: candidates.length,
        matchesTargetSupermarket: true,
      };
    }

    const fallbackWinner = sortedEligible[0];
    const rest = sortedEligible.slice(1, 4).map(toResolvedOffer);
    return {
      resolvedOffer: toResolvedOffer(fallbackWinner),
      alternativeOffers: rest,
      eligibleCount: sortedEligible.length,
      totalCount: candidates.length,
      matchesTargetSupermarket: false,
    };
  }

  const winner = sortedEligible[0];
  const rest = sortedEligible.slice(1, 4).map(toResolvedOffer);

  return {
    resolvedOffer: toResolvedOffer(winner),
    alternativeOffers: rest,
    eligibleCount: sortedEligible.length,
    totalCount: candidates.length,
    matchesTargetSupermarket: true,
  };
}

function compareSections(a: ShoppingListSection, b: ShoppingListSection): number {
  if (a.sort_order !== b.sort_order) {
    return a.sort_order - b.sort_order;
  }
  return a.created_at.localeCompare(b.created_at);
}

function compareItems(
  a: EnrichedShoppingListItem,
  b: EnrichedShoppingListItem,
): number {
  if (a.isChecked !== b.isChecked) {
    return a.isChecked ? 1 : -1;
  }
  if (a.sortOrder !== b.sortOrder) {
    return a.sortOrder - b.sortOrder;
  }
  return a.createdAt.localeCompare(b.createdAt);
}

/**
 * Construye el árbol anidado de subsecciones, sus rutas (`Frescos › Lácteos`),
 * subtotales recursivos de ítems pendientes y los ítems sin sección asignada.
 */
export function buildShoppingListSectionTree(
  sections: ShoppingListSection[],
  items: EnrichedShoppingListItem[],
): {
  tree: ShoppingListSectionNode[];
  unsectionedItems: EnrichedShoppingListItem[];
  breadcrumbBySectionId: Map<string, string>;
} {
  const sortedSections = [...sections].sort(compareSections);
  const sectionById = new Map(sortedSections.map((s) => [s.id, s]));
  const childrenByParentId = new Map<string | null, ShoppingListSection[]>();

  for (const section of sortedSections) {
    const validParentId =
      section.parent_section_id &&
      section.parent_section_id !== section.id &&
      sectionById.has(section.parent_section_id)
        ? section.parent_section_id
        : null;
    const list = childrenByParentId.get(validParentId) ?? [];
    list.push(section);
    childrenByParentId.set(validParentId, list);
  }

  const itemsBySectionId = new Map<string, EnrichedShoppingListItem[]>();
  const unsectionedItems: EnrichedShoppingListItem[] = [];

  for (const item of items) {
    if (item.sectionId && sectionById.has(item.sectionId)) {
      const list = itemsBySectionId.get(item.sectionId) ?? [];
      list.push(item);
      itemsBySectionId.set(item.sectionId, list);
    } else {
      unsectionedItems.push(item);
    }
  }
  unsectionedItems.sort(compareItems);

  const breadcrumbBySectionId = new Map<string, string>();
  const visited = new Set<string>();

  function buildNode(
    section: ShoppingListSection,
    depth: number,
    parentBreadcrumb: string | null,
  ): ShoppingListSectionNode {
    visited.add(section.id);
    const breadcrumb = parentBreadcrumb
      ? `${parentBreadcrumb} › ${section.name}`
      : section.name;
    breadcrumbBySectionId.set(section.id, breadcrumb);

    const directItems = (itemsBySectionId.get(section.id) ?? [])
      .map((item) => ({ ...item, sectionBreadcrumb: breadcrumb }))
      .sort(compareItems);

    const rawChildren = childrenByParentId.get(section.id) ?? [];
    const children: ShoppingListSectionNode[] = [];
    for (const child of rawChildren) {
      if (!visited.has(child.id)) {
        children.push(buildNode(child, depth + 1, breadcrumb));
      }
    }

    let totalItemsCount = directItems.length;
    let checkedItemsCount = directItems.filter((i) => i.isChecked).length;
    let estimatedSubtotal = directItems.reduce(
      (sum, item) =>
        !item.isChecked && item.estimatedLineTotal !== null
          ? sum + item.estimatedLineTotal
          : sum,
      0,
    );

    for (const child of children) {
      totalItemsCount += child.totalItemsCount;
      checkedItemsCount += child.checkedItemsCount;
      estimatedSubtotal += child.estimatedSubtotal;
    }

    return {
      id: section.id,
      shoppingListId: section.shopping_list_id,
      parentSectionId: section.parent_section_id,
      name: section.name,
      sortOrder: section.sort_order,
      depth,
      breadcrumb,
      items: directItems,
      children,
      directItemsCount: directItems.length,
      totalItemsCount,
      checkedItemsCount,
      estimatedSubtotal: round2(estimatedSubtotal),
    };
  }

  const rootSections = childrenByParentId.get(null) ?? [];
  const tree: ShoppingListSectionNode[] = [];
  for (const root of rootSections) {
    if (!visited.has(root.id)) {
      tree.push(buildNode(root, 0, null));
    }
  }

  // Fallback por si existiera algún ciclo huérfano previo en base de datos
  for (const section of sortedSections) {
    if (!visited.has(section.id)) {
      tree.push(buildNode(section, 0, null));
    }
  }

  return { tree, unsectionedItems, breadcrumbBySectionId };
}

/**
 * Agrupa los ítems pendientes por supermercado efectivo para el Modo Supermercado
 * y separa los ítems ya marcados en `checkedItems`.
 */
export function groupItemsForSupermarketMode(
  items: EnrichedShoppingListItem[],
  options: { preferredSupermarketId?: string | null } = {},
): {
  supermarketGroups: SupermarketAisleGroup[];
  checkedItems: EnrichedShoppingListItem[];
} {
  const checkedItems: EnrichedShoppingListItem[] = [];
  const byStore = new Map<
    string,
    { supermarket: SupermarketRef | null; items: EnrichedShoppingListItem[] }
  >();

  for (const item of items) {
    if (item.isChecked) {
      checkedItems.push(item);
      continue;
    }

    const market = item.effectiveSupermarket;
    const key = market ? market.id : 'unassigned';
    const existing = byStore.get(key) ?? {
      supermarket: market,
      items: [],
    };
    existing.items.push(item);
    byStore.set(key, existing);
  }

  const preferredId = options.preferredSupermarketId ?? null;

  const supermarketGroups: SupermarketAisleGroup[] = Array.from(
    byStore.entries(),
  )
    .map(([key, bucket]) => {
      const sortedItems = [...bucket.items].sort((a, b) => {
        const aPath = a.sectionBreadcrumb ?? '\uffff';
        const bPath = b.sectionBreadcrumb ?? '\uffff';
        if (aPath !== bPath) {
          return aPath.localeCompare(bPath, 'es');
        }
        if (a.sortOrder !== b.sortOrder) {
          return a.sortOrder - b.sortOrder;
        }
        return a.displayName.localeCompare(b.displayName, 'es');
      });

      const estimatedSubtotal = round2(
        sortedItems.reduce(
          (sum, item) =>
            item.estimatedLineTotal !== null
              ? sum + item.estimatedLineTotal
              : sum,
          0,
        ),
      );

      return {
        key,
        supermarket: bucket.supermarket,
        label: bucket.supermarket
          ? bucket.supermarket.name
          : 'Sin supermercado asignado',
        items: sortedItems,
        pendingCount: sortedItems.length,
        estimatedSubtotal,
      };
    })
    .sort((a, b) => {
      if (preferredId) {
        if (a.supermarket?.id === preferredId && b.supermarket?.id !== preferredId) {
          return -1;
        }
        if (b.supermarket?.id === preferredId && a.supermarket?.id !== preferredId) {
          return 1;
        }
      }
      if (a.key === 'unassigned' && b.key !== 'unassigned') {
        return 1;
      }
      if (b.key === 'unassigned' && a.key !== 'unassigned') {
        return -1;
      }
      if (b.pendingCount !== a.pendingCount) {
        return b.pendingCount - a.pendingCount;
      }
      return a.label.localeCompare(b.label, 'es');
    });

  checkedItems.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  return { supermarketGroups, checkedItems };
}

export function computeShoppingListTotals(
  items: EnrichedShoppingListItem[],
): ShoppingListTotals {
  let pendingItemsCount = 0;
  let checkedItemsCount = 0;
  let pricedPendingCount = 0;
  let unpricedPendingCount = 0;
  let estimatedTotal = 0;
  let sharedTotal = 0;
  let personalTotal = 0;

  for (const item of items) {
    if (item.isChecked) {
      checkedItemsCount += 1;
      continue;
    }

    pendingItemsCount += 1;
    if (item.estimatedLineTotal !== null) {
      pricedPendingCount += 1;
      estimatedTotal += item.estimatedLineTotal;
      if (item.expenseScope === 'personal') {
        personalTotal += item.estimatedLineTotal;
      } else {
        sharedTotal += item.estimatedLineTotal;
      }
    } else {
      unpricedPendingCount += 1;
    }
  }

  return {
    totalItemsCount: items.length,
    pendingItemsCount,
    checkedItemsCount,
    pricedPendingCount,
    unpricedPendingCount,
    estimatedTotal: round2(estimatedTotal),
    sharedTotal: round2(sharedTotal),
    personalTotal: round2(personalTotal),
  };
}

async function touchShoppingList(
  listId: string,
  deps: ServiceDeps,
): Promise<void> {
  try {
    await deps.supabase
      .from('shopping_lists')
      .update({ updated_at: (deps.now ?? new Date()).toISOString() })
      .eq('id', listId);
  } catch {
    // Best-effort timestamp touch.
  }
}

function isRlsForbiddenError(error: { code?: string; message?: string } | null): boolean {
  if (!error) {
    return false;
  }
  return (
    error.code === '42501' ||
    /row-level security|permission denied/i.test(error.message ?? '')
  );
}

async function assertUserCanEditAccessibleList(
  userId: string,
  list: ShoppingList,
  deps: ServiceDeps,
): Promise<void> {
  if (list.user_id === userId) {
    return;
  }
  const { data, error } = await deps.supabase
    .from('shopping_list_members')
    .select('role')
    .eq('shopping_list_id', list.id)
    .eq('user_id', userId)
    .maybeSingle();

  if (error) {
    throw new ShoppingListServiceError(
      `Error verificando permisos de edición en la lista: ${error.message}`,
      500,
    );
  }
  const role = (data?.role ?? null) as ShoppingListRole | null;
  if (!canRoleEditList(role)) {
    throw new ShoppingListServiceError(
      'Tu rol en esta lista es de solo lectura (viewer).',
      403,
    );
  }
}

async function fetchAccessibleListOrThrow(
  listId: string,
  deps: ServiceDeps,
): Promise<ShoppingList> {
  if (!isValidUuid(listId)) {
    throw new ShoppingListServiceError('Identificador de lista inválido.', 400);
  }

  const { data, error } = await deps.supabase
    .from('shopping_lists')
    .select('*')
    .eq('id', listId)
    .maybeSingle();

  if (error) {
    throw new ShoppingListServiceError(
      `Error consultando la lista: ${error.message}`,
      500,
    );
  }
  if (!data) {
    throw new ShoppingListServiceError('Lista de compra no encontrada.', 404);
  }

  return data as ShoppingList;
}

async function assertSectionBelongsToList(
  listId: string,
  sectionId: string,
  deps: ServiceDeps,
): Promise<ShoppingListSection> {
  const { data, error } = await deps.supabase
    .from('shopping_list_sections')
    .select('*')
    .eq('id', sectionId)
    .eq('shopping_list_id', listId)
    .maybeSingle();

  if (error) {
    throw new ShoppingListServiceError(
      `Error verificando la sección: ${error.message}`,
      500,
    );
  }
  if (!data) {
    throw new ShoppingListServiceError(
      'La sección indicada no existe en esta lista.',
      400,
    );
  }

  return data as ShoppingListSection;
}

async function fetchTrendsInChunks(
  postalCode: string,
  productIds: string[],
  deps: ServiceDeps,
): Promise<Map<string, ProductPriceTrendRow>> {
  const trendByProductId = new Map<string, ProductPriceTrendRow>();
  if (productIds.length === 0) {
    return trendByProductId;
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
      if (!trendByProductId.has(row.supermarket_product_id)) {
        trendByProductId.set(row.supermarket_product_id, row);
      }
    }
  }

  return trendByProductId;
}

/**
 * Lista todas las listas accesibles por el usuario (propias y compartidas bajo RLS)
 * junto con los supermercados y grupos disponibles para crear nuevas listas.
 */
export async function listUserShoppingLists(
  userId: string,
  params: { postalCode?: string; includeArchived?: boolean } = {},
  deps: ServiceDeps,
): Promise<ShoppingListsOverview> {
  const { supabase } = deps;
  const postalCode =
    params.postalCode && isValidPostalCode(params.postalCode)
      ? params.postalCode.trim()
      : DEFAULT_POSTAL_CODE;

  let listsQuery = supabase
    .from('shopping_lists')
    .select('*')
    .order('is_archived', { ascending: true })
    .order('updated_at', { ascending: false });

  if (!params.includeArchived) {
    listsQuery = listsQuery.eq('is_archived', false);
  }

  const [listsRes, marketsRes, groups] = await Promise.all([
    listsQuery,
    supabase.from('supermarkets').select('id, slug, name').order('name'),
    listUserCustomCategories(userId, { postalCode }, deps),
  ]);

  if (listsRes.error) {
    throw new ShoppingListServiceError(
      `Error cargando tus listas de compra: ${listsRes.error.message}`,
      500,
    );
  }
  if (marketsRes.error) {
    throw new ShoppingListServiceError(
      `Error cargando supermercados: ${marketsRes.error.message}`,
      500,
    );
  }

  const rawLists = (listsRes.data ?? []) as ShoppingList[];
  const supermarkets: SupermarketRef[] = (marketsRes.data ?? []).map((m) => ({
    id: m.id,
    slug: m.slug,
    name: m.name,
  }));
  const marketById = new Map(supermarkets.map((m) => [m.id, m]));
  const groupById = new Map(groups.map((g) => [g.id, g]));

  const sectionCountByList = new Map<string, number>();
  const totalCountByList = new Map<string, number>();
  const checkedCountByList = new Map<string, number>();
  const membersByList = new Map<string, Array<{ user_id: string; role: ShoppingListRole }>>();

  if (rawLists.length > 0) {
    const listIds = rawLists.map((l) => l.id);
    const [sectionsRes, itemsRes, membersRes] = await Promise.all([
      supabase
        .from('shopping_list_sections')
        .select('id, shopping_list_id')
        .in('shopping_list_id', listIds),
      supabase
        .from('shopping_list_items')
        .select('id, shopping_list_id, is_checked')
        .in('shopping_list_id', listIds),
      supabase
        .from('shopping_list_members')
        .select('shopping_list_id, user_id, role')
        .in('shopping_list_id', listIds),
    ]);

    for (const sec of sectionsRes.data ?? []) {
      sectionCountByList.set(
        sec.shopping_list_id,
        (sectionCountByList.get(sec.shopping_list_id) ?? 0) + 1,
      );
    }
    for (const item of itemsRes.data ?? []) {
      totalCountByList.set(
        item.shopping_list_id,
        (totalCountByList.get(item.shopping_list_id) ?? 0) + 1,
      );
      if (item.is_checked) {
        checkedCountByList.set(
          item.shopping_list_id,
          (checkedCountByList.get(item.shopping_list_id) ?? 0) + 1,
        );
      }
    }
    for (const m of membersRes.data ?? []) {
      const bucket = membersByList.get(m.shopping_list_id) ?? [];
      bucket.push({ user_id: m.user_id, role: m.role as ShoppingListRole });
      membersByList.set(m.shopping_list_id, bucket);
    }
  }

  const lists: ShoppingListSummary[] = rawLists.map((list) => {
    const total = totalCountByList.get(list.id) ?? 0;
    const checked = checkedCountByList.get(list.id) ?? 0;
    const market = list.supermarket_id
      ? marketById.get(list.supermarket_id) ?? null
      : null;
    const cat = list.custom_category_id
      ? groupById.get(list.custom_category_id) ?? null
      : null;
    const listMembers = membersByList.get(list.id) ?? [];
    const currentUserRole =
      resolveEffectiveListRole({
        listOwnerId: list.user_id,
        currentUserId: userId,
        memberRows: listMembers,
      }) ?? 'viewer';
    const nonOwnerMemberIds = new Set(
      listMembers
        .filter((m) => m.user_id !== list.user_id)
        .map((m) => m.user_id),
    );

    return {
      id: list.id,
      userId: list.user_id,
      isOwner: list.user_id === userId,
      currentUserRole,
      canEdit: canRoleEditList(currentUserRole),
      memberCount: 1 + nonOwnerMemberIds.size,
      name: list.name,
      listMode: list.list_mode,
      supermarketId: list.supermarket_id,
      customCategoryId: list.custom_category_id,
      isArchived: list.is_archived,
      createdAt: list.created_at,
      updatedAt: list.updated_at,
      supermarket: market,
      category: cat
        ? { id: cat.id, name: cat.name, colorHex: cat.colorHex }
        : null,
      sectionCount: sectionCountByList.get(list.id) ?? 0,
      totalItemsCount: total,
      checkedItemsCount: checked,
      pendingItemsCount: Math.max(0, total - checked),
    };
  });

  return {
    postalCode,
    lists,
    supermarkets,
    groups,
  };
}

export async function createShoppingList(
  userId: string,
  input: ShoppingListInput & { preloadCategoryItems?: boolean },
  deps: ServiceDeps,
): Promise<ShoppingList> {
  const validated = validateShoppingListInput(input);

  if (validated.list_mode === 'supermarket' && validated.supermarket_id) {
    const { data: market, error: marketErr } = await deps.supabase
      .from('supermarkets')
      .select('id')
      .eq('id', validated.supermarket_id)
      .maybeSingle();

    if (marketErr) {
      throw new ShoppingListServiceError(
        `Error validando el supermercado: ${marketErr.message}`,
        500,
      );
    }
    if (!market) {
      throw new ShoppingListServiceError(
        'El supermercado seleccionado no existe.',
        400,
      );
    }
  }

  let selectedCategory: CustomCategory | null = null;
  if (validated.list_mode === 'category' && validated.custom_category_id) {
    const { data: cat, error: catErr } = await deps.supabase
      .from('custom_categories')
      .select('*')
      .eq('id', validated.custom_category_id)
      .eq('user_id', userId)
      .maybeSingle();

    if (catErr) {
      throw new ShoppingListServiceError(
        `Error validando el grupo seleccionado: ${catErr.message}`,
        500,
      );
    }
    if (!cat) {
      throw new ShoppingListServiceError(
        'El grupo o categoría seleccionada no existe.',
        400,
      );
    }
    selectedCategory = cat as CustomCategory;
  }

  const payload: ShoppingListInsert = {
    user_id: userId,
    ...validated,
  };

  const { data, error } = await deps.supabase
    .from('shopping_lists')
    .insert(payload)
    .select('*')
    .single();

  if (error || !data) {
    throw new ShoppingListServiceError(
      `No se pudo crear la lista: ${error?.message ?? 'respuesta vacía'}`,
      500,
    );
  }

  const createdList = data as ShoppingList;

  // Precarga opcional en listas de modo categoría: añade subgrupos hijos o el propio grupo
  if (
    validated.list_mode === 'category' &&
    selectedCategory &&
    input.preloadCategoryItems !== false
  ) {
    const { data: childCats } = await deps.supabase
      .from('custom_categories')
      .select('id, name, is_substitute_group, sort_order')
      .eq('user_id', userId)
      .eq('parent_id', selectedCategory.id)
      .order('sort_order', { ascending: true });

    const targets =
      childCats && childCats.length > 0
        ? childCats
        : selectedCategory.is_substitute_group
          ? [selectedCategory]
          : [];

    if (targets.length > 0) {
      const itemsToInsert: ShoppingListItemInsert[] = targets.map(
        (target, index) => ({
          user_id: userId,
          shopping_list_id: createdList.id,
          custom_category_id: target.id,
          custom_label: target.name,
          quantity: 1,
          quantity_unit: 'ud',
          expense_scope: 'shared',
          sort_order: index,
        }),
      );

      await deps.supabase.from('shopping_list_items').insert(itemsToInsert);
    }
  }

  return createdList;
}

export async function updateShoppingList(
  userId: string,
  listId: string,
  patch: Partial<ShoppingListInput>,
  deps: ServiceDeps,
): Promise<ShoppingList> {
  const existing = await fetchAccessibleListOrThrow(listId, deps);

  const merged = validateShoppingListInput({
    name: patch.name !== undefined ? patch.name : existing.name,
    listMode: patch.listMode !== undefined ? patch.listMode : existing.list_mode,
    supermarketId:
      patch.supermarketId !== undefined
        ? patch.supermarketId
        : existing.supermarket_id,
    customCategoryId:
      patch.customCategoryId !== undefined
        ? patch.customCategoryId
        : existing.custom_category_id,
    isArchived:
      patch.isArchived !== undefined ? patch.isArchived : existing.is_archived,
  });

  if (merged.list_mode === 'category' && merged.custom_category_id) {
    const { data: cat } = await deps.supabase
      .from('custom_categories')
      .select('id')
      .eq('id', merged.custom_category_id)
      .eq('user_id', userId)
      .maybeSingle();
    if (!cat && merged.custom_category_id !== existing.custom_category_id) {
      throw new ShoppingListServiceError(
        'El grupo o categoría seleccionada no existe.',
        400,
      );
    }
  }

  const updatePayload: ShoppingListUpdate = {
    ...merged,
    updated_at: (deps.now ?? new Date()).toISOString(),
  };

  const { data, error } = await deps.supabase
    .from('shopping_lists')
    .update(updatePayload)
    .eq('id', listId)
    .select('*')
    .maybeSingle();

  if (error) {
    throw new ShoppingListServiceError(
      `No se pudo actualizar la lista: ${error.message}`,
      500,
    );
  }
  if (!data) {
    throw new ShoppingListServiceError(
      'No tienes permisos para editar esta lista.',
      403,
    );
  }

  return data as ShoppingList;
}

export async function deleteShoppingList(
  userId: string,
  listId: string,
  deps: ServiceDeps,
): Promise<void> {
  const existing = await fetchAccessibleListOrThrow(listId, deps);
  if (existing.user_id !== userId) {
    throw new ShoppingListServiceError(
      'Solo el propietario puede eliminar esta lista.',
      403,
    );
  }

  const { error } = await deps.supabase
    .from('shopping_lists')
    .delete()
    .eq('id', listId)
    .eq('user_id', userId);

  if (error) {
    throw new ShoppingListServiceError(
      `No se pudo eliminar la lista: ${error.message}`,
      500,
    );
  }
}

export async function createShoppingListSection(
  userId: string,
  listId: string,
  input: ListSectionInput,
  deps: ServiceDeps,
): Promise<ShoppingListSection> {
  await fetchAccessibleListOrThrow(listId, deps);
  const validated = validateListSectionInput(input);

  if (validated.parent_section_id) {
    await assertSectionBelongsToList(listId, validated.parent_section_id, deps);
  }

  const payload: ShoppingListSectionInsert = {
    user_id: userId,
    shopping_list_id: listId,
    ...validated,
  };

  const { data, error } = await deps.supabase
    .from('shopping_list_sections')
    .insert(payload)
    .select('*')
    .single();

  if (error || !data) {
    if (isRlsForbiddenError(error)) {
      throw new ShoppingListServiceError(
        'Tu rol en esta lista es de solo lectura (viewer).',
        403,
      );
    }
    throw new ShoppingListServiceError(
      `No se pudo crear la sección: ${error?.message ?? 'respuesta vacía'}`,
      500,
    );
  }

  await touchShoppingList(listId, deps);
  return data as ShoppingListSection;
}

export async function updateShoppingListSection(
  _userId: string,
  listId: string,
  sectionId: string,
  patch: Partial<ListSectionInput>,
  deps: ServiceDeps,
): Promise<ShoppingListSection> {
  await fetchAccessibleListOrThrow(listId, deps);
  if (!isValidUuid(sectionId)) {
    throw new ShoppingListServiceError(
      'Identificador de sección inválido.',
      400,
    );
  }

  const { data: allSections, error: sectionsErr } = await deps.supabase
    .from('shopping_list_sections')
    .select('*')
    .eq('shopping_list_id', listId);

  if (sectionsErr) {
    throw new ShoppingListServiceError(
      `Error cargando las secciones de la lista: ${sectionsErr.message}`,
      500,
    );
  }

  const sections = (allSections ?? []) as ShoppingListSection[];
  const existing = sections.find((s) => s.id === sectionId);
  if (!existing) {
    throw new ShoppingListServiceError('Sección no encontrada en esta lista.', 404);
  }

  const merged = validateListSectionInput({
    name: patch.name !== undefined ? patch.name : existing.name,
    parentSectionId:
      patch.parentSectionId !== undefined
        ? patch.parentSectionId
        : existing.parent_section_id,
    sortOrder:
      patch.sortOrder !== undefined ? patch.sortOrder : existing.sort_order,
  });

  if (merged.parent_section_id) {
    const parentInList = sections.some((s) => s.id === merged.parent_section_id);
    if (!parentInList) {
      throw new ShoppingListServiceError(
        'La sección padre indicada no pertenece a esta lista.',
        400,
      );
    }
    if (detectSectionCycle(sections, sectionId, merged.parent_section_id)) {
      throw new ShoppingListServiceError(
        'No se puede mover una sección dentro de sí misma ni de una de sus subsecciones.',
        400,
      );
    }
  }

  const updatePayload: ShoppingListSectionUpdate = {
    ...merged,
  };

  const { data, error } = await deps.supabase
    .from('shopping_list_sections')
    .update(updatePayload)
    .eq('id', sectionId)
    .eq('shopping_list_id', listId)
    .select('*')
    .maybeSingle();

  if (error) {
    throw new ShoppingListServiceError(
      `No se pudo actualizar la sección: ${error.message}`,
      500,
    );
  }
  if (!data) {
    throw new ShoppingListServiceError(
      'No tienes permisos para modificar esta sección.',
      403,
    );
  }

  await touchShoppingList(listId, deps);
  return data as ShoppingListSection;
}

export async function deleteShoppingListSection(
  userId: string,
  listId: string,
  sectionId: string,
  deps: ServiceDeps,
): Promise<void> {
  const list = await fetchAccessibleListOrThrow(listId, deps);
  await assertUserCanEditAccessibleList(userId, list, deps);
  if (!isValidUuid(sectionId)) {
    throw new ShoppingListServiceError(
      'Identificador de sección inválido.',
      400,
    );
  }

  const { error } = await deps.supabase
    .from('shopping_list_sections')
    .delete()
    .eq('id', sectionId)
    .eq('shopping_list_id', listId);

  if (error) {
    throw new ShoppingListServiceError(
      `No se pudo eliminar la sección: ${error.message}`,
      isRlsForbiddenError(error) ? 403 : 500,
    );
  }

  await touchShoppingList(listId, deps);
}

async function resolveSnapshotLabelForItem(
  userId: string,
  validated: {
    supermarket_product_id: string | null;
    custom_category_id: string | null;
    custom_label: string | null;
  },
  deps: ServiceDeps,
): Promise<string | null> {
  if (validated.custom_label) {
    return validated.custom_label;
  }

  if (validated.supermarket_product_id) {
    const { data: product, error } = await deps.supabase
      .from('supermarket_products')
      .select('id, raw_name')
      .eq('id', validated.supermarket_product_id)
      .maybeSingle();

    if (error) {
      throw new ShoppingListServiceError(
        `Error validando el producto: ${error.message}`,
        500,
      );
    }
    if (!product) {
      throw new ShoppingListServiceError(
        'El producto seleccionado no existe en el catálogo.',
        400,
      );
    }
    return product.raw_name.slice(0, 160);
  }

  if (validated.custom_category_id) {
    const { data: category, error } = await deps.supabase
      .from('custom_categories')
      .select('id, name')
      .eq('id', validated.custom_category_id)
      .eq('user_id', userId)
      .maybeSingle();

    if (error) {
      throw new ShoppingListServiceError(
        `Error validando el grupo de sustitutos: ${error.message}`,
        500,
      );
    }
    if (!category) {
      throw new ShoppingListServiceError(
        'El grupo de sustitutos seleccionado no existe.',
        400,
      );
    }
    return category.name.slice(0, 160);
  }

  return null;
}

export async function createShoppingListItem(
  userId: string,
  listId: string,
  input: ListItemInput,
  deps: ServiceDeps,
): Promise<ShoppingListItem> {
  await fetchAccessibleListOrThrow(listId, deps);
  const validated = validateListItemInput(input);

  if (validated.section_id) {
    await assertSectionBelongsToList(listId, validated.section_id, deps);
  }

  const snapshotLabel = await resolveSnapshotLabelForItem(
    userId,
    validated,
    deps,
  );

  const payload: ShoppingListItemInsert = {
    user_id: userId,
    shopping_list_id: listId,
    ...validated,
    assigned_to_user_id:
      validated.expense_scope === 'personal'
        ? validated.assigned_to_user_id ?? userId
        : null,
    custom_label: snapshotLabel,
  };

  const { data, error } = await deps.supabase
    .from('shopping_list_items')
    .insert(payload)
    .select('*')
    .single();

  if (error || !data) {
    if (isRlsForbiddenError(error)) {
      throw new ShoppingListServiceError(
        'Tu rol en esta lista es de solo lectura (viewer).',
        403,
      );
    }
    throw new ShoppingListServiceError(
      `No se pudo añadir el ítem a la lista: ${error?.message ?? 'respuesta vacía'}`,
      500,
    );
  }

  await touchShoppingList(listId, deps);
  return data as ShoppingListItem;
}

export async function updateShoppingListItem(
  userId: string,
  listId: string,
  itemId: string,
  patch: Partial<ListItemInput>,
  deps: ServiceDeps,
): Promise<ShoppingListItem> {
  await fetchAccessibleListOrThrow(listId, deps);
  if (!isValidUuid(itemId)) {
    throw new ShoppingListServiceError('Identificador de ítem inválido.', 400);
  }

  const { data: existing, error: fetchErr } = await deps.supabase
    .from('shopping_list_items')
    .select('*')
    .eq('id', itemId)
    .eq('shopping_list_id', listId)
    .maybeSingle();

  if (fetchErr) {
    throw new ShoppingListServiceError(
      `Error consultando el ítem: ${fetchErr.message}`,
      500,
    );
  }
  if (!existing) {
    throw new ShoppingListServiceError('Ítem no encontrado en esta lista.', 404);
  }

  const sourceChanged =
    patch.supermarketProductId !== undefined ||
    patch.customCategoryId !== undefined;

  const merged = validateListItemInput({
    sectionId:
      patch.sectionId !== undefined ? patch.sectionId : existing.section_id,
    supermarketProductId:
      patch.supermarketProductId !== undefined
        ? patch.supermarketProductId
        : existing.supermarket_product_id,
    customCategoryId:
      patch.customCategoryId !== undefined
        ? patch.customCategoryId
        : existing.custom_category_id,
    customLabel:
      patch.customLabel !== undefined
        ? patch.customLabel
        : sourceChanged
          ? null
          : existing.custom_label,
    quantity: patch.quantity !== undefined ? patch.quantity : existing.quantity,
    quantityUnit:
      patch.quantityUnit !== undefined
        ? patch.quantityUnit
        : existing.quantity_unit,
    lockedSupermarketId:
      patch.lockedSupermarketId !== undefined
        ? patch.lockedSupermarketId
        : existing.locked_supermarket_id,
    expenseScope:
      patch.expenseScope !== undefined
        ? patch.expenseScope
        : existing.expense_scope,
    assignedToUserId:
      patch.assignedToUserId !== undefined
        ? patch.assignedToUserId
        : existing.assigned_to_user_id,
    isChecked:
      patch.isChecked !== undefined ? patch.isChecked : existing.is_checked,
    sortOrder:
      patch.sortOrder !== undefined ? patch.sortOrder : existing.sort_order,
    notes: patch.notes !== undefined ? patch.notes : existing.notes,
  });

  if (merged.section_id && merged.section_id !== existing.section_id) {
    await assertSectionBelongsToList(listId, merged.section_id, deps);
  }

  const snapshotLabel = await resolveSnapshotLabelForItem(userId, merged, deps);

  const updatePayload: ShoppingListItemUpdate = {
    ...merged,
    assigned_to_user_id:
      merged.expense_scope === 'personal'
        ? merged.assigned_to_user_id ?? existing.assigned_to_user_id ?? userId
        : null,
    custom_label: snapshotLabel,
    updated_at: (deps.now ?? new Date()).toISOString(),
  };

  const { data, error } = await deps.supabase
    .from('shopping_list_items')
    .update(updatePayload)
    .eq('id', itemId)
    .eq('shopping_list_id', listId)
    .select('*')
    .maybeSingle();

  if (error) {
    throw new ShoppingListServiceError(
      `No se pudo actualizar el ítem: ${error.message}`,
      500,
    );
  }
  if (!data) {
    throw new ShoppingListServiceError(
      'No tienes permisos para modificar este ítem.',
      403,
    );
  }

  await touchShoppingList(listId, deps);
  return data as ShoppingListItem;
}

export async function deleteShoppingListItem(
  userId: string,
  listId: string,
  itemId: string,
  deps: ServiceDeps,
): Promise<void> {
  const list = await fetchAccessibleListOrThrow(listId, deps);
  await assertUserCanEditAccessibleList(userId, list, deps);
  if (!isValidUuid(itemId)) {
    throw new ShoppingListServiceError('Identificador de ítem inválido.', 400);
  }

  const { error } = await deps.supabase
    .from('shopping_list_items')
    .delete()
    .eq('id', itemId)
    .eq('shopping_list_id', listId);

  if (error) {
    throw new ShoppingListServiceError(
      `No se pudo eliminar el ítem: ${error.message}`,
      isRlsForbiddenError(error) ? 403 : 500,
    );
  }

  await touchShoppingList(listId, deps);
}

export async function resetCheckedShoppingListItems(
  userId: string,
  listId: string,
  deps: ServiceDeps,
): Promise<void> {
  const list = await fetchAccessibleListOrThrow(listId, deps);
  await assertUserCanEditAccessibleList(userId, list, deps);

  const { error } = await deps.supabase
    .from('shopping_list_items')
    .update({
      is_checked: false,
      updated_at: (deps.now ?? new Date()).toISOString(),
    })
    .eq('shopping_list_id', listId)
    .eq('is_checked', true);

  if (error) {
    throw new ShoppingListServiceError(
      `No se pudieron desmarcar los ítems completados: ${error.message}`,
      isRlsForbiddenError(error) ? 403 : 500,
    );
  }

  await touchShoppingList(listId, deps);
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

/**
 * Carga el detalle completo de una lista de compra en `/listas/[id]` con:
 * árbol de subsecciones anidadas, resolución de ítems duales (producto concreto vs.
 * grupo de sustitutos con `evaluateSubstituteEligibility`), agrupación para Modo
 * Supermercado y subtotales Común/Personal.
 */
export async function fetchShoppingListDetail(
  params: {
    userId: string;
    listId: string;
    postalCode?: string;
    currentUserEmail?: string | null;
  },
  deps: CollaborationServiceDeps,
): Promise<ShoppingListDetail | null> {
  const { supabase, now = new Date() } = deps;
  const { userId, listId } = params;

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
    availableGroups,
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
    listUserCustomCategories(userId, { postalCode }, deps),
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
  const groupSummaryById = new Map(availableGroups.map((g) => [g.id, g]));

  // Recoger todos los custom_category_id referenciados por ítems o cabecera de la lista
  // (incluye grupos de otros colaboradores autorizados mediante private.can_read_shared_category)
  const referencedCategoryIds = Array.from(
    new Set(
      [
        list.custom_category_id,
        ...rawItems.map((i) => i.custom_category_id),
      ].filter((id): id is string => Boolean(id)),
    ),
  );

  const sharedCategoriesById = new Map<string, CustomCategory>();
  const categoryItemsByCategoryId = new Map<string, CustomCategoryItem[]>();
  const allProductIdsSet = new Set<string>();

  for (const item of rawItems) {
    if (item.supermarket_product_id) {
      allProductIdsSet.add(item.supermarket_product_id);
    }
  }

  if (referencedCategoryIds.length > 0) {
    const [catsRes, catItemRes] = await Promise.all([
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
      sharedCategoriesById.set(cat.id, cat);
    }
    for (const row of (catItemRes.data ?? []) as CustomCategoryItem[]) {
      const bucket =
        categoryItemsByCategoryId.get(row.custom_category_id) ?? [];
      bucket.push(row);
      categoryItemsByCategoryId.set(row.custom_category_id, bucket);
      allProductIdsSet.add(row.supermarket_product_id);
    }
  }

  const productsById = new Map<string, ProductRow>();
  const siblingProductsByCanonicalAndMarket = new Map<string, ProductRow>();

  if (allProductIdsSet.size > 0) {
    const { data: prodRows } = await supabase
      .from('supermarket_products')
      .select(
        'id, supermarket_id, raw_name, brand, canonical_product_id, image_url, product_url, net_quantity, unit_type',
      )
      .in('id', Array.from(allProductIdsSet));

    const canonicalIdsForLockedLookup = new Set<string>();
    for (const row of (prodRows ?? []) as ProductRow[]) {
      productsById.set(row.id, row);
    }

    // Si algún ítem de producto concreto tiene locked_supermarket_id distinto a su SKU, buscar hermano canónico
    for (const item of rawItems) {
      if (item.supermarket_product_id && item.locked_supermarket_id) {
        const prod = productsById.get(item.supermarket_product_id);
        if (
          prod?.canonical_product_id &&
          prod.supermarket_id !== item.locked_supermarket_id
        ) {
          canonicalIdsForLockedLookup.add(prod.canonical_product_id);
        }
      }
    }

    if (canonicalIdsForLockedLookup.size > 0) {
      const { data: siblingRows } = await supabase
        .from('supermarket_products')
        .select(
          'id, supermarket_id, raw_name, brand, canonical_product_id, image_url, product_url, net_quantity, unit_type',
        )
        .in('canonical_product_id', Array.from(canonicalIdsForLockedLookup));

      for (const sib of (siblingRows ?? []) as ProductRow[]) {
        productsById.set(sib.id, sib);
        allProductIdsSet.add(sib.id);
        if (sib.canonical_product_id && sib.supermarket_id) {
          const key = `${sib.canonical_product_id}:${sib.supermarket_id}`;
          if (!siblingProductsByCanonicalAndMarket.has(key)) {
            siblingProductsByCanonicalAndMarket.set(key, sib);
          }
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
            'id, supermarket_product_id, store_zone_id, price, unit_price, valid_until, source_updated_at, recorded_at',
          )
          .in('store_zone_id', zoneIds)
          .in('supermarket_product_id', allProductIds)
          .or(`valid_until.is.null,valid_until.gte.${nowIso}`)
          .order('recorded_at', { ascending: false })
      : Promise.resolve({ data: [], error: null }),
    fetchTrendsInChunks(postalCode, allProductIds, deps),
  ]);

  const latestPrices = selectLatestPriceRecords(priceRes.data ?? [], now);

  function buildProductPriceSnapshot(product: ProductRow): {
    currentPrice: number | null;
    currentUnitPrice: number | null;
    isRecentDrop: boolean;
    is30dLow: boolean;
    isShrinkflation: boolean;
  } {
    const zoneId = product.supermarket_id
      ? zoneByMarketId.get(product.supermarket_id)
      : undefined;
    const latest = zoneId
      ? latestPrices.get(`${product.id}:${zoneId}`)
      : undefined;
    const trend = trendByProductId.get(product.id);

    return {
      currentPrice:
        toFiniteNumber(latest?.price) ?? toFiniteNumber(trend?.current_price),
      currentUnitPrice:
        toFiniteNumber(latest?.unit_price) ??
        toFiniteNumber(trend?.current_unit_price),
      isRecentDrop: Boolean(trend?.is_recent_drop),
      is30dLow: Boolean(trend?.is_30d_low),
      isShrinkflation: Boolean(trend?.is_shrinkflation),
    };
  }

  const enrichedItems: EnrichedShoppingListItem[] = rawItems.map((item) => {
    const quantity = toFiniteNumber(item.quantity) ?? 1;
    const lockedSupermarket = item.locked_supermarket_id
      ? marketById.get(item.locked_supermarket_id) ?? null
      : null;

    // 1. Ítem de grupo de sustitutos
    if (item.custom_category_id) {
      const groupSummary = groupSummaryById.get(item.custom_category_id) ?? null;
      const sharedCat = sharedCategoriesById.get(item.custom_category_id) ?? null;
      const groupMeta: CategoryRef | null = groupSummary
        ? {
            id: groupSummary.id,
            name: groupSummary.name,
            colorHex: groupSummary.colorHex ?? DEFAULT_CATEGORY_COLOR,
            maxPackSize: groupSummary.maxPackSize,
            isNonPerishable: groupSummary.isNonPerishable,
          }
        : sharedCat
          ? {
              id: sharedCat.id,
              name: sharedCat.name,
              colorHex: sharedCat.color_hex ?? DEFAULT_CATEGORY_COLOR,
              maxPackSize: toFiniteNumber(sharedCat.max_pack_size),
              isNonPerishable: sharedCat.is_non_perishable,
            }
          : null;

      const rawCatItems =
        categoryItemsByCategoryId.get(item.custom_category_id) ?? [];
      const candidates: SubstituteCandidateInput[] = [];

      for (const catItem of rawCatItems) {
        const prod = productsById.get(catItem.supermarket_product_id);
        if (!prod || !prod.supermarket_id) {
          continue;
        }
        const market = marketById.get(prod.supermarket_id);
        if (!market) {
          continue;
        }
        const snap = buildProductPriceSnapshot(prod);
        candidates.push({
          productId: prod.id,
          rawName: prod.raw_name,
          brand: prod.brand,
          imageUrl: prod.image_url,
          productUrl: prod.product_url,
          netQuantity: toFiniteNumber(prod.net_quantity),
          unitType: prod.unit_type,
          qualityTier: catItem.quality_tier,
          maxAcceptableUnitPrice: toFiniteNumber(
            catItem.max_acceptable_unit_price,
          ),
          currentPrice: snap.currentPrice,
          currentUnitPrice: snap.currentUnitPrice,
          isRecentDrop: snap.isRecentDrop,
          is30dLow: snap.is30dLow,
          isShrinkflation: snap.isShrinkflation,
          supermarket: market,
        });
      }

      const targetSupermarketId =
        item.locked_supermarket_id ??
        (list.list_mode === 'supermarket' ? list.supermarket_id : null);

      const resolution = resolveSubstituteGroupForListItem({
        candidates,
        excludedProductIds,
        maxPackSize: groupMeta?.maxPackSize ?? null,
        targetSupermarketId,
      });

      const pricing = computeListItemPricing({
        quantity,
        quantityUnit: item.quantity_unit,
        currentPrice: resolution.resolvedOffer?.currentPrice ?? null,
        currentUnitPrice: resolution.resolvedOffer?.currentUnitPrice ?? null,
        productNetQuantity: resolution.resolvedOffer?.netQuantity ?? null,
        productUnitType: resolution.resolvedOffer?.unitType ?? null,
      });

      const effectiveSupermarket =
        resolution.resolvedOffer?.supermarket ?? lockedSupermarket ?? null;

      return {
        id: item.id,
        userId: item.user_id,
        shoppingListId: item.shopping_list_id,
        sectionId: item.section_id,
        sectionBreadcrumb: null,
        supermarketProductId: null,
        customCategoryId: item.custom_category_id,
        customLabel: item.custom_label,
        kind: 'substitute_group',
        displayName:
          groupMeta?.name ?? item.custom_label ?? 'Grupo de sustitutos',
        quantity,
        quantityUnit: item.quantity_unit,
        lockedSupermarketId: item.locked_supermarket_id,
        lockedSupermarket,
        expenseScope: item.expense_scope,
        assignedToUserId: item.assigned_to_user_id,
        effectiveAssignedUserId:
          item.expense_scope === 'personal'
            ? item.assigned_to_user_id ?? item.user_id
            : null,
        isChecked: item.is_checked,
        sortOrder: item.sort_order,
        notes: item.notes,
        createdAt: item.created_at,
        updatedAt: item.updated_at,
        groupMeta,
        resolvedOffer: resolution.resolvedOffer,
        alternativeOffers: resolution.alternativeOffers,
        eligibleSubstituteCount: resolution.eligibleCount,
        totalSubstituteCount: resolution.totalCount,
        matchesTargetSupermarket: resolution.matchesTargetSupermarket,
        estimatedPacks: pricing.estimatedPacks,
        estimatedLineTotal: pricing.estimatedLineTotal,
        effectiveSupermarket,
      };
    }

    // 2. Ítem de producto concreto
    if (item.supermarket_product_id) {
      const baseProd = productsById.get(item.supermarket_product_id) ?? null;
      let activeProd = baseProd;
      let matchesTargetSupermarket = true;

      const targetSupermarketId =
        item.locked_supermarket_id ??
        (list.list_mode === 'supermarket' ? list.supermarket_id : null);

      if (
        baseProd &&
        targetSupermarketId &&
        baseProd.supermarket_id !== targetSupermarketId
      ) {
        const sibling = baseProd.canonical_product_id
          ? siblingProductsByCanonicalAndMarket.get(
              `${baseProd.canonical_product_id}:${targetSupermarketId}`,
            )
          : undefined;

        if (sibling) {
          activeProd = sibling;
          matchesTargetSupermarket = true;
        } else {
          matchesTargetSupermarket = false;
        }
      }

      const market = activeProd?.supermarket_id
        ? marketById.get(activeProd.supermarket_id) ?? null
        : null;

      let resolvedOffer: ResolvedItemOffer | null = null;
      if (activeProd && market) {
        const snap = buildProductPriceSnapshot(activeProd);
        const netQuantity = toFiniteNumber(activeProd.net_quantity);
        resolvedOffer = {
          productId: activeProd.id,
          rawName: activeProd.raw_name,
          brand: activeProd.brand,
          imageUrl: activeProd.image_url,
          productUrl: activeProd.product_url,
          formattedFormat: formatNetQuantity(netQuantity, activeProd.unit_type),
          netQuantity,
          unitType: activeProd.unit_type,
          currentPrice: snap.currentPrice,
          currentUnitPrice: snap.currentUnitPrice,
          isRecentDrop: snap.isRecentDrop,
          is30dLow: snap.is30dLow,
          isShrinkflation: snap.isShrinkflation,
          qualityTier: null,
          supermarket: market,
        };
      }

      const pricing = computeListItemPricing({
        quantity,
        quantityUnit: item.quantity_unit,
        currentPrice: resolvedOffer?.currentPrice ?? null,
        currentUnitPrice: resolvedOffer?.currentUnitPrice ?? null,
        productNetQuantity: resolvedOffer?.netQuantity ?? null,
        productUnitType: resolvedOffer?.unitType ?? null,
      });

      return {
        id: item.id,
        userId: item.user_id,
        shoppingListId: item.shopping_list_id,
        sectionId: item.section_id,
        sectionBreadcrumb: null,
        supermarketProductId: item.supermarket_product_id,
        customCategoryId: null,
        customLabel: item.custom_label,
        kind: 'product',
        displayName:
          activeProd?.raw_name ?? item.custom_label ?? 'Producto del catálogo',
        quantity,
        quantityUnit: item.quantity_unit,
        lockedSupermarketId: item.locked_supermarket_id,
        lockedSupermarket,
        expenseScope: item.expense_scope,
        assignedToUserId: item.assigned_to_user_id,
        effectiveAssignedUserId:
          item.expense_scope === 'personal'
            ? item.assigned_to_user_id ?? item.user_id
            : null,
        isChecked: item.is_checked,
        sortOrder: item.sort_order,
        notes: item.notes,
        createdAt: item.created_at,
        updatedAt: item.updated_at,
        groupMeta: null,
        resolvedOffer,
        alternativeOffers: [],
        eligibleSubstituteCount: resolvedOffer ? 1 : 0,
        totalSubstituteCount: resolvedOffer ? 1 : 0,
        matchesTargetSupermarket,
        estimatedPacks: pricing.estimatedPacks,
        estimatedLineTotal: pricing.estimatedLineTotal,
        effectiveSupermarket: resolvedOffer?.supermarket ?? lockedSupermarket,
      };
    }

    // 3. Ítem de etiqueta / texto libre
    const effectiveSupermarket =
      lockedSupermarket ??
      (list.list_mode === 'supermarket' && list.supermarket_id
        ? marketById.get(list.supermarket_id) ?? null
        : null);

    return {
      id: item.id,
      userId: item.user_id,
      shoppingListId: item.shopping_list_id,
      sectionId: item.section_id,
      sectionBreadcrumb: null,
      supermarketProductId: null,
      customCategoryId: null,
      customLabel: item.custom_label,
      kind: 'label',
      displayName: item.custom_label ?? 'Ítem libre',
      quantity,
      quantityUnit: item.quantity_unit,
      lockedSupermarketId: item.locked_supermarket_id,
      lockedSupermarket,
      expenseScope: item.expense_scope,
      assignedToUserId: item.assigned_to_user_id,
      effectiveAssignedUserId:
        item.expense_scope === 'personal'
          ? item.assigned_to_user_id ?? item.user_id
          : null,
      isChecked: item.is_checked,
      sortOrder: item.sort_order,
      notes: item.notes,
      createdAt: item.created_at,
      updatedAt: item.updated_at,
      groupMeta: null,
      resolvedOffer: null,
      alternativeOffers: [],
      eligibleSubstituteCount: 0,
      totalSubstituteCount: 0,
      matchesTargetSupermarket: true,
      estimatedPacks: null,
      estimatedLineTotal: null,
      effectiveSupermarket,
    };
  });

  const { tree: sectionTree, unsectionedItems, breadcrumbBySectionId } =
    buildShoppingListSectionTree(sections, enrichedItems);

  const itemsWithBreadcrumbs = enrichedItems.map((item) => ({
    ...item,
    sectionBreadcrumb: item.sectionId
      ? breadcrumbBySectionId.get(item.sectionId) ?? null
      : null,
  }));

  const { supermarketGroups, checkedItems } = groupItemsForSupermarketMode(
    itemsWithBreadcrumbs,
    {
      preferredSupermarketId:
        list.list_mode === 'supermarket' ? list.supermarket_id : null,
    },
  );

  const totals = computeShoppingListTotals(itemsWithBreadcrumbs);
  const expenseBreakdown = computeListItemsExpenseBreakdown(
    itemsWithBreadcrumbs,
    collaborators,
  );

  const targetSupermarket = list.supermarket_id
    ? marketById.get(list.supermarket_id) ?? null
    : null;
  const targetGroupSummary = list.custom_category_id
    ? groupSummaryById.get(list.custom_category_id) ?? null
    : null;
  const targetSharedCat = list.custom_category_id
    ? sharedCategoriesById.get(list.custom_category_id) ?? null
    : null;

  return {
    list,
    currentUserId: userId,
    isOwner: list.user_id === userId,
    currentUserRole,
    canEdit,
    collaborators,
    expenseBreakdown,
    postalCode,
    targetSupermarket,
    targetCategory: targetGroupSummary
      ? {
          id: targetGroupSummary.id,
          name: targetGroupSummary.name,
          colorHex: targetGroupSummary.colorHex,
        }
      : targetSharedCat
        ? {
            id: targetSharedCat.id,
            name: targetSharedCat.name,
            colorHex: targetSharedCat.color_hex ?? DEFAULT_CATEGORY_COLOR,
          }
        : null,
    sections,
    sectionTree,
    unsectionedItems,
    items: itemsWithBreadcrumbs,
    supermarketGroups,
    checkedItems,
    availableSupermarkets,
    availableGroups,
    totals,
  };
}
