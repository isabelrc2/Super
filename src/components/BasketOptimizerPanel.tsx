'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import {
  formatUnitSuffix,
  LOYALTY_CARD_OPTIONS,
  type BasketOptimizationPageData,
  type ItemSupermarketAssignment,
  type OptimizedItemAllocation,
  type SingleStoreOption,
  type StoreBasketAllocation,
} from '@/lib/basket-optimizer';
import {
  COLLABORATOR_ROLE_META,
  computeOptimizerAllocationsExpenseBreakdown,
  type ShoppingListCollaborator,
} from '@/lib/list-collaboration-service';
import type { ExpenseScope, QuantityUnit } from '@/lib/supabase';

type Props = {
  initialData: BasketOptimizationPageData;
};

type SelectedScenarioKey = 'recommended' | 'optimal' | `single:${string}`;

const MARKET_BADGES: Record<string, string> = {
  mercadona: 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-600/20',
  dia: 'bg-rose-50 text-rose-800 ring-1 ring-rose-600/20',
  consum: 'bg-amber-50 text-amber-800 ring-1 ring-amber-600/20',
  carrefour: 'bg-sky-50 text-sky-800 ring-1 ring-sky-600/20',
  bm: 'bg-indigo-50 text-indigo-800 ring-1 ring-indigo-600/20',
  ahorramas: 'bg-orange-50 text-orange-800 ring-1 ring-orange-600/20',
  alcampo: 'bg-violet-50 text-violet-800 ring-1 ring-violet-600/20',
  eci: 'bg-teal-50 text-teal-800 ring-1 ring-teal-600/20',
  lidl: 'bg-blue-50 text-blue-800 ring-1 ring-blue-600/20',
  aldi: 'bg-cyan-50 text-cyan-800 ring-1 ring-cyan-600/20',
};

function formatEuroEs(value: number | null): string {
  if (value === null) {
    return '—';
  }
  return new Intl.NumberFormat('es-ES', {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

function formatUnitPriceEs(
  value: number | null,
  unitType: string | null,
): string {
  if (value === null) {
    return '—';
  }
  const num = new Intl.NumberFormat('es-ES', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 3,
  }).format(value);
  return `${num} ${formatUnitSuffix(unitType)}`;
}

function formatWeightEs(kg: number): string {
  return `${new Intl.NumberFormat('es-ES', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 2,
  }).format(kg)} kg`;
}

function formatQuantityEs(quantity: number, unit: QuantityUnit): string {
  const num = new Intl.NumberFormat('es-ES', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(quantity);
  return `${num} ${unit}`;
}

function resolveMemberDisplayName(
  userId: string,
  collaborators: ShoppingListCollaborator[],
): string {
  const found = collaborators.find((c) => c.userId === userId);
  if (found) {
    return found.isCurrentUser ? `${found.displayName} (tú)` : found.displayName;
  }
  return `Miembro #${userId.slice(0, 4)}`;
}

function AllocationRow({
  alloc,
  availableSupermarkets,
  collaborators,
  canEdit,
  busy,
  onLockSupermarket,
  onUpdateExpenseScope,
}: {
  alloc: OptimizedItemAllocation;
  availableSupermarkets: Array<{ id: string; slug: string; name: string }>;
  collaborators: ShoppingListCollaborator[];
  canEdit: boolean;
  busy: boolean;
  onLockSupermarket: (
    itemId: string,
    supermarketId: string | null,
  ) => Promise<void>;
  onUpdateExpenseScope: (
    itemId: string,
    expenseScope: ExpenseScope,
    assignedToUserId: string | null,
  ) => Promise<void>;
}) {
  const personalLabel =
    alloc.expenseScope === 'personal'
      ? resolveMemberDisplayName(alloc.assignedToUserId, collaborators)
      : null;
  const scopeSelectValue =
    alloc.expenseScope === 'personal'
      ? `personal:${alloc.assignedToUserId}`
      : 'shared';

  return (
    <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-stone-200 bg-white p-3.5">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          {alloc.sectionBreadcrumb && (
            <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[10px] font-semibold text-stone-600">
              {alloc.sectionBreadcrumb}
            </span>
          )}
          {alloc.qualityTier === 1 && (
            <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800 ring-1 ring-amber-600/20">
              ★ Favorito
            </span>
          )}
          {alloc.appliedLoyaltyCard && (
            <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-800 ring-1 ring-indigo-600/20">
              Tarjeta Club
            </span>
          )}
          {alloc.appliedPromo && alloc.promoLabel && (
            <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-800 ring-1 ring-emerald-600/20">
              Promo {alloc.promoLabel}
            </span>
          )}
          <span
            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
              alloc.expenseScope === 'personal'
                ? 'bg-amber-50 text-amber-800'
                : 'bg-stone-100 text-stone-600'
            }`}
          >
            {alloc.expenseScope === 'personal'
              ? `Personal${personalLabel ? ` · ${personalLabel}` : ''}`
              : 'Común'}
          </span>
          {alloc.lockedSupermarketId && (
            <span className="rounded-full bg-stone-900 px-2 py-0.5 text-[10px] font-semibold text-white">
              Fijado manualmente
            </span>
          )}
        </div>

        <div className="mt-1 flex flex-wrap items-baseline gap-2">
          <p className="text-sm font-semibold text-stone-950">
            {alloc.displayName}
          </p>
          <span className="font-mono text-xs text-stone-500">
            × {formatQuantityEs(alloc.quantity, alloc.quantityUnit)}
            {alloc.packs > 1 ? ` (${alloc.packs} env.)` : ''}
          </span>
        </div>

        <p className="mt-0.5 text-xs text-stone-600">
          {alloc.rawName} ({alloc.formattedFormat}) ·{' '}
          <span className="font-mono">
            {formatUnitPriceEs(alloc.effectiveUnitPrice, alloc.unitType)}
          </span>
          {alloc.estimatedWeightKg > 0 && (
            <span className="ml-2 font-mono text-stone-500">
              · ~{formatWeightEs(alloc.estimatedWeightKg)}
            </span>
          )}
        </p>

        <div className="mt-2 flex flex-wrap items-center gap-2">
          <label className="text-[11px] font-semibold text-stone-500">
            Bloqueo manual:
          </label>
          <select
            aria-label={`Bloquear supermercado para ${alloc.displayName}`}
            value={alloc.lockedSupermarketId ?? ''}
            disabled={busy || !canEdit}
            onChange={(e) =>
              void onLockSupermarket(alloc.itemId, e.target.value || null)
            }
            className="rounded-lg border border-stone-200 bg-stone-50 px-2 py-1 text-xs text-stone-700 outline-none focus:border-stone-900 disabled:opacity-50"
          >
            <option value="">Automático</option>
            {availableSupermarkets.map((m) => (
              <option key={m.id} value={m.id}>
                Fijar en {m.name}
              </option>
            ))}
          </select>

          {canEdit && (
            <select
              aria-label={`Ámbito de gasto para ${alloc.displayName}`}
              value={scopeSelectValue}
              disabled={busy}
              onChange={(e) => {
                const raw = e.target.value;
                if (raw === 'shared') {
                  void onUpdateExpenseScope(alloc.itemId, 'shared', null);
                } else if (raw.startsWith('personal:')) {
                  void onUpdateExpenseScope(
                    alloc.itemId,
                    'personal',
                    raw.slice('personal:'.length),
                  );
                }
              }}
              className="rounded-lg border border-stone-200 bg-stone-50 px-2 py-1 text-xs text-stone-700 outline-none focus:border-stone-900 disabled:opacity-50"
            >
              <option value="shared">Gasto: Común</option>
              {collaborators.map((member) => (
                <option key={member.userId} value={`personal:${member.userId}`}>
                  Personal · {member.displayName}
                  {member.isCurrentUser ? ' (tú)' : ''}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      <div className="text-right font-mono tabular-nums">
        <div className="text-sm font-bold text-stone-950">
          {formatEuroEs(alloc.effectiveLineTotal)}
        </div>
        {alloc.lineSavings > 0 && (
          <div className="text-[11px] text-stone-400 line-through">
            {formatEuroEs(alloc.regularLineTotal)}
          </div>
        )}
        {alloc.lineSavings > 0 && (
          <div className="text-[11px] font-semibold text-emerald-700">
            -{formatEuroEs(alloc.lineSavings)}
          </div>
        )}
      </div>
    </div>
  );
}

export default function BasketOptimizerPanel({ initialData }: Props) {
  const [data, setData] = useState<BasketOptimizationPageData>(initialData);
  const [selectedScenario, setSelectedScenario] =
    useState<SelectedScenarioKey>('recommended');

  // Estado editable de preferencias
  const [loyaltyCards, setLoyaltyCards] = useState<string[]>(
    initialData.savedPreferences.loyaltyCards,
  );
  const [minSplitSavingsEur, setMinSplitSavingsEur] = useState<string>(
    String(initialData.savedPreferences.minSplitSavingsEur),
  );
  const [maxStoresPerTrip, setMaxStoresPerTrip] = useState<number>(
    initialData.savedPreferences.maxStoresPerTrip,
  );
  const [preferredSupermarketIds, setPreferredSupermarketIds] = useState<
    string[]
  >(initialData.savedPreferences.preferredSupermarketIds);
  const [preferFavoritesBias, setPreferFavoritesBias] = useState<boolean>(
    initialData.optimization.appliedPreferences.preferFavoritesBias,
  );

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [appliedSuccess, setAppliedSuccess] = useState(false);

  const listId = data.list.id;
  const postalCode = data.postalCode;
  const { optimization, availableSupermarkets, itemsMeta } = data;

  const lockedItemsCount = itemsMeta.filter(
    (item) => item.lockedSupermarketId !== null,
  ).length;

  function toggleLoyaltyCard(code: string) {
    setLoyaltyCards((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code],
    );
  }

  function togglePreferredStore(storeId: string) {
    setPreferredSupermarketIds((prev) =>
      prev.includes(storeId)
        ? prev.filter((id) => id !== storeId)
        : [...prev, storeId],
    );
  }

  async function handleSavePreferences(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsedMinSavings = Number(minSplitSavingsEur);
    if (
      !Number.isFinite(parsedMinSavings) ||
      parsedMinSavings < 0 ||
      parsedMinSavings > 500
    ) {
      setError('El ahorro mínimo debe estar entre 0 € y 500 €.');
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);
    setAppliedSuccess(false);
    try {
      const response = await fetch(`/api/lists/${listId}/optimize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save_preferences',
          postalCode,
          loyaltyCards,
          minSplitSavingsEur: parsedMinSavings,
          maxStoresPerTrip,
          preferredSupermarketIds,
          preferFavoritesBias,
        }),
      });
      const json = (await response.json()) as {
        error?: string;
        data?: BasketOptimizationPageData;
      };
      if (!response.ok || !json.data) {
        throw new Error(
          json.error ?? 'No se pudieron guardar las preferencias.',
        );
      }
      setData(json.data);
      setNotice('Preferencias guardadas y cesta recalculada.');
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudieron guardar las preferencias.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleFavoritesBias(nextValue: boolean) {
    setPreferFavoritesBias(nextValue);
    setBusy(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        cp: postalCode,
        preferFavorites: String(nextValue),
        minSplitSavings: minSplitSavingsEur,
        maxStores: String(maxStoresPerTrip),
        cards: loyaltyCards.join(','),
        preferredStores: preferredSupermarketIds.join(','),
      });
      const res = await fetch(
        `/api/lists/${listId}/optimize?${params.toString()}`,
        { cache: 'no-store' },
      );
      const json = (await res.json()) as BasketOptimizationPageData & {
        error?: string;
      };
      if (!res.ok) {
        throw new Error(json.error ?? 'Error recalculando la cesta.');
      }
      setData(json);
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'Error recalculando la cesta.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleLockSupermarket(
    itemId: string,
    supermarketId: string | null,
  ) {
    setBusy(true);
    setError(null);
    setNotice(null);
    setAppliedSuccess(false);
    try {
      const response = await fetch(`/api/lists/${listId}/optimize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'lock_item',
          postalCode,
          preferFavoritesBias,
          itemId,
          supermarketId,
        }),
      });
      const json = (await response.json()) as {
        error?: string;
        data?: BasketOptimizationPageData;
      };
      if (!response.ok || !json.data) {
        throw new Error(
          json.error ?? 'No se pudo actualizar el bloqueo manual del ítem.',
        );
      }
      setData(json.data);
      setNotice(
        supermarketId
          ? 'Supermercado bloqueado para el ítem y cesta recalculada.'
          : 'Bloqueo manual liberado y cesta recalculada.',
      );
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudo actualizar el bloqueo manual.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleApplyAssignments(
    assignments: ItemSupermarketAssignment[],
    label: string,
  ) {
    if (assignments.length === 0) {
      setError('No hay ítems asignables en este escenario.');
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);
    setAppliedSuccess(false);
    try {
      const response = await fetch(`/api/lists/${listId}/optimize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'apply_assignment',
          postalCode,
          preferFavoritesBias,
          assignments,
        }),
      });
      const json = (await response.json()) as {
        error?: string;
        updatedCount?: number;
        data?: BasketOptimizationPageData;
      };
      if (!response.ok || !json.data) {
        throw new Error(json.error ?? 'No se pudo aplicar la asignación.');
      }
      setData(json.data);
      setAppliedSuccess(true);
      setNotice(
        `Asignación "${label}" aplicada sobre ${json.updatedCount ?? assignments.length} ítems de la lista.`,
      );
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'No se pudo aplicar la asignación.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleClearAllLocks() {
    const locked = itemsMeta.filter((i) => i.lockedSupermarketId !== null);
    if (locked.length === 0) {
      return;
    }
    await handleApplyAssignments(
      locked.map((i) => ({ itemId: i.itemId, supermarketId: null })),
      'Restablecer bloqueos automáticos',
    );
    setAppliedSuccess(false);
  }

  async function handleUpdateItemExpenseScope(
    itemId: string,
    expenseScope: ExpenseScope,
    assignedToUserId: string | null,
  ) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const patchRes = await fetch(`/api/lists/${listId}/items`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemId,
          expenseScope,
          assignedToUserId,
        }),
      });
      const patchJson = (await patchRes.json()) as { error?: string };
      if (!patchRes.ok) {
        throw new Error(
          patchJson.error ?? 'No se pudo actualizar el ámbito de gasto.',
        );
      }

      const params = new URLSearchParams({
        cp: postalCode,
        preferFavorites: String(preferFavoritesBias),
        minSplitSavings: minSplitSavingsEur,
        maxStores: String(maxStoresPerTrip),
        cards: loyaltyCards.join(','),
        preferredStores: preferredSupermarketIds.join(','),
      });
      const res = await fetch(
        `/api/lists/${listId}/optimize?${params.toString()}`,
        { cache: 'no-store' },
      );
      const fresh = (await res.json()) as BasketOptimizationPageData & {
        error?: string;
      };
      if (!res.ok) {
        throw new Error(fresh.error ?? 'Error recalculando el reparto.');
      }
      setData(fresh);
      setNotice('Ámbito de gasto actualizado y reparto del hogar recalculado.');
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudo actualizar el ámbito de gasto.',
      );
    } finally {
      setBusy(false);
    }
  }

  // Resolver detalle activo según la tarjeta seleccionada
  let activeTitle = 'Recomendación Inteligente';
  let activeStores: StoreBasketAllocation[] = optimization.recommendedHybrid.stores;
  let activeAllocations: OptimizedItemAllocation[] =
    optimization.recommendedHybrid.allocations;
  let activeTotal = optimization.recommendedHybrid.totalPrice;
  let activeWeightKg = optimization.recommendedHybrid.estimatedWeightKg;
  let activeSharedTotal = optimization.recommendedHybrid.sharedTotal;
  let activePersonalTotal = optimization.recommendedHybrid.personalTotal;
  let activePromoSavings = optimization.recommendedHybrid.promoAndLoyaltySavings;
  let activeMissing = optimization.recommendedHybrid.missingItems;
  let activeAssignments: ItemSupermarketAssignment[] =
    optimization.recommendedHybrid.allocations.map((a) => ({
      itemId: a.itemId,
      supermarketId: a.supermarket.id,
    }));

  if (selectedScenario === 'optimal') {
    activeTitle = 'Ahorro Máximo Multi-Supermercado';
    activeStores = optimization.optimalSplit.stores;
    activeAllocations = optimization.optimalSplit.allocations;
    activeTotal = optimization.optimalSplit.totalPrice;
    activeWeightKg = optimization.optimalSplit.estimatedWeightKg;
    activeSharedTotal = optimization.optimalSplit.sharedTotal;
    activePersonalTotal = optimization.optimalSplit.personalTotal;
    activePromoSavings = optimization.optimalSplit.promoAndLoyaltySavings;
    activeMissing = optimization.optimalSplit.missingItems;
    activeAssignments = optimization.optimalSplit.allocations.map((a) => ({
      itemId: a.itemId,
      supermarketId: a.supermarket.id,
    }));
  } else if (selectedScenario.startsWith('single:')) {
    const storeId = selectedScenario.slice('single:'.length);
    const found: SingleStoreOption | undefined =
      optimization.singleStoreOptions.find((o) => o.supermarket.id === storeId);
    if (found) {
      activeTitle = `Compra única en ${found.supermarket.name}`;
      activeStores = [
        {
          supermarket: found.supermarket,
          items: found.allocations,
          itemCount: found.allocations.length,
          subtotal: found.totalPrice,
          regularSubtotal: found.regularTotalPrice,
          promoAndLoyaltySavings: found.promoAndLoyaltySavings,
          estimatedWeightKg: found.estimatedWeightKg,
          sharedSubtotal: found.sharedTotal,
          personalSubtotal: found.personalTotal,
        },
      ];
      activeAllocations = found.allocations;
      activeTotal = found.totalPrice;
      activeWeightKg = found.estimatedWeightKg;
      activeSharedTotal = found.sharedTotal;
      activePersonalTotal = found.personalTotal;
      activePromoSavings = found.promoAndLoyaltySavings;
      activeMissing = found.missingItems;
      activeAssignments = found.allocations.map((a) => ({
        itemId: a.itemId,
        supermarketId: found.supermarket.id,
      }));
    }
  }

  const activeExpenseBreakdown = computeOptimizerAllocationsExpenseBreakdown(
    activeAllocations,
    data.collaborators,
  );

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
      {/* Cabecera */}
      <header className="border-b border-stone-200 pb-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link
            href={`/listas/${listId}?cp=${encodeURIComponent(postalCode)}`}
            className="text-xs font-semibold text-stone-500 hover:text-stone-900"
          >
            ← Volver a la lista
          </Link>

          <Link
            href={`/listas/${listId}?cp=${encodeURIComponent(postalCode)}&modo=supermercado`}
            className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-900 transition hover:bg-emerald-100"
          >
            Abrir Modo Supermercado →
          </Link>
        </div>

        <div className="mt-4 flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-xs font-semibold uppercase tracking-[0.2em] text-emerald-700">
                Optimizador de Cesta · CP {postalCode}
              </p>
              {data.collaborators.length > 1 && (
                <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-800 ring-1 ring-indigo-600/20">
                  Hogar · {data.collaborators.length} miembros
                </span>
              )}
              {!data.isOwner && (
                <span className="rounded-full bg-stone-100 px-2.5 py-0.5 text-[11px] font-semibold text-stone-700">
                  {COLLABORATOR_ROLE_META[data.currentUserRole].shortLabel}
                </span>
              )}
            </div>
            <h1 className="mt-1 font-serif text-3xl font-bold tracking-tight text-stone-950">
              {data.list.name}
            </h1>
            <p className="mt-1 text-sm text-stone-600">
              Evaluando{' '}
              <strong className="font-semibold text-stone-900">
                {optimization.totalOptimizableCount} ítems pendientes
              </strong>{' '}
              con promociones por volumen, tarjetas de fidelidad, límites de
              formato y peso estimado de bolsas.
            </p>
          </div>

          {lockedItemsCount > 0 && data.canEdit && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleClearAllLocks()}
              className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50 disabled:opacity-50"
            >
              Quitar bloqueos manuales ({lockedItemsCount})
            </button>
          )}
        </div>
      </header>

      {!data.canEdit && (
        <div className="mt-6 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-950">
          <strong>Modo Solo lectura:</strong> puedes simular escenarios y
          revisar el reparto de gastos por miembro, pero solo el propietario o
          los editores pueden aplicar asignaciones sobre la lista.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mt-6 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
        >
          {error}
        </div>
      )}

      {notice && (
        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          <span>{notice}</span>
          {appliedSuccess && (
            <Link
              href={`/listas/${listId}?cp=${encodeURIComponent(postalCode)}&modo=supermercado`}
              className="rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800"
            >
              Ir a Modo Supermercado →
            </Link>
          )}
        </div>
      )}

      {/* Panel de Tarjetas Club y Preferencias de Viaje */}
      <section className="mt-6 rounded-2xl border border-stone-200 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-serif text-lg font-bold text-stone-950">
              Tarjetas Club y Reglas de Optimización
            </h2>
            <p className="text-xs text-stone-500">
              Activa tus tarjetas de fidelidad para aplicar precios exclusivos y
              define cuánto ahorro justifica ir a un segundo supermercado.
            </p>
          </div>
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-stone-200 bg-stone-50 px-3 py-1.5 text-xs font-semibold text-stone-700">
            <input
              type="checkbox"
              checked={preferFavoritesBias}
              disabled={busy}
              onChange={(e) => void handleToggleFavoritesBias(e.target.checked)}
              className="h-4 w-4 rounded border-stone-300 text-emerald-700 focus:ring-emerald-600"
            />
            Sesgo 3 % a ★ Favoritos
          </label>
        </div>

        <form onSubmit={handleSavePreferences} className="mt-4 space-y-4">
          {/* Tarjetas club */}
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
              Tus tarjetas de fidelidad
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {LOYALTY_CARD_OPTIONS.map((card) => {
                const active = loyaltyCards.includes(card.code);
                return (
                  <button
                    key={card.code}
                    type="button"
                    onClick={() => toggleLoyaltyCard(card.code)}
                    className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                      active
                        ? 'bg-stone-900 text-white shadow-xs'
                        : 'border border-stone-300 bg-stone-50 text-stone-700 hover:bg-stone-100'
                    }`}
                  >
                    {active ? '✓ ' : '+ '}
                    {card.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label
                htmlFor="opt-min-savings"
                className="block text-[11px] font-semibold uppercase tracking-wider text-stone-500"
              >
                Ahorro mínimo para dividir (€)
              </label>
              <input
                id="opt-min-savings"
                type="number"
                step="0.5"
                min="0"
                max="500"
                value={minSplitSavingsEur}
                onChange={(e) => setMinSplitSavingsEur(e.target.value)}
                className="mt-1 w-full rounded-lg border border-stone-300 bg-stone-50/50 px-3 py-2 font-mono text-sm text-stone-900 outline-none focus:border-stone-900 focus:bg-white"
              />
            </div>

            <div>
              <label
                htmlFor="opt-max-stores"
                className="block text-[11px] font-semibold uppercase tracking-wider text-stone-500"
              >
                Máx. supermercados por viaje
              </label>
              <select
                id="opt-max-stores"
                value={maxStoresPerTrip}
                onChange={(e) => setMaxStoresPerTrip(Number(e.target.value))}
                className="mt-1 w-full rounded-lg border border-stone-300 bg-stone-50/50 px-3 py-2 text-sm text-stone-900 outline-none focus:border-stone-900 focus:bg-white"
              >
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    Hasta {n} {n === 1 ? 'supermercado' : 'supermercados'}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-end">
              <button
                type="submit"
                disabled={busy}
                className="w-full rounded-lg bg-stone-900 px-4 py-2 text-sm font-semibold text-white transition hover:bg-stone-800 disabled:opacity-50"
              >
                {busy ? 'Recalculando...' : 'Guardar preferencias y recalcular'}
              </button>
            </div>
          </div>

          {availableSupermarkets.length > 0 && (
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                Supermercados preferidos (vacío = todos los disponibles en tu CP)
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {availableSupermarkets.map((market) => {
                  const selected = preferredSupermarketIds.includes(market.id);
                  return (
                    <button
                      key={market.id}
                      type="button"
                      onClick={() => togglePreferredStore(market.id)}
                      className={`rounded-lg px-3 py-1 text-xs font-semibold transition ${
                        selected
                          ? 'bg-emerald-700 text-white'
                          : 'border border-stone-200 bg-stone-50 text-stone-600 hover:bg-stone-100'
                      }`}
                    >
                      {market.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </form>
      </section>

      {optimization.totalOptimizableCount === 0 ? (
        <section className="mt-8 rounded-2xl border border-dashed border-stone-300 bg-stone-50 p-10 text-center">
          <p className="text-sm font-semibold text-stone-800">
            No hay productos ni grupos de sustitutos pendientes en esta lista.
          </p>
          <p className="mt-1 text-xs text-stone-500">
            Añade productos del catálogo o grupos de sustitutos sin marcar en tu
            lista para comparar escenarios de compra.
          </p>
          <Link
            href={`/listas/${listId}?cp=${encodeURIComponent(postalCode)}`}
            className="mt-4 inline-block rounded-lg bg-stone-900 px-4 py-2 text-xs font-semibold text-white hover:bg-stone-800"
          >
            Volver a añadir ítems
          </Link>
        </section>
      ) : (
        <>
          {/* Comparativa de los 3 escenarios */}
          <section className="mt-8">
            <h2 className="font-serif text-xl font-bold text-stone-950">
              Comparativa de Escenarios
            </h2>

            <div className="mt-4 grid gap-4 lg:grid-cols-2">
              {/* Escenario 1: Recomendación Híbrida */}
              <article
                className={`flex flex-col justify-between rounded-2xl border p-5 transition ${
                  selectedScenario === 'recommended'
                    ? 'border-emerald-600 bg-emerald-50/40 ring-1 ring-emerald-600/30'
                    : 'border-stone-200 bg-white'
                }`}
              >
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="rounded-full bg-emerald-700 px-2.5 py-0.5 text-[11px] font-bold text-white">
                      Recomendación inteligente
                    </span>
                    <span className="font-mono text-xs font-semibold text-stone-600">
                      {optimization.recommendedHybrid.storeCount}{' '}
                      {optimization.recommendedHybrid.storeCount === 1
                        ? 'tienda'
                        : 'tiendas'}{' '}
                      · ~{formatWeightEs(optimization.recommendedHybrid.estimatedWeightKg)}
                    </span>
                  </div>

                  <div className="mt-3 flex items-baseline justify-between gap-2">
                    <div className="font-mono text-3xl font-bold tabular-nums text-stone-950">
                      {formatEuroEs(optimization.recommendedHybrid.totalPrice)}
                    </div>
                    <span className="text-xs font-semibold text-stone-600">
                      Cobertura {optimization.recommendedHybrid.coveredCount}/
                      {optimization.totalOptimizableCount} (
                      {optimization.recommendedHybrid.coveragePct}%)
                    </span>
                  </div>

                  <p className="mt-2 text-xs leading-relaxed text-stone-700">
                    {optimization.recommendedHybrid.explanation}
                  </p>

                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {optimization.recommendedHybrid.stores.map((s) => (
                      <span
                        key={s.supermarket.id}
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                          MARKET_BADGES[s.supermarket.slug.toLowerCase()] ??
                          'bg-stone-100 text-stone-800'
                        }`}
                      >
                        {s.supermarket.name}: {formatEuroEs(s.subtotal)} (
                        {s.itemCount})
                      </span>
                    ))}
                  </div>
                </div>

                <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-stone-200/70 pt-3">
                  <button
                    type="button"
                    onClick={() => setSelectedScenario('recommended')}
                    className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                  >
                    Ver desglose
                  </button>
                  <button
                    type="button"
                    disabled={busy || !data.canEdit}
                    onClick={() =>
                      void handleApplyAssignments(
                        optimization.recommendedHybrid.allocations.map((a) => ({
                          itemId: a.itemId,
                          supermarketId: a.supermarket.id,
                        })),
                        'Recomendación inteligente',
                      )
                    }
                    className="rounded-lg bg-emerald-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                  >
                    Aplicar recomendación
                  </button>
                </div>
              </article>

              {/* Escenario 2: Ahorro Máximo Multi-Supermercado */}
              <article
                className={`flex flex-col justify-between rounded-2xl border p-5 transition ${
                  selectedScenario === 'optimal'
                    ? 'border-stone-900 bg-stone-50 ring-1 ring-stone-900/20'
                    : 'border-stone-200 bg-white'
                }`}
              >
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="rounded-full bg-stone-900 px-2.5 py-0.5 text-[11px] font-bold text-white">
                      Ahorro máximo multi-súper
                    </span>
                    <span className="font-mono text-xs font-semibold text-stone-600">
                      {optimization.optimalSplit.storeCount}{' '}
                      {optimization.optimalSplit.storeCount === 1
                        ? 'tienda'
                        : 'tiendas'}{' '}
                      · ~{formatWeightEs(optimization.optimalSplit.estimatedWeightKg)}
                    </span>
                  </div>

                  <div className="mt-3 flex items-baseline justify-between gap-2">
                    <div className="font-mono text-3xl font-bold tabular-nums text-stone-950">
                      {formatEuroEs(optimization.optimalSplit.totalPrice)}
                    </div>
                    {optimization.optimalSplit.savingsVsBestSingleEur > 0 && (
                      <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 font-mono text-xs font-bold text-emerald-800">
                        Ahorro{' '}
                        {formatEuroEs(
                          optimization.optimalSplit.savingsVsBestSingleEur,
                        )}{' '}
                        vs 1 súper
                      </span>
                    )}
                  </div>

                  <p className="mt-2 text-xs leading-relaxed text-stone-600">
                    Combina el mejor precio efectivo de cada producto sin límite
                    de supermercados
                    {preferFavoritesBias
                      ? ' (con sesgo del 3 % a favor de tus ★ Favoritos).'
                      : ' (precio mínimo estricto).'}
                  </p>

                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {optimization.optimalSplit.stores.map((s) => (
                      <span
                        key={s.supermarket.id}
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                          MARKET_BADGES[s.supermarket.slug.toLowerCase()] ??
                          'bg-stone-100 text-stone-800'
                        }`}
                      >
                        {s.supermarket.name}: {formatEuroEs(s.subtotal)} (
                        {s.itemCount})
                      </span>
                    ))}
                  </div>
                </div>

                <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-stone-200/70 pt-3">
                  <button
                    type="button"
                    onClick={() => setSelectedScenario('optimal')}
                    className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                  >
                    Ver desglose
                  </button>
                  <button
                    type="button"
                    disabled={busy || !data.canEdit}
                    onClick={() =>
                      void handleApplyAssignments(
                        optimization.optimalSplit.allocations.map((a) => ({
                          itemId: a.itemId,
                          supermarketId: a.supermarket.id,
                        })),
                        'Ahorro máximo multi-súper',
                      )
                    }
                    className="rounded-lg bg-stone-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
                  >
                    Aplicar ahorro máximo
                  </button>
                </div>
              </article>
            </div>

            {/* Escenario 3: Ranking de Compra Única por Supermercado */}
            <div className="mt-5 rounded-2xl border border-stone-200 bg-white p-5">
              <h3 className="font-serif text-base font-bold text-stone-950">
                Compra en un Único Supermercado
              </h3>
              <p className="mt-0.5 text-xs text-stone-500">
                Ranking ordenado por mayor cobertura de tu lista y menor coste
                total.
              </p>

              {optimization.singleStoreOptions.length === 0 ? (
                <p className="mt-3 text-xs italic text-stone-500">
                  Ningún supermercado tiene precios activos en tu CP para los
                  ítems pendientes.
                </p>
              ) : (
                <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {optimization.singleStoreOptions.map((opt) => {
                    const key: SelectedScenarioKey = `single:${opt.supermarket.id}`;
                    const isSelected = selectedScenario === key;
                    return (
                      <div
                        key={opt.supermarket.id}
                        className={`flex flex-col justify-between rounded-xl border p-3.5 transition ${
                          isSelected
                            ? 'border-stone-900 bg-stone-50'
                            : 'border-stone-200 bg-white'
                        }`}
                      >
                        <div>
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                                MARKET_BADGES[
                                  opt.supermarket.slug.toLowerCase()
                                ] ?? 'bg-stone-100 text-stone-800'
                              }`}
                            >
                              {opt.supermarket.name}
                            </span>
                            <span className="font-mono text-[11px] text-stone-500">
                              ~{formatWeightEs(opt.estimatedWeightKg)}
                            </span>
                          </div>
                          <div className="mt-2 font-mono text-xl font-bold tabular-nums text-stone-950">
                            {formatEuroEs(opt.totalPrice)}
                          </div>
                          <p className="mt-1 text-xs text-stone-600">
                            Cubre {opt.coveredCount}/{opt.totalOptimizableCount}{' '}
                            ({opt.coveragePct}%)
                          </p>
                          {opt.promoAndLoyaltySavings > 0 && (
                            <p className="mt-0.5 font-mono text-[11px] font-semibold text-emerald-700">
                              Promos/Club: -{formatEuroEs(opt.promoAndLoyaltySavings)}
                            </p>
                          )}
                        </div>

                        <div className="mt-3 flex items-center gap-1.5 pt-2">
                          <button
                            type="button"
                            onClick={() => setSelectedScenario(key)}
                            className="flex-1 rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-stone-700 hover:bg-stone-50"
                          >
                            Ver
                          </button>
                          <button
                            type="button"
                            disabled={busy || !data.canEdit}
                            onClick={() =>
                              void handleApplyAssignments(
                                opt.allocations.map((a) => ({
                                  itemId: a.itemId,
                                  supermarketId: opt.supermarket.id,
                                })),
                                `Compra única en ${opt.supermarket.name}`,
                              )
                            }
                            className="flex-1 rounded-lg bg-stone-900 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
                          >
                            Aplicar
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>

          {/* Desglose detallado del escenario seleccionado */}
          <section className="mt-8">
            <div className="flex flex-wrap items-end justify-between gap-4 border-b border-stone-200 pb-4">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                  Desglose del escenario seleccionado
                </p>
                <h2 className="mt-0.5 font-serif text-2xl font-bold text-stone-950">
                  {activeTitle}
                </h2>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <div className="rounded-xl border border-stone-200 bg-white px-3.5 py-2 text-xs">
                  <span className="text-stone-500">Total: </span>
                  <strong className="font-mono font-bold text-stone-950">
                    {formatEuroEs(activeTotal)}
                  </strong>
                  <span className="mx-2 text-stone-300">|</span>
                  <span className="text-stone-500">Peso bolsas: </span>
                  <strong className="font-mono font-bold text-stone-950">
                    ~{formatWeightEs(activeWeightKg)}
                  </strong>
                  <span className="mx-2 text-stone-300">|</span>
                  <span className="text-stone-500">Común: </span>
                  <strong className="font-mono font-semibold text-stone-900">
                    {formatEuroEs(activeSharedTotal)}
                  </strong>
                  <span className="mx-1 text-stone-300">·</span>
                  <span className="text-stone-500">Personal: </span>
                  <strong className="font-mono font-semibold text-amber-800">
                    {formatEuroEs(activePersonalTotal)}
                  </strong>
                  {activePromoSavings > 0 && (
                    <>
                      <span className="mx-2 text-stone-300">|</span>
                      <span className="font-mono font-semibold text-emerald-700">
                        Ahorro promos/club: -{formatEuroEs(activePromoSavings)}
                      </span>
                    </>
                  )}
                </div>

                <button
                  type="button"
                  disabled={busy || !data.canEdit || activeAssignments.length === 0}
                  onClick={() =>
                    void handleApplyAssignments(activeAssignments, activeTitle)
                  }
                  className="rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                >
                  Aplicar asignación a la lista
                </button>
              </div>
            </div>

            {/* División de Gastos del Hogar por Miembro para el escenario activo */}
            {activeExpenseBreakdown.byMember.length > 0 && (
              <div className="mt-5 rounded-2xl border border-stone-200 bg-white p-4 shadow-2xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="font-serif text-base font-bold text-stone-950">
                      División de Gastos del Hogar ({activeTitle})
                    </h3>
                    <p className="text-xs text-stone-500">
                      Gasto común repartido entre{' '}
                      {activeExpenseBreakdown.participantCount}{' '}
                      {activeExpenseBreakdown.participantCount === 1
                        ? 'persona'
                        : 'miembros'}{' '}
                      + productos personales de cada uno.
                    </p>
                  </div>
                  <div className="rounded-lg bg-stone-50 px-3 py-1.5 font-mono text-xs text-stone-700 ring-1 ring-stone-200">
                    Cuota común:{' '}
                    <strong className="text-stone-950">
                      {formatEuroEs(activeExpenseBreakdown.sharedSharePerMember)}
                    </strong>{' '}
                    / persona
                  </div>
                </div>

                <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {activeExpenseBreakdown.byMember.map((member) => (
                    <div
                      key={member.userId}
                      className="rounded-xl border border-stone-200 bg-stone-50/60 p-3.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-stone-900 text-[10px] font-bold text-white">
                            {member.initials}
                          </span>
                          <div className="min-w-0">
                            <p className="truncate text-xs font-bold text-stone-950">
                              {member.displayName}
                              {member.isCurrentUser ? ' (tú)' : ''}
                            </p>
                            <p className="text-[10px] text-stone-500">
                              {member.role === 'former_member'
                                ? 'Antiguo miembro'
                                : COLLABORATOR_ROLE_META[member.role].shortLabel}
                            </p>
                          </div>
                        </div>
                        <div className="text-right font-mono">
                          <div className="text-sm font-bold text-emerald-800">
                            {formatEuroEs(member.totalWithSharedQuota)}
                          </div>
                          <div className="text-[10px] text-stone-500">
                            Total a aportar
                          </div>
                        </div>
                      </div>

                      <div className="mt-2.5 flex items-center justify-between border-t border-stone-200/70 pt-2 font-mono text-[11px] text-stone-600">
                        <span>
                          Común: {formatEuroEs(member.sharedQuota)}
                        </span>
                        <span className="text-amber-800">
                          Personal ({member.personalItemsCount}):{' '}
                          {formatEuroEs(member.personalTotal)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="mt-5 space-y-6">
              {activeStores.map((bucket) => (
                <div
                  key={bucket.supermarket.id}
                  className="rounded-2xl border border-stone-200 bg-stone-50/60 p-4 sm:p-5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 pb-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-full px-3 py-1 text-xs font-bold ${
                          MARKET_BADGES[
                            bucket.supermarket.slug.toLowerCase()
                          ] ?? 'bg-stone-200 text-stone-800'
                        }`}
                      >
                        {bucket.supermarket.name}
                      </span>
                      <span className="text-xs font-semibold text-stone-600">
                        {bucket.itemCount}{' '}
                        {bucket.itemCount === 1 ? 'producto' : 'productos'}
                      </span>
                      <span className="rounded-full bg-white px-2.5 py-0.5 font-mono text-xs font-semibold text-stone-700 ring-1 ring-stone-200">
                        Carga bolsas: ~{formatWeightEs(bucket.estimatedWeightKg)}
                      </span>
                    </div>

                    <div className="text-right font-mono">
                      <div className="text-sm font-bold text-stone-950">
                        Subtotal: {formatEuroEs(bucket.subtotal)}
                      </div>
                      <div className="text-[11px] text-stone-500">
                        Común {formatEuroEs(bucket.sharedSubtotal)} · Personal{' '}
                        <span className="text-amber-800">
                          {formatEuroEs(bucket.personalSubtotal)}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="mt-3 space-y-2.5">
                    {bucket.items.map((alloc) => (
                      <AllocationRow
                        key={alloc.itemId}
                        alloc={alloc}
                        availableSupermarkets={availableSupermarkets}
                        collaborators={data.collaborators}
                        canEdit={data.canEdit}
                        busy={busy}
                        onLockSupermarket={handleLockSupermarket}
                        onUpdateExpenseScope={handleUpdateItemExpenseScope}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>

            {activeMissing.length > 0 && (
              <div className="mt-6 rounded-xl border border-amber-200 bg-amber-50 p-4">
                <h3 className="text-xs font-bold uppercase tracking-wider text-amber-900">
                  Ítems sin cobertura en este escenario ({activeMissing.length})
                </h3>
                <ul className="mt-2 space-y-1 text-xs text-amber-900">
                  {activeMissing.map((miss) => (
                    <li key={miss.itemId}>
                      • <strong>{miss.displayName}</strong>{' '}
                      {miss.reason === 'locked_store_unavailable'
                        ? '(sin candidato elegible en el supermercado bloqueado)'
                        : miss.reason === 'not_in_store'
                          ? '(no disponible en esta cadena)'
                          : '(sin candidatos elegibles en tu CP según tus reglas)'}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {optimization.unpricedLabelItems.length > 0 && (
              <div className="mt-4 rounded-xl border border-stone-200 bg-stone-50 p-4">
                <h3 className="text-xs font-bold uppercase tracking-wider text-stone-600">
                  Notas libres sin precio de catálogo (
                  {optimization.unpricedLabelItems.length})
                </h3>
                <ul className="mt-2 flex flex-wrap gap-2 text-xs text-stone-700">
                  {optimization.unpricedLabelItems.map((note) => (
                    <li
                      key={note.itemId}
                      className="rounded-lg border border-stone-200 bg-white px-2.5 py-1"
                    >
                      {note.displayName} ×{' '}
                      {formatQuantityEs(note.quantity, note.quantityUnit)}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
