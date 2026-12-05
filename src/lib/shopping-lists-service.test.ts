import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ShoppingList,
  ShoppingListSection,
  TypedSupabaseClient,
} from '@/lib/supabase';
import {
  buildShoppingListSectionTree,
  computeListItemPricing,
  computeShoppingListTotals,
  createShoppingList,
  createShoppingListItem,
  deleteShoppingList,
  detectSectionCycle,
  groupItemsForSupermarketMode,
  resolveSubstituteGroupForListItem,
  ShoppingListServiceError,
  updateShoppingListSection,
  validateListItemInput,
  validateListSectionInput,
  validateShoppingListInput,
  type EnrichedShoppingListItem,
  type SubstituteCandidateInput,
} from '@/lib/shopping-lists-service';

vi.mock('@/lib/auth', () => ({
  getOptionalUser: vi.fn(),
  createSupabaseServerClient: vi.fn(),
}));

import { GET as listsGet, POST as listsPost } from '@/app/api/lists/route';
import {
  PATCH as sectionsPatch,
  POST as sectionsPost,
} from '@/app/api/lists/[id]/sections/route';
import {
  DELETE as itemsDelete,
  PATCH as itemsPatch,
  POST as itemsPost,
} from '@/app/api/lists/[id]/items/route';
import { getOptionalUser } from '@/lib/auth';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '99999999-9999-4999-8999-999999999999';
const LIST_ID = '22222222-2222-4222-8222-222222222222';
const MARKET_MERCADONA = '33333333-3333-4333-8333-333333333331';
const MARKET_DIA = '33333333-3333-4333-8333-333333333332';
const MARKET_CONSUM = '33333333-3333-4333-8333-333333333333';
const CAT_ID = '44444444-4444-4444-8444-444444444441';
const CAT_CHILD_1 = '44444444-4444-4444-8444-444444444442';
const CAT_CHILD_2 = '44444444-4444-4444-8444-444444444443';
const SEC_ROOT = '55555555-5555-4555-8555-555555555551';
const SEC_CHILD = '55555555-5555-4555-8555-555555555552';
const SEC_GRANDCHILD = '55555555-5555-4555-8555-555555555553';
const SEC_OTHER = '55555555-5555-4555-8555-555555555554';
const PROD_A = '66666666-6666-4666-8666-666666666661';
const PROD_B = '66666666-6666-4666-8666-666666666662';
const PROD_C = '66666666-6666-4666-8666-666666666663';
const PROD_D = '66666666-6666-4666-8666-666666666664';

function makeCandidate(
  overrides: Partial<SubstituteCandidateInput> & {
    productId: string;
    rawName: string;
    currentPrice: number | null;
    currentUnitPrice: number | null;
    supermarket: { id: string; slug: string; name: string };
  },
): SubstituteCandidateInput {
  return {
    brand: null,
    imageUrl: null,
    productUrl: null,
    netQuantity: 1,
    unitType: 'l',
    qualityTier: 2,
    maxAcceptableUnitPrice: null,
    isRecentDrop: false,
    is30dLow: false,
    isShrinkflation: false,
    ...overrides,
  };
}

function makeEnrichedItem(
  overrides: Partial<EnrichedShoppingListItem> & {
    id: string;
    displayName: string;
  },
): EnrichedShoppingListItem {
  return {
    userId: USER_ID,
    shoppingListId: LIST_ID,
    sectionId: null,
    sectionBreadcrumb: null,
    supermarketProductId: null,
    customCategoryId: null,
    customLabel: overrides.displayName,
    kind: 'label',
    quantity: 1,
    quantityUnit: 'ud',
    lockedSupermarketId: null,
    lockedSupermarket: null,
    expenseScope: 'shared',
    assignedToUserId: null,
    isChecked: false,
    sortOrder: 0,
    notes: null,
    createdAt: '2026-12-05T10:00:00.000Z',
    updatedAt: '2026-12-05T10:00:00.000Z',
    groupMeta: null,
    resolvedOffer: null,
    alternativeOffers: [],
    eligibleSubstituteCount: 0,
    totalSubstituteCount: 0,
    matchesTargetSupermarket: true,
    estimatedPacks: null,
    estimatedLineTotal: null,
    effectiveSupermarket: null,
    ...overrides,
  };
}

function makeSection(
  overrides: Partial<ShoppingListSection> & {
    id: string;
    name: string;
  },
): ShoppingListSection {
  return {
    user_id: USER_ID,
    shopping_list_id: LIST_ID,
    parent_section_id: null,
    sort_order: 0,
    created_at: '2026-12-05T10:00:00.000Z',
    ...overrides,
  };
}

describe('Validadores de shopping-lists-service', () => {
  it('valida los 3 modos de lista (general, supermarket, category) y limpia FKs cruzadas', () => {
    expect(
      validateShoppingListInput({
        name: '  Compra semanal  ',
        listMode: 'general',
        supermarketId: MARKET_MERCADONA,
        customCategoryId: CAT_ID,
      }),
    ).toEqual({
      name: 'Compra semanal',
      list_mode: 'general',
      supermarket_id: null,
      custom_category_id: null,
      is_archived: false,
    });

    expect(
      validateShoppingListInput({
        name: 'Reposición Mercadona',
        listMode: 'supermarket',
        supermarketId: MARKET_MERCADONA,
        customCategoryId: CAT_ID,
      }),
    ).toEqual({
      name: 'Reposición Mercadona',
      list_mode: 'supermarket',
      supermarket_id: MARKET_MERCADONA,
      custom_category_id: null,
      is_archived: false,
    });

    expect(
      validateShoppingListInput({
        name: 'Desayunos',
        listMode: 'category',
        customCategoryId: CAT_ID,
        supermarketId: MARKET_MERCADONA,
      }),
    ).toEqual({
      name: 'Desayunos',
      list_mode: 'category',
      supermarket_id: null,
      custom_category_id: CAT_ID,
      is_archived: false,
    });

    expect(() => validateShoppingListInput({ name: '   ' })).toThrow(
      ShoppingListServiceError,
    );
    expect(() =>
      validateShoppingListInput({
        name: 'Sin súper',
        listMode: 'supermarket',
      }),
    ).toThrow(/supermercado/i);
    expect(() =>
      validateShoppingListInput({
        name: 'Sin grupo',
        listMode: 'category',
      }),
    ).toThrow(/grupo/i);
    expect(() =>
      validateShoppingListInput({
        name: 'Modo raro',
        listMode: 'invalid' as unknown as 'general',
      }),
    ).toThrow(/general, supermarket o category/i);
  });

  it('valida secciones y detecta ciclos directos y profundos en subsecciones', () => {
    expect(
      validateListSectionInput({
        name: '  Lácteos  ',
        parentSectionId: SEC_ROOT,
        sortOrder: 2.9,
      }),
    ).toEqual({
      name: 'Lácteos',
      parent_section_id: SEC_ROOT,
      sort_order: 2,
    });

    expect(() => validateListSectionInput({ name: '' })).toThrow(
      ShoppingListServiceError,
    );

    const sections = [
      { id: SEC_ROOT, parent_section_id: null },
      { id: SEC_CHILD, parent_section_id: SEC_ROOT },
      { id: SEC_GRANDCHILD, parent_section_id: SEC_CHILD },
      { id: SEC_OTHER, parent_section_id: null },
    ];

    // Auto-referencia directa
    expect(detectSectionCycle(sections, SEC_ROOT, SEC_ROOT)).toBe(true);
    // Ciclo profundo (hacer que raíz cuelgue de su nieto)
    expect(detectSectionCycle(sections, SEC_ROOT, SEC_GRANDCHILD)).toBe(true);
    // Reasignación válida
    expect(detectSectionCycle(sections, SEC_GRANDCHILD, SEC_OTHER)).toBe(false);
    expect(detectSectionCycle(sections, SEC_CHILD, null)).toBe(false);
  });

  it('valida ítems duales (producto concreto, grupo de sustitutos o etiqueta libre)', () => {
    const productItem = validateListItemInput({
      supermarketProductId: PROD_A,
      quantity: '2.5',
      quantityUnit: 'l',
      expenseScope: 'personal',
    });
    expect(productItem.supermarket_product_id).toBe(PROD_A);
    expect(productItem.custom_category_id).toBeNull();
    expect(productItem.quantity).toBe(2.5);
    expect(productItem.quantity_unit).toBe('l');
    expect(productItem.expense_scope).toBe('personal');

    const groupItem = validateListItemInput({
      customCategoryId: CAT_ID,
      sectionId: SEC_CHILD,
    });
    expect(groupItem.custom_category_id).toBe(CAT_ID);
    expect(groupItem.section_id).toBe(SEC_CHILD);

    const labelItem = validateListItemInput({
      customLabel: '  Pan de masa madre ',
    });
    expect(labelItem.custom_label).toBe('Pan de masa madre');

    // Rechaza ambos a la vez
    expect(() =>
      validateListItemInput({
        supermarketProductId: PROD_A,
        customCategoryId: CAT_ID,
      }),
    ).toThrow(/no ambos a la vez/i);

    // Rechaza origen vacío
    expect(() => validateListItemInput({ customLabel: '   ' })).toThrow(
      /producto concreto/i,
    );

    // Rechaza cantidad <= 0
    expect(() =>
      validateListItemInput({ customLabel: 'Pan', quantity: 0 }),
    ).toThrow(/positivo/i);
  });
});

describe('computeListItemPricing', () => {
  it('calcula packs discretos para ud y convierte kg/l según capacidad neta del envase', () => {
    expect(
      computeListItemPricing({
        quantity: 2,
        quantityUnit: 'ud',
        currentPrice: 1.45,
        currentUnitPrice: 1.45,
        productNetQuantity: 1,
        productUnitType: 'l',
      }),
    ).toEqual({
      estimatedPacks: 2,
      estimatedLineTotal: 2.9,
      effectiveUnitPrice: 1.45,
    });

    // 2.5 L con envase de 1 L -> necesita 3 bricks
    expect(
      computeListItemPricing({
        quantity: 2.5,
        quantityUnit: 'l',
        currentPrice: 0.95,
        currentUnitPrice: 0.95,
        productNetQuantity: 1,
        productUnitType: 'l',
      }),
    ).toEqual({
      estimatedPacks: 3,
      estimatedLineTotal: 2.85,
      effectiveUnitPrice: 0.95,
    });

    // 1.2 kg con bandejas de 0.5 kg -> necesita 3 bandejas
    expect(
      computeListItemPricing({
        quantity: 1.2,
        quantityUnit: 'kg',
        currentPrice: 3.0,
        currentUnitPrice: 6.0,
        productNetQuantity: 0.5,
        productUnitType: 'kg',
      }),
    ).toEqual({
      estimatedPacks: 3,
      estimatedLineTotal: 9,
      effectiveUnitPrice: 6,
    });

    // Fallback a unitPrice cuando falta netQuantity
    expect(
      computeListItemPricing({
        quantity: 1.5,
        quantityUnit: 'kg',
        currentPrice: null,
        currentUnitPrice: 4.0,
        productNetQuantity: null,
        productUnitType: 'kg',
      }),
    ).toEqual({
      estimatedPacks: null,
      estimatedLineTotal: 6,
      effectiveUnitPrice: 4,
    });

    // Sin precios activos
    expect(
      computeListItemPricing({
        quantity: 2,
        quantityUnit: 'ud',
        currentPrice: null,
        currentUnitPrice: null,
        productNetQuantity: 1,
        productUnitType: 'l',
      }),
    ).toEqual({
      estimatedPacks: null,
      estimatedLineTotal: null,
      effectiveUnitPrice: null,
    });
  });
});

describe('resolveSubstituteGroupForListItem', () => {
  const mercadona = { id: MARKET_MERCADONA, slug: 'mercadona', name: 'Mercadona' };
  const dia = { id: MARKET_DIA, slug: 'dia', name: 'Dia' };
  const consum = { id: MARKET_CONSUM, slug: 'consum', name: 'Consum' };

  it('aplica evaluateSubstituteEligibility (exclusión, max_pack_size, tier 3 solo en oferta y desempate tier 1)', () => {
    const candidates: SubstituteCandidateInput[] = [
      // Excluido aunque es el más barato
      makeCandidate({
        productId: PROD_A,
        rawName: 'Leche excluida',
        currentPrice: 0.7,
        currentUnitPrice: 0.7,
        supermarket: dia,
      }),
      // Excede maxPackSize (2 L > 1.5 L)
      makeCandidate({
        productId: PROD_B,
        rawName: 'Leche garrafa 2L',
        netQuantity: 2,
        currentPrice: 1.5,
        currentUnitPrice: 0.75,
        supermarket: consum,
      }),
      // Tier 3 sin oferta -> descartado
      makeCandidate({
        productId: PROD_C,
        rawName: 'Leche tier 3 normal',
        qualityTier: 3,
        isRecentDrop: false,
        is30dLow: false,
        currentPrice: 0.8,
        currentUnitPrice: 0.8,
        supermarket: dia,
      }),
      // Tier 1 favorito a 0.90 €/L -> ganador
      makeCandidate({
        productId: PROD_D,
        rawName: 'Leche favorita Mercadona',
        qualityTier: 1,
        currentPrice: 0.9,
        currentUnitPrice: 0.9,
        supermarket: mercadona,
      }),
    ];

    const res = resolveSubstituteGroupForListItem({
      candidates,
      excludedProductIds: new Set([PROD_A]),
      maxPackSize: 1.5,
      targetSupermarketId: null,
    });

    expect(res.eligibleCount).toBe(1);
    expect(res.totalCount).toBe(4);
    expect(res.matchesTargetSupermarket).toBe(true);
    expect(res.resolvedOffer?.productId).toBe(PROD_D);
  });

  it('admite tier 3 cuando está en mínimo 30d y avisa si el súper objetivo no tiene candidatos aptos', () => {
    const candidates: SubstituteCandidateInput[] = [
      makeCandidate({
        productId: PROD_A,
        rawName: 'Leche Dia en mínimo 30d',
        qualityTier: 3,
        is30dLow: true,
        currentPrice: 0.82,
        currentUnitPrice: 0.82,
        supermarket: dia,
      }),
      makeCandidate({
        productId: PROD_B,
        rawName: 'Leche Consum normal',
        qualityTier: 2,
        currentPrice: 0.95,
        currentUnitPrice: 0.95,
        supermarket: consum,
      }),
    ];

    // Objetivo = Mercadona (no hay candidatos allí -> fallback a Dia con matchesTargetSupermarket = false)
    const fallbackRes = resolveSubstituteGroupForListItem({
      candidates,
      excludedProductIds: new Set(),
      maxPackSize: null,
      targetSupermarketId: MARKET_MERCADONA,
    });

    expect(fallbackRes.resolvedOffer?.productId).toBe(PROD_A);
    expect(fallbackRes.matchesTargetSupermarket).toBe(false);
    expect(fallbackRes.alternativeOffers).toHaveLength(1);
    expect(fallbackRes.alternativeOffers[0].productId).toBe(PROD_B);

    // Objetivo = Consum (sí existe candidato en Consum -> elige Consum sobre Dia)
    const targetRes = resolveSubstituteGroupForListItem({
      candidates,
      excludedProductIds: new Set(),
      maxPackSize: null,
      targetSupermarketId: MARKET_CONSUM,
    });

    expect(targetRes.resolvedOffer?.productId).toBe(PROD_B);
    expect(targetRes.matchesTargetSupermarket).toBe(true);
  });
});

describe('buildShoppingListSectionTree, groupItemsForSupermarketMode y subtotales', () => {
  const mercadona = { id: MARKET_MERCADONA, slug: 'mercadona', name: 'Mercadona' };
  const consum = { id: MARKET_CONSUM, slug: 'consum', name: 'Consum' };

  it('construye subsecciones anidadas multinivel con breadcrumbs, subtotales recursivos y sin sección', () => {
    const sections = [
      makeSection({ id: SEC_ROOT, name: 'Frescos', sort_order: 0 }),
      makeSection({
        id: SEC_CHILD,
        name: 'Lácteos',
        parent_section_id: SEC_ROOT,
        sort_order: 0,
      }),
      makeSection({
        id: SEC_GRANDCHILD,
        name: 'Yogures',
        parent_section_id: SEC_CHILD,
        sort_order: 0,
      }),
      // Sección huérfana cuyo padre no existe -> se promueve a raíz de forma segura
      makeSection({
        id: SEC_OTHER,
        name: 'Limpieza',
        parent_section_id: '77777777-7777-4777-8777-777777777777',
        sort_order: 1,
      }),
    ];

    const items: EnrichedShoppingListItem[] = [
      makeEnrichedItem({
        id: 'item-1',
        displayName: 'Yogur griego',
        sectionId: SEC_GRANDCHILD,
        estimatedLineTotal: 2.4,
        expenseScope: 'shared',
        effectiveSupermarket: mercadona,
      }),
      makeEnrichedItem({
        id: 'item-2',
        displayName: 'Leche entera',
        sectionId: SEC_CHILD,
        estimatedLineTotal: 1.8,
        expenseScope: 'personal',
        effectiveSupermarket: consum,
      }),
      makeEnrichedItem({
        id: 'item-3',
        displayName: 'Detergente (ya comprado)',
        sectionId: SEC_OTHER,
        estimatedLineTotal: 5.0,
        isChecked: true,
        effectiveSupermarket: mercadona,
      }),
      makeEnrichedItem({
        id: 'item-4',
        displayName: 'Servilletas',
        sectionId: null,
        estimatedLineTotal: null,
        effectiveSupermarket: null,
      }),
    ];

    const { tree, unsectionedItems, breadcrumbBySectionId } =
      buildShoppingListSectionTree(sections, items);

    expect(tree).toHaveLength(2);
    expect(tree[0].name).toBe('Frescos');
    expect(tree[0].totalItemsCount).toBe(2);
    expect(tree[0].estimatedSubtotal).toBe(4.2);
    expect(tree[0].children[0].breadcrumb).toBe('Frescos › Lácteos');
    expect(tree[0].children[0].children[0].breadcrumb).toBe(
      'Frescos › Lácteos › Yogures',
    );
    expect(breadcrumbBySectionId.get(SEC_GRANDCHILD)).toBe(
      'Frescos › Lácteos › Yogures',
    );
    expect(tree[1].name).toBe('Limpieza');
    expect(tree[1].checkedItemsCount).toBe(1);
    expect(tree[1].estimatedSubtotal).toBe(0);
    expect(unsectionedItems.map((i) => i.id)).toEqual(['item-4']);

    const withBreadcrumbs = items.map((i) => ({
      ...i,
      sectionBreadcrumb: i.sectionId
        ? breadcrumbBySectionId.get(i.sectionId) ?? null
        : null,
    }));

    const { supermarketGroups, checkedItems } = groupItemsForSupermarketMode(
      withBreadcrumbs,
      { preferredSupermarketId: MARKET_CONSUM },
    );

    expect(checkedItems.map((i) => i.id)).toEqual(['item-3']);
    // Consum primero por preferredSupermarketId, luego Mercadona, al final unassigned
    expect(supermarketGroups.map((g) => g.key)).toEqual([
      MARKET_CONSUM,
      MARKET_MERCADONA,
      'unassigned',
    ]);
    expect(supermarketGroups[0].estimatedSubtotal).toBe(1.8);
    expect(supermarketGroups[1].items[0].sectionBreadcrumb).toBe(
      'Frescos › Lácteos › Yogures',
    );

    const totals = computeShoppingListTotals(withBreadcrumbs);
    expect(totals).toEqual({
      totalItemsCount: 4,
      pendingItemsCount: 3,
      checkedItemsCount: 1,
      pricedPendingCount: 2,
      unpricedPendingCount: 1,
      estimatedTotal: 4.2,
      sharedTotal: 2.4,
      personalTotal: 1.8,
    });
  });
});

describe('CRUD mockeado y Route Handlers /api/lists/*', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key';
  });

  it('devuelve 401 con loginUrl cuando no hay sesión en /api/lists, /sections y /items', async () => {
    vi.mocked(getOptionalUser).mockResolvedValue(null);

    const getRes = await listsGet(new Request('http://localhost/api/lists'));
    expect(getRes.status).toBe(401);
    expect(await getRes.json()).toMatchObject({
      loginUrl: '/login?next=/listas',
    });

    const postRes = await listsPost(
      new Request('http://localhost/api/lists', {
        method: 'POST',
        body: JSON.stringify({ name: 'Test' }),
      }),
    );
    expect(postRes.status).toBe(401);

    const secPostRes = await sectionsPost(
      new Request(`http://localhost/api/lists/${LIST_ID}/sections`, {
        method: 'POST',
        body: JSON.stringify({ name: 'Frescos' }),
      }),
      { params: Promise.resolve({ id: LIST_ID }) },
    );
    expect(secPostRes.status).toBe(401);

    const secPatchRes = await sectionsPatch(
      new Request(`http://localhost/api/lists/${LIST_ID}/sections`, {
        method: 'PATCH',
        body: JSON.stringify({ sectionId: SEC_ROOT, name: 'Nuevo' }),
      }),
      { params: Promise.resolve({ id: LIST_ID }) },
    );
    expect(secPatchRes.status).toBe(401);

    const itemPostRes = await itemsPost(
      new Request(`http://localhost/api/lists/${LIST_ID}/items`, {
        method: 'POST',
        body: JSON.stringify({ customLabel: 'Pan' }),
      }),
      { params: Promise.resolve({ id: LIST_ID }) },
    );
    expect(itemPostRes.status).toBe(401);

    const itemPatchRes = await itemsPatch(
      new Request(`http://localhost/api/lists/${LIST_ID}/items`, {
        method: 'PATCH',
        body: JSON.stringify({ resetChecked: true }),
      }),
      { params: Promise.resolve({ id: LIST_ID }) },
    );
    expect(itemPatchRes.status).toBe(401);

    const itemDelRes = await itemsDelete(
      new Request(`http://localhost/api/lists/${LIST_ID}/items?itemId=${PROD_A}`, {
        method: 'DELETE',
      }),
      { params: Promise.resolve({ id: LIST_ID }) },
    );
    expect(itemDelRes.status).toBe(401);
  });

  it('createShoppingList en modo category precarga subgrupos con snapshot en custom_label', async () => {
    const insertedItemsPayloads: unknown[] = [];

    const createdListRow: ShoppingList = {
      id: LIST_ID,
      user_id: USER_ID,
      name: 'Desayunos',
      list_mode: 'category',
      supermarket_id: null,
      custom_category_id: CAT_ID,
      is_archived: false,
      created_at: '2026-12-05T10:00:00.000Z',
      updated_at: '2026-12-05T10:00:00.000Z',
    };

    const supabaseMock = {
      from: vi.fn((table: string) => {
        if (table === 'custom_categories') {
          return {
            select: vi.fn(() => ({
              eq: vi.fn((col: string) => {
                if (col === 'id') {
                  return {
                    eq: vi.fn(() => ({
                      maybeSingle: vi.fn().mockResolvedValue({
                        data: {
                          id: CAT_ID,
                          user_id: USER_ID,
                          name: 'Desayunos',
                          is_substitute_group: true,
                        },
                        error: null,
                      }),
                    })),
                  };
                }
                return {
                  eq: vi.fn(() => ({
                    order: vi.fn().mockResolvedValue({
                      data: [
                        {
                          id: CAT_CHILD_1,
                          name: 'Leche entera',
                          is_substitute_group: true,
                          sort_order: 0,
                        },
                        {
                          id: CAT_CHILD_2,
                          name: 'Café molido',
                          is_substitute_group: true,
                          sort_order: 1,
                        },
                      ],
                      error: null,
                    }),
                  })),
                };
              }),
            })),
          };
        }

        if (table === 'shopping_lists') {
          return {
            insert: vi.fn(() => ({
              select: vi.fn(() => ({
                single: vi.fn().mockResolvedValue({
                  data: createdListRow,
                  error: null,
                }),
              })),
            })),
          };
        }

        if (table === 'shopping_list_items') {
          return {
            insert: vi.fn((payload: unknown) => {
              insertedItemsPayloads.push(payload);
              return Promise.resolve({ data: payload, error: null });
            }),
          };
        }

        throw new Error(`Unexpected table: ${table}`);
      }),
    } as unknown as TypedSupabaseClient;

    const created = await createShoppingList(
      USER_ID,
      {
        name: 'Desayunos',
        listMode: 'category',
        customCategoryId: CAT_ID,
        preloadCategoryItems: true,
      },
      { supabase: supabaseMock },
    );

    expect(created.id).toBe(LIST_ID);
    expect(insertedItemsPayloads).toHaveLength(1);
    expect(insertedItemsPayloads[0]).toEqual([
      expect.objectContaining({
        shopping_list_id: LIST_ID,
        custom_category_id: CAT_CHILD_1,
        custom_label: 'Leche entera',
      }),
      expect.objectContaining({
        shopping_list_id: LIST_ID,
        custom_category_id: CAT_CHILD_2,
        custom_label: 'Café molido',
      }),
    ]);
  });

  it('createShoppingListItem rellena automáticamente custom_label como snapshot del grupo de sustitutos', async () => {
    let insertedRow: Record<string, unknown> | null = null;

    const supabaseMock = {
      from: vi.fn((table: string) => {
        if (table === 'shopping_lists') {
          return {
            select: vi.fn(() => ({
              eq: vi.fn(() => ({
                maybeSingle: vi.fn().mockResolvedValue({
                  data: { id: LIST_ID, user_id: USER_ID, list_mode: 'general' },
                  error: null,
                }),
              })),
            })),
            update: vi.fn(() => ({
              eq: vi.fn().mockResolvedValue({ error: null }),
            })),
          };
        }

        if (table === 'custom_categories') {
          return {
            select: vi.fn(() => ({
              eq: vi.fn(() => ({
                eq: vi.fn(() => ({
                  maybeSingle: vi.fn().mockResolvedValue({
                    data: { id: CAT_ID, name: 'Huevos camperos' },
                    error: null,
                  }),
                })),
              })),
            })),
          };
        }

        if (table === 'shopping_list_items') {
          return {
            insert: vi.fn((payload: Record<string, unknown>) => {
              insertedRow = payload;
              return {
                select: vi.fn(() => ({
                  single: vi.fn().mockResolvedValue({
                    data: { id: 'item-new', ...payload },
                    error: null,
                  }),
                })),
              };
            }),
          };
        }

        throw new Error(`Unexpected table: ${table}`);
      }),
    } as unknown as TypedSupabaseClient;

    await createShoppingListItem(
      USER_ID,
      LIST_ID,
      { customCategoryId: CAT_ID, quantity: 2, quantityUnit: 'ud' },
      { supabase: supabaseMock },
    );

    expect(insertedRow).toMatchObject({
      shopping_list_id: LIST_ID,
      custom_category_id: CAT_ID,
      custom_label: 'Huevos camperos',
      quantity: 2,
      quantity_unit: 'ud',
    });
  });

  it('updateShoppingListSection bloquea ciclos y deleteShoppingList exige ser propietario (403)', async () => {
    const supabaseMock = {
      from: vi.fn((table: string) => {
        if (table === 'shopping_lists') {
          return {
            select: vi.fn(() => ({
              eq: vi.fn(() => ({
                maybeSingle: vi.fn().mockResolvedValue({
                  data: {
                    id: LIST_ID,
                    user_id: OTHER_USER_ID,
                    name: 'Lista compartida',
                  },
                  error: null,
                }),
              })),
            })),
          };
        }

        if (table === 'shopping_list_sections') {
          return {
            select: vi.fn(() => ({
              eq: vi.fn().mockResolvedValue({
                data: [
                  makeSection({ id: SEC_ROOT, name: 'Frescos' }),
                  makeSection({
                    id: SEC_CHILD,
                    name: 'Lácteos',
                    parent_section_id: SEC_ROOT,
                  }),
                ],
                error: null,
              }),
            })),
          };
        }

        throw new Error(`Unexpected table: ${table}`);
      }),
    } as unknown as TypedSupabaseClient;

    await expect(
      updateShoppingListSection(
        USER_ID,
        LIST_ID,
        SEC_ROOT,
        { parentSectionId: SEC_CHILD },
        { supabase: supabaseMock },
      ),
    ).rejects.toMatchObject({
      statusCode: 400,
    });

    await expect(
      deleteShoppingList(USER_ID, LIST_ID, { supabase: supabaseMock }),
    ).rejects.toMatchObject({
      statusCode: 403,
    });
  });
});
