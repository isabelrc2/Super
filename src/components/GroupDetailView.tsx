'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState, type FormEvent } from 'react';
import SubstituteBarChart from '@/components/SubstituteBarChart';
import {
  CATEGORY_COLOR_PRESETS,
  computeSubstituteBarSections,
  DEFAULT_CATEGORY_COLOR,
  formatUnitSuffix,
  QUALITY_TIER_META,
  type CustomCategoryDetail,
  type EnrichedCategoryItem,
} from '@/lib/custom-categories-service';
import {
  ALLERGEN_EXCLUSION_OPTIONS,
  DIET_FILTER_OPTIONS,
  formatAllergenLabelEs,
  hasActiveNutritionFilters,
  matchesNutritionFilters,
  resolveNutritionFilters,
} from '@/lib/nutrition-service';
import type { SearchProductItem, SearchResponse } from '@/lib/search-service';
import type { QualityTier } from '@/lib/supabase';

type Props = {
  initialDetail: CustomCategoryDetail;
};

const MARKET_BADGES: Record<string, string> = {
  mercadona: 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-600/20',
  dia: 'bg-rose-50 text-rose-800 ring-1 ring-rose-600/20',
  consum: 'bg-amber-50 text-amber-800 ring-1 ring-amber-600/20',
  bm: 'bg-indigo-50 text-indigo-800 ring-1 ring-indigo-600/20',
  ahorramas: 'bg-orange-50 text-orange-800 ring-1 ring-orange-600/20',
  carrefour: 'bg-sky-50 text-sky-800 ring-1 ring-sky-600/20',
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

function ItemRuleRow({
  item,
  busy,
  onSaveRule,
  onToggleWatch,
  onToggleExclude,
  onRemove,
}: {
  item: EnrichedCategoryItem;
  busy: boolean;
  onSaveRule: (
    itemId: string,
    payload: {
      qualityTier: QualityTier;
      maxAcceptableUnitPrice: number | null;
      notes: string | null;
    },
  ) => Promise<void>;
  onToggleWatch: (productId: string, currentlyWatched: boolean) => Promise<void>;
  onToggleExclude: (
    productId: string,
    currentlyExcluded: boolean,
  ) => Promise<void>;
  onRemove: (itemId: string) => Promise<void>;
}) {
  const [tier, setTier] = useState<QualityTier>(item.qualityTier);
  const [maxUnitPrice, setMaxUnitPrice] = useState(
    item.maxAcceptableUnitPrice !== null
      ? String(item.maxAcceptableUnitPrice)
      : '',
  );
  const [notes, setNotes] = useState(item.notes ?? '');

  const isDirty =
    tier !== item.qualityTier ||
    (maxUnitPrice.trim() ? Number(maxUnitPrice) : null) !==
      item.maxAcceptableUnitPrice ||
    (notes.trim() || null) !== (item.notes ?? null);

  return (
    <div className="rounded-xl border border-stone-200 bg-white p-3.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                MARKET_BADGES[item.supermarket.slug.toLowerCase()] ??
                'bg-stone-100 text-stone-800'
              }`}
            >
              {item.supermarket.name}
            </span>
            <span className="font-mono text-xs text-stone-500">
              {item.formattedFormat}
            </span>
            {item.eligibility.isExcluded && (
              <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold text-rose-800">
                Descartado
              </span>
            )}
            {item.nutrition?.nutriscoreGrade && (
              <span className="rounded bg-stone-900 px-1.5 py-0.5 text-[10px] font-bold uppercase text-white">
                NS {item.nutrition.nutriscoreGrade.toUpperCase()}
              </span>
            )}
            {item.nutrition?.proteins100g !== null &&
              item.nutrition?.proteins100g !== undefined &&
              item.nutrition.proteins100g > 0 && (
                <span className="rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-900">
                  {item.nutrition.proteins100g.toLocaleString('es-ES', {
                    maximumFractionDigits: 1,
                  })}{' '}
                  g prot./100g
                </span>
              )}
          </div>
          <p className="mt-1 text-sm font-semibold text-stone-900">
            {item.rawName}
          </p>
          {item.nutrition && item.nutrition.allergens.length > 0 && (
            <p className="mt-0.5 text-[11px] text-amber-800">
              Alérgenos:{' '}
              {item.nutrition.allergens.map(formatAllergenLabelEs).join(', ')}
            </p>
          )}
        </div>

        <div className="text-right font-mono text-xs tabular-nums">
          <div className="font-bold text-stone-900">
            {formatUnitPriceEs(item.currentUnitPrice, item.unitType)}
          </div>
          <div className="text-stone-500">{formatEuroEs(item.currentPrice)}</div>
        </div>
      </div>

      <div className="mt-3 grid gap-2.5 sm:grid-cols-[170px_140px_1fr_auto] sm:items-end">
        <div>
          <label className="block text-[10px] font-semibold uppercase tracking-wider text-stone-500">
            Nivel de calidad
          </label>
          <select
            value={tier}
            onChange={(e) => setTier(Number(e.target.value) as QualityTier)}
            className="mt-1 w-full rounded-lg border border-stone-300 bg-stone-50/50 px-2.5 py-1.5 text-xs font-medium text-stone-900 outline-none focus:border-stone-900 focus:bg-white"
          >
            <option value={1}>1 · {QUALITY_TIER_META[1].label}</option>
            <option value={2}>2 · {QUALITY_TIER_META[2].label}</option>
            <option value={3}>3 · {QUALITY_TIER_META[3].label}</option>
          </select>
        </div>

        <div>
          <label className="block text-[10px] font-semibold uppercase tracking-wider text-stone-500">
            Tope {formatUnitSuffix(item.unitType)}
          </label>
          <input
            type="number"
            step="0.05"
            min="0.01"
            value={maxUnitPrice}
            onChange={(e) => setMaxUnitPrice(e.target.value)}
            placeholder="Sin límite"
            className="mt-1 w-full rounded-lg border border-stone-300 bg-stone-50/50 px-2.5 py-1.5 font-mono text-xs text-stone-900 outline-none focus:border-stone-900 focus:bg-white"
          />
        </div>

        <div>
          <label className="block text-[10px] font-semibold uppercase tracking-wider text-stone-500">
            Nota personal
          </label>
          <input
            type="text"
            maxLength={240}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Ej. Mejor textura, solo si baja de 1,20..."
            className="mt-1 w-full rounded-lg border border-stone-300 bg-stone-50/50 px-2.5 py-1.5 text-xs text-stone-900 outline-none focus:border-stone-900 focus:bg-white"
          />
        </div>

        <button
          type="button"
          disabled={busy || !isDirty}
          onClick={() =>
            onSaveRule(item.itemId, {
              qualityTier: tier,
              maxAcceptableUnitPrice: maxUnitPrice.trim()
                ? Number(maxUnitPrice)
                : null,
              notes: notes.trim() || null,
            })
          }
          className="rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-stone-800 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Guardar
        </button>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-stone-100 pt-2.5 text-xs">
        <button
          type="button"
          disabled={busy}
          onClick={() => onToggleWatch(item.productId, item.isWatched)}
          className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
            item.isWatched
              ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-600/25 hover:bg-emerald-100'
              : 'border border-stone-300 bg-white text-stone-700 hover:bg-stone-50'
          }`}
        >
          {item.isWatched ? '✓ Siguiendo precio' : 'Seguir precio'}
        </button>

        <button
          type="button"
          disabled={busy}
          onClick={() =>
            onToggleExclude(item.productId, item.eligibility.isExcluded)
          }
          className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
            item.eligibility.isExcluded
              ? 'bg-amber-100 text-amber-900 hover:bg-amber-200'
              : 'border border-stone-300 bg-white text-stone-700 hover:bg-stone-50'
          }`}
        >
          {item.eligibility.isExcluded ? 'Restaurar' : 'No mostrar'}
        </button>

        <button
          type="button"
          disabled={busy}
          onClick={() => onRemove(item.itemId)}
          className="ml-auto rounded-lg px-2.5 py-1 text-[11px] font-semibold text-rose-700 transition hover:bg-rose-50"
        >
          Quitar del grupo
        </button>
      </div>
    </div>
  );
}

export default function GroupDetailView({ initialDetail }: Props) {
  const router = useRouter();
  const [detail, setDetail] = useState<CustomCategoryDetail>(initialDetail);
  const [postalCode, setPostalCode] = useState(initialDetail.postalCode);

  // Campos editables de cabecera del grupo
  const [name, setName] = useState(initialDetail.category.name);
  const [description, setDescription] = useState(
    initialDetail.category.description ?? '',
  );
  const [colorHex, setColorHex] = useState(
    initialDetail.category.color_hex ?? DEFAULT_CATEGORY_COLOR,
  );
  const [maxPackSize, setMaxPackSize] = useState(
    initialDetail.category.max_pack_size !== null
      ? String(initialDetail.category.max_pack_size)
      : '',
  );
  const [isNonPerishable, setIsNonPerishable] = useState(
    initialDetail.category.is_non_perishable,
  );

  // Buscador integrado para añadir sustitutos
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchProductItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [addTier, setAddTier] = useState<QualityTier>(2);

  const [savingGroup, setSavingGroup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedDiets, setSelectedDiets] = useState<string[]>([]);
  const [excludedAllergens, setExcludedAllergens] = useState<string[]>([]);

  const categoryId = detail.category.id;
  const existingProductIds = new Set(detail.items.map((i) => i.productId));

  const groupNutritionFilters = useMemo(
    () =>
      resolveNutritionFilters({
        diet: selectedDiets,
        excludeAllergens: excludedAllergens,
      }),
    [selectedDiets, excludedAllergens],
  );
  const hasGroupNutritionFilters = hasActiveNutritionFilters(
    groupNutritionFilters,
  );
  const hasAnyItemNutrition = detail.items.some((item) =>
    Boolean(item.nutrition),
  );

  const chartData = useMemo(() => {
    if (!hasGroupNutritionFilters) {
      return {
        sections: detail.barSections,
        unpricedItems: detail.unpricedItems,
      };
    }
    const filtered = detail.items.filter((item) =>
      matchesNutritionFilters(item.nutrition, groupNutritionFilters),
    );
    return computeSubstituteBarSections(filtered, { includeIneligible: true });
  }, [
    detail.barSections,
    detail.items,
    detail.unpricedItems,
    groupNutritionFilters,
    hasGroupNutritionFilters,
  ]);

  async function reloadDetail(targetCp = postalCode) {
    const res = await fetch(
      `/api/groups/${categoryId}?cp=${encodeURIComponent(targetCp)}`,
      { cache: 'no-store' },
    );
    const json = (await res.json()) as CustomCategoryDetail & {
      error?: string;
    };
    if (!res.ok) {
      throw new Error(json.error ?? 'No se pudo recargar el grupo.');
    }
    setDetail(json);
  }

  async function handleSaveGroup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSavingGroup(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/groups/${categoryId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          description: description.trim() || null,
          colorHex,
          maxPackSize: maxPackSize.trim() ? Number(maxPackSize) : null,
          isNonPerishable,
        }),
      });
      const json = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(json.error ?? 'No se pudo actualizar el grupo.');
      }
      await reloadDetail();
      setNotice('Reglas del grupo actualizadas.');
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'No se pudo actualizar el grupo.',
      );
    } finally {
      setSavingGroup(false);
    }
  }

  async function handleDeleteGroup() {
    if (
      !window.confirm(
        `¿Eliminar definitivamente el grupo "${detail.category.name}"?`,
      )
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/groups/${categoryId}`, {
        method: 'DELETE',
      });
      if (!response.ok) {
        const json = (await response.json()) as { error?: string };
        throw new Error(json.error ?? 'No se pudo eliminar el grupo.');
      }
      router.push(`/grupos?cp=${encodeURIComponent(postalCode)}`);
      router.refresh();
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'No se pudo eliminar el grupo.',
      );
      setBusy(false);
    }
  }

  async function handleChangePostalCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleaned = postalCode.replace(/\D/g, '').slice(0, 5);
    if (!/^\d{5}$/.test(cleaned)) {
      setError('Introduce un código postal de 5 dígitos (ej. 28010).');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await reloadDetail(cleaned);
      setNotice(`Precios actualizados para CP ${cleaned}.`);
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudieron actualizar los precios.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleAddProduct(
    productId: string,
    tier: QualityTier = addTier,
  ) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/groups/${categoryId}/items`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ productId, qualityTier: tier }),
      });
      const json = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(json.error ?? 'No se pudo añadir el producto.');
      }
      await reloadDetail();
      setNotice('Producto añadido al grupo.');
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'No se pudo añadir el producto.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveItemRule(
    itemId: string,
    payload: {
      qualityTier: QualityTier;
      maxAcceptableUnitPrice: number | null;
      notes: string | null;
    },
  ) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/groups/${categoryId}/items`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ itemId, ...payload }),
      });
      const json = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(json.error ?? 'No se pudo guardar el producto.');
      }
      await reloadDetail();
      setNotice('Preferencias del sustituto guardadas.');
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'No se pudo guardar el producto.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveItem(itemId: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(
        `/api/groups/${categoryId}/items?itemId=${encodeURIComponent(itemId)}`,
        { method: 'DELETE' },
      );
      const json = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(json.error ?? 'No se pudo quitar el producto.');
      }
      await reloadDetail();
      setNotice('Producto quitado del grupo.');
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'No se pudo quitar el producto.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleWatch(
    productId: string,
    currentlyWatched: boolean,
  ) {
    setBusy(true);
    setError(null);
    try {
      const response = currentlyWatched
        ? await fetch(
            `/api/watchlists?productId=${encodeURIComponent(productId)}`,
            { method: 'DELETE' },
          )
        : await fetch('/api/watchlists', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ productId }),
          });
      if (!response.ok) {
        const json = (await response.json()) as { error?: string };
        throw new Error(
          json.error ?? 'No se pudo actualizar el seguimiento de precio.',
        );
      }
      await reloadDetail();
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudo actualizar el seguimiento de precio.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleExclude(
    productId: string,
    currentlyExcluded: boolean,
  ) {
    setBusy(true);
    setError(null);
    try {
      const response = currentlyExcluded
        ? await fetch(
            `/api/exclusions?productId=${encodeURIComponent(productId)}`,
            { method: 'DELETE' },
          )
        : await fetch('/api/exclusions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ productId }),
          });
      if (!response.ok) {
        const json = (await response.json()) as { error?: string };
        throw new Error(json.error ?? 'No se pudo actualizar la exclusión.');
      }
      await reloadDetail();
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudo actualizar la exclusión.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSearchCatalog(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const q = searchQuery.trim();
    if (!q) {
      setSearchResults([]);
      return;
    }
    setSearching(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/search?q=${encodeURIComponent(q)}&cp=${encodeURIComponent(postalCode)}`,
        { cache: 'no-store' },
      );
      const json = (await res.json()) as SearchResponse & { error?: string };
      if (!res.ok) {
        throw new Error(json.error ?? 'Error buscando en el catálogo.');
      }
      setSearchResults(json.results.slice(0, 18));
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'Error buscando en el catálogo.',
      );
    } finally {
      setSearching(false);
    }
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
      {/* Navegación y CP */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href={`/grupos?cp=${encodeURIComponent(postalCode)}`}
          className="text-xs font-semibold text-stone-600 transition hover:text-stone-950"
        >
          ← Volver a Mis Grupos
        </Link>

        <form
          onSubmit={handleChangePostalCode}
          className="flex items-center gap-2"
        >
          <label
            htmlFor="detail-cp"
            className="text-xs font-semibold uppercase tracking-wider text-stone-500"
          >
            CP
          </label>
          <input
            id="detail-cp"
            type="text"
            inputMode="numeric"
            maxLength={5}
            value={postalCode}
            onChange={(e) =>
              setPostalCode(e.target.value.replace(/\D/g, '').slice(0, 5))
            }
            className="w-20 rounded-lg border border-stone-300 bg-white px-2.5 py-1 font-mono text-xs font-medium text-stone-900 outline-none focus:border-stone-900"
          />
          <button
            type="submit"
            disabled={busy}
            className="rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-semibold text-stone-700 hover:bg-stone-50"
          >
            Aplicar
          </button>
        </form>
      </div>

      {/* Cabecera y formulario de reglas del grupo */}
      <header className="mt-4 rounded-2xl border border-stone-200 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span
              className="h-4 w-4 rounded-full"
              style={{ backgroundColor: colorHex }}
              aria-hidden="true"
            />
            <h1 className="font-serif text-2xl font-semibold tracking-tight text-stone-900 sm:text-3xl">
              {detail.category.name}
            </h1>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={handleDeleteGroup}
            className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-800 transition hover:bg-rose-100"
          >
            Eliminar grupo
          </button>
        </div>

        <form
          onSubmit={handleSaveGroup}
          className="mt-4 grid gap-3.5 border-t border-stone-100 pt-4 sm:grid-cols-2 lg:grid-cols-[1.2fr_1.4fr_160px_auto]"
        >
          <div>
            <label
              htmlFor="edit-group-name"
              className="block text-[11px] font-semibold uppercase tracking-wider text-stone-500"
            >
              Nombre
            </label>
            <input
              id="edit-group-name"
              type="text"
              required
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="mt-1 w-full rounded-xl border border-stone-300 bg-stone-50/50 px-3 py-2 text-sm text-stone-900 outline-none focus:border-stone-900 focus:bg-white"
            />
          </div>

          <div>
            <label
              htmlFor="edit-group-desc"
              className="block text-[11px] font-semibold uppercase tracking-wider text-stone-500"
            >
              Descripción
            </label>
            <input
              id="edit-group-desc"
              type="text"
              maxLength={300}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Criterio personal de equivalencia..."
              className="mt-1 w-full rounded-xl border border-stone-300 bg-stone-50/50 px-3 py-2 text-sm text-stone-900 outline-none focus:border-stone-900 focus:bg-white"
            />
          </div>

          <div>
            <label
              htmlFor="edit-max-pack"
              className="block text-[11px] font-semibold uppercase tracking-wider text-stone-500"
            >
              Envase máx. (kg/L/ud)
            </label>
            <input
              id="edit-max-pack"
              type="number"
              step="0.05"
              min="0.01"
              value={maxPackSize}
              onChange={(e) => setMaxPackSize(e.target.value)}
              placeholder="Sin límite"
              className="mt-1 w-full rounded-xl border border-stone-300 bg-stone-50/50 px-3 py-2 font-mono text-sm text-stone-900 outline-none focus:border-stone-900 focus:bg-white"
            />
          </div>

          <div className="flex items-end">
            <button
              type="submit"
              disabled={savingGroup}
              className="w-full rounded-xl bg-stone-900 px-4 py-2 text-xs font-semibold text-white transition hover:bg-stone-800 disabled:opacity-60"
            >
              {savingGroup ? 'Guardando...' : 'Guardar reglas'}
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 sm:col-span-2 lg:col-span-4">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-stone-700">
              <input
                type="checkbox"
                checked={isNonPerishable}
                onChange={(e) => setIsNonPerishable(e.target.checked)}
                className="h-4 w-4 rounded border-stone-300 accent-emerald-700"
              />
              No perecedero (habilita alertas de momento de acopio en mínimo de
              30 días)
            </label>

            <div className="flex items-center gap-1.5">
              <span className="text-[11px] text-stone-500">Color:</span>
              {CATEGORY_COLOR_PRESETS.map((preset) => (
                <button
                  key={preset.hex}
                  type="button"
                  onClick={() => setColorHex(preset.hex)}
                  aria-label={`Color ${preset.label}`}
                  className={`h-5 w-5 rounded-full transition ${
                    colorHex === preset.hex
                      ? 'ring-2 ring-stone-900 ring-offset-1'
                      : 'opacity-75 hover:opacity-100'
                  }`}
                  style={{ backgroundColor: preset.hex }}
                />
              ))}
            </div>
          </div>
        </form>
      </header>

      {error && (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
        >
          {error}
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
        >
          {notice}
        </div>
      )}

      {/* Filtros dietéticos y de alérgenos sobre sustitutos del grupo */}
      {hasAnyItemNutrition && (
        <section
          aria-label="Filtros dietéticos del grupo"
          className="mt-5 rounded-2xl border border-stone-200 bg-white p-3.5 shadow-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-stone-600">
              Filtros dietéticos y alérgenos en este grupo
            </span>
            {hasGroupNutritionFilters && (
              <button
                type="button"
                onClick={() => {
                  setSelectedDiets([]);
                  setExcludedAllergens([]);
                }}
                className="text-[11px] font-semibold text-rose-700 hover:underline"
              >
                Limpiar filtros
              </button>
            )}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {DIET_FILTER_OPTIONS.slice(0, 5).map((opt) => {
              const active = selectedDiets.includes(opt.tag);
              return (
                <button
                  key={opt.tag}
                  type="button"
                  onClick={() =>
                    setSelectedDiets((prev) =>
                      prev.includes(opt.tag)
                        ? prev.filter((t) => t !== opt.tag)
                        : [...prev, opt.tag],
                    )
                  }
                  className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
                    active
                      ? 'bg-emerald-700 text-white'
                      : 'border border-stone-200 bg-stone-50 text-stone-700 hover:bg-stone-100'
                  }`}
                >
                  {active ? `✓ ${opt.shortLabel}` : opt.shortLabel}
                </button>
              );
            })}
            <span className="mx-1 text-stone-300">|</span>
            {ALLERGEN_EXCLUSION_OPTIONS.slice(0, 4).map((opt) => {
              const active = excludedAllergens.includes(opt.tag);
              return (
                <button
                  key={opt.tag}
                  type="button"
                  onClick={() =>
                    setExcludedAllergens((prev) =>
                      prev.includes(opt.tag)
                        ? prev.filter((t) => t !== opt.tag)
                        : [...prev, opt.tag],
                    )
                  }
                  className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
                    active
                      ? 'bg-rose-700 text-white'
                      : 'border border-stone-200 bg-stone-50 text-stone-700 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-800'
                  }`}
                >
                  {active ? `Sin ${opt.shortLabel}` : `Sin ${opt.shortLabel}`}
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Comparativa visual proporcional */}
      <div className="mt-6">
        <SubstituteBarChart
          sections={chartData.sections}
          unpricedItems={chartData.unpricedItems}
          maxPackSize={
            detail.category.max_pack_size !== null
              ? Number(detail.category.max_pack_size)
              : null
          }
          postalCode={detail.postalCode}
        />
      </div>

      {/* Gestión detallada de calidad / topes por producto */}
      {detail.items.length > 0 && (
        <section
          aria-label="Configuración subjetiva de productos"
          className="mt-8 space-y-3"
        >
          <div>
            <h2 className="font-serif text-lg font-semibold text-stone-900">
              Reglas de calidad y tope por producto ({detail.items.length})
            </h2>
            <p className="text-xs text-stone-500">
              Ajusta el nivel de preferencia (<strong>1</strong> Favorito,{' '}
              <strong>2</strong> Aceptable, <strong>3</strong> Solo si baja de
              precio) o un tope máximo por unidad.
            </p>
          </div>
          <div className="space-y-3">
            {detail.items.map((item) => (
              <ItemRuleRow
                key={`${item.itemId}-${item.qualityTier}-${item.maxAcceptableUnitPrice ?? ''}-${item.notes ?? ''}`}
                item={item}
                busy={busy}
                onSaveRule={handleSaveItemRule}
                onToggleWatch={handleToggleWatch}
                onToggleExclude={handleToggleExclude}
                onRemove={handleRemoveItem}
              />
            ))}
          </div>
        </section>
      )}

      {/* Sugerencias automáticas por producto canónico */}
      {detail.suggestedProducts.length > 0 && (
        <section
          aria-label="Equivalentes sugeridos en otros supermercados"
          className="mt-8 rounded-2xl border border-emerald-200 bg-emerald-50/30 p-5"
        >
          <h2 className="font-serif text-base font-semibold text-stone-900">
            Equivalentes detectados en otros supermercados
          </h2>
          <p className="mt-0.5 text-xs text-stone-600">
            Comparten producto canónico con los ítems actuales de tu grupo.
            Añádelos en 1 clic para ampliar tu comparativa.
          </p>

          <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
            {detail.suggestedProducts.map((sug) => (
              <div
                key={sug.productId}
                className="flex items-center justify-between gap-3 rounded-xl border border-stone-200 bg-white p-3 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        MARKET_BADGES[sug.supermarket.slug.toLowerCase()] ??
                        'bg-stone-100 text-stone-800'
                      }`}
                    >
                      {sug.supermarket.name}
                    </span>
                    <span className="font-mono text-stone-400">
                      {sug.formattedFormat}
                    </span>
                  </div>
                  <p className="mt-1 truncate font-medium text-stone-900">
                    {sug.rawName}
                  </p>
                  <p className="mt-0.5 font-mono text-stone-600">
                    {formatUnitPriceEs(sug.unitPrice, sug.unitType)} ·{' '}
                    {formatEuroEs(sug.price)}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleAddProduct(sug.productId, 2)}
                  className="shrink-0 rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-800"
                >
                  + Añadir
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Buscador de catálogo para añadir nuevos sustitutos */}
      <section
        aria-label="Añadir sustitutos desde el catálogo"
        className="mt-8 rounded-2xl border border-stone-200 bg-white p-5 shadow-xs"
      >
        <h2 className="font-serif text-lg font-semibold text-stone-900">
          Añadir productos al grupo
        </h2>
        <p className="mt-0.5 text-xs text-stone-500">
          Busca cualquier marca o formato del catálogo en CP {postalCode} y
          añádelo como sustituto con el nivel de calidad deseado.
        </p>

        <form
          onSubmit={handleSearchCatalog}
          className="mt-4 grid gap-3 sm:grid-cols-[1fr_180px_auto]"
        >
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Ej. leche entera, aceite oliva, yogur natural, macarrones..."
            className="w-full rounded-xl border border-stone-300 bg-stone-50/50 px-3.5 py-2 text-sm text-stone-900 outline-none focus:border-stone-900 focus:bg-white"
          />
          <select
            value={addTier}
            onChange={(e) => setAddTier(Number(e.target.value) as QualityTier)}
            className="rounded-xl border border-stone-300 bg-stone-50/50 px-3 py-2 text-xs font-medium text-stone-900 outline-none focus:border-stone-900 focus:bg-white"
          >
            <option value={1}>Añadir como: ★ Favorito</option>
            <option value={2}>Añadir como: Aceptable</option>
            <option value={3}>Añadir como: Solo oferta</option>
          </select>
          <button
            type="submit"
            disabled={searching}
            className="rounded-xl bg-stone-900 px-4 py-2 text-xs font-semibold text-white transition hover:bg-stone-800 disabled:opacity-60"
          >
            {searching ? 'Buscando...' : 'Buscar'}
          </button>
        </form>

        {searchResults.length > 0 && (
          <ul className="mt-4 divide-y divide-stone-100 rounded-xl border border-stone-200">
            {searchResults.map((product) => {
              const alreadyAdded = existingProductIds.has(product.id);
              return (
                <li
                  key={product.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          MARKET_BADGES[
                            product.supermarket.slug.toLowerCase()
                          ] ?? 'bg-stone-100 text-stone-800'
                        }`}
                      >
                        {product.supermarket.name}
                      </span>
                      <span className="truncate font-medium text-stone-900">
                        {product.rawName}
                      </span>
                      <span className="font-mono text-stone-400">
                        {product.formattedFormat}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-3">
                    <span className="font-mono font-semibold text-stone-800 tabular-nums">
                      {formatUnitPriceEs(product.unitPrice, product.unitType)}
                    </span>
                    {alreadyAdded ? (
                      <span className="rounded-lg bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-800">
                        ✓ En el grupo
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleAddProduct(product.id, addTier)}
                        className="rounded-lg bg-stone-900 px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-stone-800"
                      >
                        + Añadir
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
