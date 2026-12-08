import { describe, expect, it, vi } from 'vitest';
import {
  applyBasketOptimizationAssignment,
  computeEffectiveLinePricing,
  computeEstimatedWeightKg,
  hasLoyaltyCardForSupermarket,
  optimizeShoppingBasket,
  updateUserOptimizerPreferences,
  validateOptimizerPreferencesInput,
  type OptimizerCandidateInput,
  type OptimizerListItemInput,
} from '@/lib/basket-optimizer';
import type { SupermarketRef } from '@/lib/shopping-lists-service';
import type { TypedSupabaseClient } from '@/lib/supabase';

const MERCADONA: SupermarketRef = {
  id: '11111111-1111-4111-8111-111111111111',
  slug: 'mercadona',
  name: 'Mercadona',
};

const DIA: SupermarketRef = {
  id: '22222222-2222-4222-8222-222222222222',
  slug: 'dia',
  name: 'Dia',
};

const CONSUM: SupermarketRef = {
  id: '33333333-3333-4333-8333-333333333333',
  slug: 'consum',
  name: 'Consum',
};

const ALL_MARKETS = [MERCADONA, DIA, CONSUM];

function makeCandidate(
  overrides: Partial<OptimizerCandidateInput> & {
    productId: string;
    supermarket: SupermarketRef;
  },
): OptimizerCandidateInput {
  return {
    rawName: `Producto ${overrides.productId}`,
    brand: 'Marca Test',
    imageUrl: null,
    productUrl: null,
    netQuantity: 1,
    unitType: 'kg',
    qualityTier: 2,
    maxAcceptableUnitPrice: null,
    currentPrice: 2.0,
    currentUnitPrice: 2.0,
    loyaltyPrice: null,
    promoType: 'none',
    promoMinUnits: 1,
    validUntil: null,
    isRecentDrop: false,
    is30dLow: false,
    isShrinkflation: false,
    ...overrides,
  };
}

function makeItem(
  overrides: Partial<OptimizerListItemInput> & { itemId: string },
): OptimizerListItemInput {
  return {
    userId: 'user-1',
    kind: 'substitute_group',
    displayName: `Ítem ${overrides.itemId}`,
    sectionBreadcrumb: 'Despensa',
    quantity: 1,
    quantityUnit: 'ud',
    lockedSupermarketId: null,
    expenseScope: 'shared',
    assignedToUserId: null,
    isChecked: false,
    maxPackSize: null,
    customCategoryId: 'cat-1',
    supermarketProductId: null,
    notes: null,
    candidates: [],
    ...overrides,
  };
}

describe('hasLoyaltyCardForSupermarket y computeEstimatedWeightKg', () => {
  it('empareja códigos de tarjeta club estándar y slugs directos sin falsos positivos', () => {
    expect(hasLoyaltyCardForSupermarket(['club_dia'], 'dia')).toBe(true);
    expect(hasLoyaltyCardForSupermarket(['mundo_consum'], 'consum')).toBe(true);
    expect(hasLoyaltyCardForSupermarket(['tarjeta_bm'], 'bm')).toBe(true);
    expect(
      hasLoyaltyCardForSupermarket(['el_club_carrefour'], 'carrefour'),
    ).toBe(true);
    expect(hasLoyaltyCardForSupermarket(['lidl_plus'], 'lidl')).toBe(true);
    expect(hasLoyaltyCardForSupermarket(['lidl_plus'], 'aldi')).toBe(false);
    expect(hasLoyaltyCardForSupermarket(['club_dia'], 'consum')).toBe(false);
    expect(hasLoyaltyCardForSupermarket([], 'dia')).toBe(false);
  });

  it('calcula el peso estimado tratando 1 L ≈ 1 kg y sin inflar unidades contables', () => {
    // 6 bricks de leche 1 L -> 6 kg
    expect(
      computeEstimatedWeightKg({
        packs: 6,
        netQuantity: 1,
        unitType: 'l',
        quantity: 6,
        quantityUnit: 'ud',
      }),
    ).toBe(6);

    // 3 paquetes de pasta 500 g -> 1.5 kg
    expect(
      computeEstimatedWeightKg({
        packs: 3,
        netQuantity: 0.5,
        unitType: 'kg',
        quantity: 1.5,
        quantityUnit: 'kg',
      }),
    ).toBe(1.5);

    // 1 paquete de 80 toallitas (ud) -> 0 kg (no 80 kg)
    expect(
      computeEstimatedWeightKg({
        packs: 1,
        netQuantity: 80,
        unitType: 'ud',
        quantity: 1,
        quantityUnit: 'ud',
      }),
    ).toBe(0);
  });
});

describe('computeEffectiveLinePricing (promociones y tarjetas club)', () => {
  it('calcula correctamente 3x2 solo cuando se alcanzan las unidades mínimas', () => {
    // Con 2 packs no aplica 3x2
    const twoPacks = computeEffectiveLinePricing({
      quantity: 2,
      quantityUnit: 'ud',
      regularPrice: 2.0,
      regularUnitPrice: 4.0,
      netQuantity: 0.5,
      unitType: 'kg',
      loyaltyPrice: null,
      promoType: '3x2',
      promoMinUnits: 3,
      hasLoyaltyCard: false,
    });
    expect(twoPacks.packs).toBe(2);
    expect(twoPacks.appliedPromo).toBe(false);
    expect(twoPacks.effectiveLineTotal).toBe(4.0);
    expect(twoPacks.effectiveUnitPrice).toBe(4.0);

    // Con 3 packs (1.5 kg de 500 g) aplica 3x2 -> paga 2 packs = 4.00 € (2.6667 €/kg)
    const threePacks = computeEffectiveLinePricing({
      quantity: 1.5,
      quantityUnit: 'kg',
      regularPrice: 2.0,
      regularUnitPrice: 4.0,
      netQuantity: 0.5,
      unitType: 'kg',
      loyaltyPrice: null,
      promoType: '3x2',
      promoMinUnits: 3,
      hasLoyaltyCard: false,
    });
    expect(threePacks.packs).toBe(3);
    expect(threePacks.appliedPromo).toBe(true);
    expect(threePacks.regularLineTotal).toBe(6.0);
    expect(threePacks.effectiveLineTotal).toBe(4.0);
    expect(threePacks.lineSavings).toBe(2.0);
    expect(threePacks.effectiveUnitPrice).toBeCloseTo(2.6667, 4);
  });

  it('calcula correctamente 2nd_50_pct y 2nd_70_pct', () => {
    const second50 = computeEffectiveLinePricing({
      quantity: 2,
      quantityUnit: 'ud',
      regularPrice: 3.0,
      regularUnitPrice: 3.0,
      netQuantity: 1,
      unitType: 'l',
      loyaltyPrice: null,
      promoType: '2nd_50_pct',
      promoMinUnits: 2,
      hasLoyaltyCard: false,
    });
    expect(second50.appliedPromo).toBe(true);
    expect(second50.effectiveLineTotal).toBe(4.5);
    expect(second50.effectiveUnitPrice).toBe(2.25);

    const second70 = computeEffectiveLinePricing({
      quantity: 3,
      quantityUnit: 'ud',
      regularPrice: 10.0,
      regularUnitPrice: 10.0,
      netQuantity: 1,
      unitType: 'kg',
      loyaltyPrice: null,
      promoType: '2nd_70_pct',
      promoMinUnits: 2,
      hasLoyaltyCard: false,
    });
    // 1 par (10 + 3) + 1 unidad suelta (10) = 23.00 €
    expect(second70.appliedPromo).toBe(true);
    expect(second70.regularLineTotal).toBe(30.0);
    expect(second70.effectiveLineTotal).toBe(23.0);
    expect(second70.lineSavings).toBe(7.0);
  });

  it('aplica loyalty_price únicamente si el usuario tiene la tarjeta del supermercado', () => {
    const withoutCard = computeEffectiveLinePricing({
      quantity: 2,
      quantityUnit: 'ud',
      regularPrice: 1.64,
      regularUnitPrice: 3.28,
      netQuantity: 0.5,
      unitType: 'kg',
      loyaltyPrice: 1.31,
      promoType: 'none',
      promoMinUnits: 1,
      hasLoyaltyCard: false,
    });
    expect(withoutCard.appliedLoyaltyCard).toBe(false);
    expect(withoutCard.effectiveLineTotal).toBe(3.28);

    const withCard = computeEffectiveLinePricing({
      quantity: 2,
      quantityUnit: 'ud',
      regularPrice: 1.64,
      regularUnitPrice: 3.28,
      netQuantity: 0.5,
      unitType: 'kg',
      loyaltyPrice: 1.31,
      promoType: 'none',
      promoMinUnits: 1,
      hasLoyaltyCard: true,
    });
    expect(withCard.appliedLoyaltyCard).toBe(true);
    expect(withCard.effectiveLineTotal).toBe(2.62);
    expect(withCard.effectiveUnitPrice).toBe(2.62);
    expect(withCard.lineSavings).toBe(0.66);
  });

  it('aplica el precio Lidl Plus (loyalty_price) únicamente cuando el usuario activa la tarjeta lidl_plus', () => {
    const lidlItem = makeItem({
      itemId: 'almendras',
      displayName: 'Almendra natural',
      quantity: 1,
      quantityUnit: 'ud',
      candidates: [
        makeCandidate({
          productId: 'lidl-alesto-1',
          rawName: 'ALESTO Almendra natural 200 g',
          netQuantity: 0.2,
          unitType: 'kg',
          currentPrice: 2.25,
          currentUnitPrice: 11.25,
          loyaltyPrice: 1.85,
          supermarket: { id: 's-lidl', slug: 'lidl', name: 'Lidl' },
        }),
      ],
    });

    const withoutLidlPlus = optimizeShoppingBasket({
      items: [lidlItem],
      supermarkets: [{ id: 's-lidl', slug: 'lidl', name: 'Lidl' }],
      excludedProductIds: new Set(),
      loyaltyCards: ['club_dia'],
    });
    expect(withoutLidlPlus.optimalSplit.totalPrice).toBe(2.25);
    expect(
      withoutLidlPlus.optimalSplit.allocations[0]?.appliedLoyaltyCard,
    ).toBe(false);

    const withLidlPlus = optimizeShoppingBasket({
      items: [lidlItem],
      supermarkets: [{ id: 's-lidl', slug: 'lidl', name: 'Lidl' }],
      excludedProductIds: new Set(),
      loyaltyCards: ['lidl_plus'],
    });
    expect(withLidlPlus.optimalSplit.totalPrice).toBe(1.85);
    expect(withLidlPlus.optimalSplit.allocations[0]?.appliedLoyaltyCard).toBe(
      true,
    );
    expect(withLidlPlus.optimalSplit.promoAndLoyaltySavings).toBe(0.4);
  });
});

describe('optimizeShoppingBasket (filtros subjetivos, promos, peso y 3 escenarios)', () => {
  it('filtra exclusiones, max_pack_size, quality_tier = 3 sin oferta y evalúa max_acceptable_unit_price tras promo/club', () => {
    const item = makeItem({
      itemId: 'pasta',
      displayName: 'Pasta',
      quantity: 3,
      quantityUnit: 'ud',
      maxPackSize: 0.6, // Máximo 600 g
      candidates: [
        // 1. Excluido por el usuario aunque sea el más barato
        makeCandidate({
          productId: 'p-excluded',
          supermarket: MERCADONA,
          netQuantity: 0.5,
          unitType: 'kg',
          currentPrice: 0.7,
          currentUnitPrice: 1.4,
        }),
        // 2. Supera max_pack_size (1 kg > 0.6 kg)
        makeCandidate({
          productId: 'p-too-big',
          supermarket: MERCADONA,
          netQuantity: 1.0,
          unitType: 'kg',
          currentPrice: 1.1,
          currentUnitPrice: 1.1,
        }),
        // 3. quality_tier = 3 sin bajada ni mínimo 30d -> no elegible
        makeCandidate({
          productId: 'p-tier3-wait',
          supermarket: CONSUM,
          netQuantity: 0.5,
          unitType: 'kg',
          qualityTier: 3,
          currentPrice: 0.8,
          currentUnitPrice: 1.6,
          isRecentDrop: false,
          is30dLow: false,
        }),
        // 4. Elegible gracias a promo 3x2: regular 4.00 €/kg (> max 3.00 €/kg), efectivo 2.6667 €/kg (<= 3.00 €/kg)
        makeCandidate({
          productId: 'p-dia-3x2',
          supermarket: DIA,
          netQuantity: 0.5,
          unitType: 'kg',
          qualityTier: 2,
          maxAcceptableUnitPrice: 3.0,
          currentPrice: 2.0,
          currentUnitPrice: 4.0,
          promoType: '3x2',
          promoMinUnits: 3,
        }),
      ],
    });

    const result = optimizeShoppingBasket({
      items: [item],
      supermarkets: ALL_MARKETS,
      excludedProductIds: new Set(['p-excluded']),
      loyaltyCards: [],
    });

    expect(result.optimalSplit.coveredCount).toBe(1);
    expect(result.optimalSplit.allocations[0]?.productId).toBe('p-dia-3x2');
    expect(result.optimalSplit.totalPrice).toBe(4.0);
    expect(result.optimalSplit.estimatedWeightKg).toBe(1.5);
    expect(result.optimalSplit.allocations[0]?.appliedPromo).toBe(true);

    // Si el candidato tier 3 entra en mínimo 30d (is30dLow: true), pasa a ser elegible y gana (3 * 0.80 = 2.40 €)
    item.candidates[2].is30dLow = true;
    const withTier3Offer = optimizeShoppingBasket({
      items: [item],
      supermarkets: ALL_MARKETS,
      excludedProductIds: new Set(['p-excluded']),
      loyaltyCards: [],
    });
    expect(withTier3Offer.optimalSplit.allocations[0]?.productId).toBe(
      'p-tier3-wait',
    );
    expect(withTier3Offer.optimalSplit.totalPrice).toBe(2.4);
  });

  it('aplica sesgo opcional del 3 % a favor de quality_tier = 1 (Favorito) y calcula subtotales Común/Personal', () => {
    const coffee = makeItem({
      itemId: 'coffee',
      displayName: 'Café',
      expenseScope: 'shared',
      candidates: [
        makeCandidate({
          productId: 'coffee-fav',
          supermarket: MERCADONA,
          qualityTier: 1,
          currentPrice: 4.08, // +2 % respecto a 4.00 -> dentro del sesgo del 3 %
          currentUnitPrice: 8.16,
          netQuantity: 0.5,
          unitType: 'kg',
        }),
        makeCandidate({
          productId: 'coffee-ok',
          supermarket: DIA,
          qualityTier: 2,
          currentPrice: 4.0,
          currentUnitPrice: 8.0,
          netQuantity: 0.5,
          unitType: 'kg',
        }),
      ],
    });

    const snacks = makeItem({
      itemId: 'snacks',
      displayName: 'Barritas proteína',
      expenseScope: 'personal',
      assignedToUserId: 'user-ana',
      candidates: [
        makeCandidate({
          productId: 'snack-m',
          supermarket: MERCADONA,
          currentPrice: 3.5,
          currentUnitPrice: 17.5,
          netQuantity: 0.2,
          unitType: 'kg',
        }),
      ],
    });

    const withBias = optimizeShoppingBasket({
      items: [coffee, snacks],
      supermarkets: ALL_MARKETS,
      excludedProductIds: new Set(),
      loyaltyCards: [],
      preferFavoritesBias: true,
    });
    expect(withBias.optimalSplit.allocations.find((a) => a.itemId === 'coffee')?.productId).toBe(
      'coffee-fav',
    );
    expect(withBias.optimalSplit.sharedTotal).toBe(4.08);
    expect(withBias.optimalSplit.personalTotal).toBe(3.5);
    expect(withBias.optimalSplit.personalTotalsByUser).toEqual({
      'user-ana': 3.5,
    });

    const withoutBias = optimizeShoppingBasket({
      items: [coffee, snacks],
      supermarkets: ALL_MARKETS,
      excludedProductIds: new Set(),
      loyaltyCards: [],
      preferFavoritesBias: false,
    });
    expect(
      withoutBias.optimalSplit.allocations.find((a) => a.itemId === 'coffee')
        ?.productId,
    ).toBe('coffee-ok');
  });

  it('respeta maxStoresPerTrip y minSplitSavingsEur en recommendedHybrid, explicando si compensa dividir', () => {
    // 2 ítems: en Mercadona total = 10 + 10 = 20 €; en Dia total = 12 + 7 = 19 €;
    // split Mercadona (10) + Dia (7) = 17 € -> ahorra 2.00 € frente al mejor 1-tienda (Dia 19 €).
    const items: OptimizerListItemInput[] = [
      makeItem({
        itemId: 'aceite',
        displayName: 'Aceite de oliva',
        quantity: 2,
        quantityUnit: 'ud',
        candidates: [
          makeCandidate({
            productId: 'oil-m',
            supermarket: MERCADONA,
            netQuantity: 1,
            unitType: 'l',
            currentPrice: 5.0, // 2 * 5 = 10 €
            currentUnitPrice: 5.0,
          }),
          makeCandidate({
            productId: 'oil-d',
            supermarket: DIA,
            netQuantity: 1,
            unitType: 'l',
            currentPrice: 6.0, // 2 * 6 = 12 €
            currentUnitPrice: 6.0,
          }),
        ],
      }),
      makeItem({
        itemId: 'detergente',
        displayName: 'Detergente',
        quantity: 1,
        quantityUnit: 'ud',
        candidates: [
          makeCandidate({
            productId: 'det-m',
            supermarket: MERCADONA,
            netQuantity: 2,
            unitType: 'l',
            currentPrice: 10.0,
            currentUnitPrice: 5.0,
          }),
          makeCandidate({
            productId: 'det-d',
            supermarket: DIA,
            netQuantity: 2,
            unitType: 'l',
            currentPrice: 10.0,
            loyaltyPrice: 7.0, // Con Club Dia cuesta 7.00 €
            currentUnitPrice: 5.0,
          }),
        ],
      }),
    ];

    // Con minSplitSavingsEur = 5.00 € y Club Dia: ahorro split (2.00 €) < 5.00 € -> recomienda 1 sola tienda (Dia)
    const belowThreshold = optimizeShoppingBasket({
      items,
      supermarkets: ALL_MARKETS,
      excludedProductIds: new Set(),
      loyaltyCards: ['club_dia'],
      minSplitSavingsEur: 5.0,
      maxStoresPerTrip: 2,
    });

    expect(belowThreshold.singleStoreOptions[0]?.supermarket.slug).toBe('dia');
    expect(belowThreshold.singleStoreOptions[0]?.totalPrice).toBe(19.0);
    expect(belowThreshold.singleStoreOptions[0]?.estimatedWeightKg).toBe(4.0);
    expect(belowThreshold.optimalSplit.totalPrice).toBe(17.0);
    expect(belowThreshold.optimalSplit.storeCount).toBe(2);
    expect(belowThreshold.recommendedHybrid.worthSplitting).toBe(false);
    expect(belowThreshold.recommendedHybrid.recommendationType).toBe(
      'single_store_below_threshold',
    );
    expect(belowThreshold.recommendedHybrid.storeCount).toBe(1);
    expect(belowThreshold.recommendedHybrid.totalPrice).toBe(19.0);
    expect(belowThreshold.recommendedHybrid.explanation).toMatch(
      /No compensa desplazarse/i,
    );

    // Con minSplitSavingsEur = 1.50 €: ahorro split (2.00 €) >= 1.50 € -> recomienda dividir en 2 supermercados
    const aboveThreshold = optimizeShoppingBasket({
      items,
      supermarkets: ALL_MARKETS,
      excludedProductIds: new Set(),
      loyaltyCards: ['club_dia'],
      minSplitSavingsEur: 1.5,
      maxStoresPerTrip: 2,
    });

    expect(aboveThreshold.recommendedHybrid.worthSplitting).toBe(true);
    expect(aboveThreshold.recommendedHybrid.recommendationType).toBe(
      'split_worth_it',
    );
    expect(aboveThreshold.recommendedHybrid.storeCount).toBe(2);
    expect(aboveThreshold.recommendedHybrid.totalPrice).toBe(17.0);
    expect(aboveThreshold.recommendedHybrid.savingsVsSingleStoreEur).toBe(2.0);
    expect(aboveThreshold.recommendedHybrid.explanation).toMatch(
      /Compensa dividir/i,
    );
  });

  it('respeta lockedSupermarketId en optimalSplit y recommendedHybrid manteniendo comparativa completa en singleStoreOptions', () => {
    const item = makeItem({
      itemId: 'milk',
      displayName: 'Leche entera',
      lockedSupermarketId: CONSUM.id,
      candidates: [
        makeCandidate({
          productId: 'm-milk',
          supermarket: MERCADONA,
          netQuantity: 1,
          unitType: 'l',
          currentPrice: 0.9,
          currentUnitPrice: 0.9,
        }),
        makeCandidate({
          productId: 'c-milk',
          supermarket: CONSUM,
          netQuantity: 1,
          unitType: 'l',
          currentPrice: 1.05,
          currentUnitPrice: 1.05,
        }),
      ],
    });

    const result = optimizeShoppingBasket({
      items: [item],
      supermarkets: ALL_MARKETS,
      excludedProductIds: new Set(),
      loyaltyCards: [],
    });

    // En singleStoreOptions Mercadona sigue liderando como alternativa de compra única
    expect(result.singleStoreOptions[0]?.supermarket.id).toBe(MERCADONA.id);
    // Pero optimalSplit y recommendedHybrid respetan el bloqueo manual a Consum
    expect(result.optimalSplit.allocations[0]?.supermarket.id).toBe(CONSUM.id);
    expect(result.recommendedHybrid.allocations[0]?.supermarket.id).toBe(
      CONSUM.id,
    );
  });
});

describe('validateOptimizerPreferencesInput y operaciones Supabase RLS simuladas', () => {
  it('valida preferencias del optimizador y rechaza rangos inválidos', () => {
    expect(
      validateOptimizerPreferencesInput({
        loyaltyCards: ['Club_Dia', 'club_dia', 'mundo_consum'],
        minSplitSavingsEur: 4.5,
        maxStoresPerTrip: 3,
        preferredSupermarketIds: [MERCADONA.id],
      }),
    ).toEqual({
      loyalty_cards: ['club_dia', 'mundo_consum'],
      min_split_savings_eur: 4.5,
      max_stores_per_trip: 3,
      preferred_supermarket_ids: [MERCADONA.id],
    });

    expect(() =>
      validateOptimizerPreferencesInput({ maxStoresPerTrip: 6 }),
    ).toThrow(/entre 1 y 5/);
    expect(() =>
      validateOptimizerPreferencesInput({ minSplitSavingsEur: -1 }),
    ).toThrow(/entre 0 € y 500 €/);
  });

  it('persiste preferencias en user_profiles y aplica locked_supermarket_id en shopping_list_items', async () => {
    const updatedItems: Array<{ id: string; locked_supermarket_id: string | null }> =
      [];
    const upsertedProfiles: unknown[] = [];

    const listId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const itemId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    const supabaseStub = {
      from: (table: string) => {
        if (table === 'user_profiles') {
          return {
            upsert: (payload: Record<string, unknown>) => {
              upsertedProfiles.push(payload);
              return {
                select: () => ({
                  single: async () => ({
                    data: {
                      user_id: payload.user_id,
                      default_postal_code: '28010',
                      loyalty_cards: payload.loyalty_cards,
                      min_split_savings_eur: payload.min_split_savings_eur,
                      max_stores_per_trip: payload.max_stores_per_trip,
                      preferred_supermarket_ids:
                        payload.preferred_supermarket_ids,
                      created_at: '2026-12-05T10:00:00Z',
                      updated_at: '2026-12-05T10:00:00Z',
                    },
                    error: null,
                  }),
                }),
              };
            },
          };
        }
        if (table === 'shopping_lists') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { id: listId }, error: null }),
              }),
            }),
            update: () => ({
              eq: vi.fn().mockResolvedValue({ error: null }),
            }),
          };
        }
        if (table === 'shopping_list_items') {
          return {
            update: (patch: { locked_supermarket_id: string | null }) => ({
              eq: (_col1: string, idVal: string) => ({
                eq: () => ({
                  select: () => ({
                    maybeSingle: async () => {
                      updatedItems.push({
                        id: idVal,
                        locked_supermarket_id: patch.locked_supermarket_id,
                      });
                      return { data: { id: idVal }, error: null };
                    },
                  }),
                }),
              }),
            }),
          };
        }
        throw new Error(`Tabla inesperada: ${table}`);
      },
    } as unknown as TypedSupabaseClient;

    const saved = await updateUserOptimizerPreferences(
      'user-1',
      {
        loyaltyCards: ['club_dia'],
        minSplitSavingsEur: 3.5,
        maxStoresPerTrip: 2,
        preferredSupermarketIds: [MERCADONA.id, DIA.id],
      },
      { supabase: supabaseStub },
    );
    expect(upsertedProfiles).toHaveLength(1);
    expect(saved.loyaltyCards).toEqual(['club_dia']);
    expect(saved.minSplitSavingsEur).toBe(3.5);

    const applied = await applyBasketOptimizationAssignment(
      'user-1',
      listId,
      [{ itemId, supermarketId: DIA.id }],
      { supabase: supabaseStub },
    );
    expect(applied.updatedCount).toBe(1);
    expect(updatedItems).toEqual([
      { id: itemId, locked_supermarket_id: DIA.id },
    ]);
  });
});
