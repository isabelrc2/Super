'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import {
  QUALITY_TIER_META,
  type UserComparatorContext,
  type UserComparatorGroupRef,
} from '@/lib/custom-categories-service';
import {
  ALLERGEN_EXCLUSION_OPTIONS,
  DIET_FILTER_OPTIONS,
  formatAllergenLabelEs,
  formatDietLabelEs,
  type NutriscoreGrade,
} from '@/lib/nutrition-service';
import {
  formatDataOriginLabel,
  formatLoyaltyCardLabel,
  type FreshnessItem,
  type SearchCanonicalGroup,
  type SearchProductItem,
  type SearchResponse,
} from '@/lib/search-service';
import type { QualityTier } from '@/lib/supabase';

type Props = {
  initialData: SearchResponse;
  supabaseConfigured: boolean;
  initialError?: string | null;
  isAuthenticated?: boolean;
  initialUserContext?: UserComparatorContext;
};

const QUICK_QUERIES = [
  { label: 'Leche entera', value: 'leche entera' },
  { label: 'Aceite oliva virgen extra', value: 'aceite oliva virgen extra' },
  { label: 'Macarrones', value: 'macarrones' },
  { label: 'Arroz redondo', value: 'arroz redondo' },
  { label: 'Huevos', value: 'huevos' },
  { label: 'Azúcar', value: 'azucar' },
] as const;

const SUPERMARKET_STYLES: Record<
  string,
  { badge: string; dot: string; accent: string }
> = {
  mercadona: {
    badge: 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-600/20',
    dot: 'bg-emerald-600',
    accent: 'border-emerald-200',
  },
  carrefour: {
    badge: 'bg-sky-50 text-sky-800 ring-1 ring-sky-600/20',
    dot: 'bg-sky-600',
    accent: 'border-sky-200',
  },
  dia: {
    badge: 'bg-rose-50 text-rose-800 ring-1 ring-rose-600/20',
    dot: 'bg-rose-600',
    accent: 'border-rose-200',
  },
  consum: {
    badge: 'bg-amber-50 text-amber-800 ring-1 ring-amber-600/20',
    dot: 'bg-amber-600',
    accent: 'border-amber-200',
  },
  bm: {
    badge: 'bg-indigo-50 text-indigo-800 ring-1 ring-indigo-600/20',
    dot: 'bg-indigo-600',
    accent: 'border-indigo-200',
  },
  ahorramas: {
    badge: 'bg-orange-50 text-orange-800 ring-1 ring-orange-600/20',
    dot: 'bg-orange-600',
    accent: 'border-orange-200',
  },
  alcampo: {
    badge: 'bg-violet-50 text-violet-800 ring-1 ring-violet-600/20',
    dot: 'bg-violet-600',
    accent: 'border-violet-200',
  },
  eci: {
    badge: 'bg-teal-50 text-teal-800 ring-1 ring-teal-600/20',
    dot: 'bg-teal-600',
    accent: 'border-teal-200',
  },
  lidl: {
    badge: 'bg-blue-50 text-blue-800 ring-1 ring-blue-600/20',
    dot: 'bg-blue-600',
    accent: 'border-blue-200',
  },
  aldi: {
    badge: 'bg-cyan-50 text-cyan-800 ring-1 ring-cyan-600/20',
    dot: 'bg-cyan-600',
    accent: 'border-cyan-200',
  },
};

function getSupermarketStyle(slug: string) {
  return (
    SUPERMARKET_STYLES[slug.toLowerCase()] ?? {
      badge: 'bg-stone-100 text-stone-800 ring-1 ring-stone-500/20',
      dot: 'bg-stone-500',
      accent: 'border-stone-200',
    }
  );
}

function formatDataSourceLabel(source: string): string {
  if (source === 'direct_internal_api') {
    return 'API Interna Directa';
  }
  if (source === 'third_party_aggregator') {
    return 'Agregador Externo';
  }
  if (source === 'hybrid_web_and_receipts') {
    return 'Web + Open Prices + Tickets';
  }
  return source;
}

function formatUnitSuffix(unitType: string | null): string {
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

function formatCurrencyEs(value: number): string {
  return new Intl.NumberFormat('es-ES', {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

function formatUnitPriceEs(value: number, unitType: string | null): string {
  const num = new Intl.NumberFormat('es-ES', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 3,
  }).format(value);
  return `${num} ${formatUnitSuffix(unitType)}`;
}

function formatProteinPriceEs(value: number): string {
  const num = new Intl.NumberFormat('es-ES', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
  return `${num} €/100 g prot.`;
}

const NUTRISCORE_BADGE_STYLES: Record<NutriscoreGrade, string> = {
  a: 'bg-emerald-700 text-white',
  b: 'bg-lime-600 text-white',
  c: 'bg-amber-400 text-stone-950',
  d: 'bg-orange-500 text-white',
  e: 'bg-rose-600 text-white',
};

function formatShortDateEs(iso: string | null | undefined): string | null {
  if (!iso) {
    return null;
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return new Intl.DateTimeFormat('es-ES', {
    day: '2-digit',
    month: 'short',
  }).format(date);
}

function formatDateTimeEs(iso: string | null): string {
  if (!iso) {
    return 'Sin registros';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return 'Fecha inválida';
  }
  return new Intl.DateTimeFormat('es-ES', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function formatRelativeAge(iso: string | null): string {
  if (!iso) {
    return 'Sin datos para este CP';
  }
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) {
    return 'Fecha inválida';
  }
  const diffMin = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (diffMin < 1) {
    return 'Hace instantes';
  }
  if (diffMin < 60) {
    return `Hace ${diffMin} min`;
  }
  const diffHours = Math.round(diffMin / 60);
  if (diffHours < 24) {
    return `Hace ${diffHours} h`;
  }
  const diffDays = Math.floor(diffHours / 24);
  return diffDays === 1 ? 'Hace 1 día' : `Hace ${diffDays} días`;
}

function ProductThumbnail({
  src,
  alt,
}: {
  src: string | null;
  alt: string;
}) {
  const [failed, setFailed] = useState(false);

  if (!src || failed) {
    return (
      <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-stone-200 bg-stone-100 text-[10px] font-medium uppercase tracking-wider text-stone-400">
        IMG
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      onError={() => setFailed(true)}
      className="h-12 w-12 shrink-0 rounded-lg border border-stone-200 bg-white object-contain p-1"
    />
  );
}

export default function PriceComparator({
  initialData,
  supabaseConfigured,
  initialError = null,
  isAuthenticated = false,
  initialUserContext,
}: Props) {
  const router = useRouter();
  const [postalCode, setPostalCode] = useState(initialData.postalCode);
  const [query, setQuery] = useState(initialData.query);
  const [data, setData] = useState<SearchResponse>(initialData);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  const [onlyMultiStore, setOnlyMultiStore] = useState(false);

  // Filtros dietéticos, alérgenos y Nutri-Score (Open Food Facts en product_nutrition)
  const [selectedDiets, setSelectedDiets] = useState<string[]>(
    initialData.activeFilters?.dietLabels ?? [],
  );
  const [excludedAllergens, setExcludedAllergens] = useState<string[]>(
    initialData.activeFilters?.excludeAllergens ?? [],
  );
  const [maxNutriscore, setMaxNutriscore] = useState<string>(
    initialData.activeFilters?.maxNutriscore ?? '',
  );
  const [showNutritionFilters, setShowNutritionFilters] = useState<boolean>(
    Boolean(
      (initialData.activeFilters?.dietLabels.length ?? 0) > 0 ||
        (initialData.activeFilters?.excludeAllergens.length ?? 0) > 0 ||
        initialData.activeFilters?.maxNutriscore,
    ),
  );

  // Estado personal (autenticación progresiva)
  const [userGroups, setUserGroups] = useState<UserComparatorGroupRef[]>(
    initialUserContext?.groups ?? [],
  );
  const [watchedIds, setWatchedIds] = useState<Set<string>>(
    () => new Set(initialUserContext?.watchedProductIds ?? []),
  );
  const [excludedIds, setExcludedIds] = useState<Set<string>>(
    () => new Set(initialUserContext?.excludedProductIds ?? []),
  );
  const [showExcluded, setShowExcluded] = useState(false);
  const [selectedGroupFilterId, setSelectedGroupFilterId] = useState('');
  const [groupPickerProductId, setGroupPickerProductId] = useState<
    string | null
  >(null);
  const [pickerTier, setPickerTier] = useState<QualityTier>(2);
  const [newGroupName, setNewGroupName] = useState('');
  const [actionBusyKey, setActionBusyKey] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{
    message: string;
    undoProductId?: string;
  } | null>(null);

  const isFirstRender = useRef(true);
  const cpValid = /^\d{5}$/.test(postalCode.trim());

  useEffect(() => {
    if (isFirstRender.current) {
      isFirstRender.current = false;
      return;
    }

    if (!supabaseConfigured) {
      return;
    }

    if (!cpValid) {
      setError('Introduce un código postal válido de 5 dígitos (ej. 28010).');
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({
          q: query.trim(),
          cp: postalCode.trim(),
        });
        if (selectedDiets.length > 0) {
          params.set('diet', selectedDiets.join(','));
        }
        if (excludedAllergens.length > 0) {
          params.set('excludeAllergens', excludedAllergens.join(','));
        }
        if (maxNutriscore) {
          params.set('maxNutriscore', maxNutriscore);
        }
        const response = await fetch(`/api/search?${params.toString()}`, {
          cache: 'no-store',
          signal: controller.signal,
        });
        const json = (await response.json()) as SearchResponse & {
          error?: string;
        };
        if (!response.ok) {
          throw new Error(json.error ?? `Error HTTP ${response.status}`);
        }
        setData(json);
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        setError(
          err instanceof Error
            ? err.message
            : 'No se pudo completar la búsqueda.',
        );
      } finally {
        setLoading(false);
      }
    }, 220);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [
    query,
    postalCode,
    selectedDiets,
    excludedAllergens,
    maxNutriscore,
    cpValid,
    supabaseConfigured,
  ]);

  const activeNutritionFilterCount =
    selectedDiets.length + excludedAllergens.length + (maxNutriscore ? 1 : 0);

  function toggleDietFilter(tag: string) {
    setSelectedDiets((prev) =>
      prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag],
    );
  }

  function toggleAllergenExclusion(tag: string) {
    setExcludedAllergens((prev) =>
      prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag],
    );
  }

  function clearNutritionFilters() {
    setSelectedDiets([]);
    setExcludedAllergens([]);
    setMaxNutriscore('');
  }

  const selectedGroupFilter = selectedGroupFilterId
    ? userGroups.find((g) => g.id === selectedGroupFilterId) ?? null
    : null;
  const selectedGroupProductIds = selectedGroupFilter
    ? new Set(selectedGroupFilter.productIds)
    : null;

  const excludedInResultsCount = data.results.filter((r) =>
    excludedIds.has(r.id),
  ).length;

  const filteredGroups: SearchCanonicalGroup[] = data.groups
    .map((group) => {
      const offers = group.offers.filter((offer) => {
        if (!showExcluded && excludedIds.has(offer.id)) {
          return false;
        }
        if (selectedGroupProductIds && !selectedGroupProductIds.has(offer.id)) {
          return false;
        }
        return true;
      });
      return { ...group, offers };
    })
    .filter((group) => {
      if (group.offers.length === 0) {
        return false;
      }
      if (onlyMultiStore && group.supermarketCount < 2) {
        return false;
      }
      return true;
    });

  const visibleGroups: SearchCanonicalGroup[] = filteredGroups;
  const staleCount = data.results.filter((r) => r.isStale).length;

  function redirectToLogin() {
    router.push('/login?next=/');
  }

  async function handleToggleWatch(productId: string) {
    if (!isAuthenticated) {
      redirectToLogin();
      return;
    }

    const currentlyWatched = watchedIds.has(productId);
    setActionBusyKey(`watch:${productId}`);
    setError(null);
    setActionFeedback(null);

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

      if (response.status === 401) {
        redirectToLogin();
        return;
      }

      const json = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(
          json.error ?? 'No se pudo actualizar el seguimiento de precio.',
        );
      }

      setWatchedIds((prev) => {
        const next = new Set(prev);
        if (currentlyWatched) {
          next.delete(productId);
        } else {
          next.add(productId);
        }
        return next;
      });

      setActionFeedback({
        message: currentlyWatched
          ? 'Producto eliminado de tu radar de precios.'
          : 'Siguiendo precio: verás sus bajadas en Radar y Ofertas.',
      });
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudo actualizar el seguimiento de precio.',
      );
    } finally {
      setActionBusyKey(null);
    }
  }

  async function handleToggleExclude(productId: string, rawName?: string) {
    if (!isAuthenticated) {
      redirectToLogin();
      return;
    }

    const currentlyExcluded = excludedIds.has(productId);
    setActionBusyKey(`exclude:${productId}`);
    setError(null);
    setActionFeedback(null);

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

      if (response.status === 401) {
        redirectToLogin();
        return;
      }

      const json = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(json.error ?? 'No se pudo actualizar el descarte.');
      }

      setExcludedIds((prev) => {
        const next = new Set(prev);
        if (currentlyExcluded) {
          next.delete(productId);
        } else {
          next.add(productId);
        }
        return next;
      });

      if (groupPickerProductId === productId && !currentlyExcluded) {
        setGroupPickerProductId(null);
      }

      setActionFeedback(
        currentlyExcluded
          ? { message: 'Producto restaurado en los resultados.' }
          : {
              message: rawName
                ? `Descartado "${rawName}".`
                : 'Producto descartado de tus resultados.',
              undoProductId: productId,
            },
      );
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudo actualizar el descarte.',
      );
    } finally {
      setActionBusyKey(null);
    }
  }

  async function handleToggleProductInGroup(
    groupId: string,
    productId: string,
  ) {
    if (!isAuthenticated) {
      redirectToLogin();
      return;
    }

    const group = userGroups.find((g) => g.id === groupId);
    if (!group) {
      return;
    }
    const alreadyInGroup = group.productIds.includes(productId);
    setActionBusyKey(`group:${groupId}:${productId}`);
    setError(null);
    setActionFeedback(null);

    try {
      const response = alreadyInGroup
        ? await fetch(
            `/api/groups/${groupId}/items?productId=${encodeURIComponent(productId)}`,
            { method: 'DELETE' },
          )
        : await fetch(`/api/groups/${groupId}/items`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ productId, qualityTier: pickerTier }),
          });

      if (response.status === 401) {
        redirectToLogin();
        return;
      }

      const json = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(
          json.error ?? 'No se pudo actualizar el grupo de sustitutos.',
        );
      }

      setUserGroups((prev) =>
        prev.map((g) => {
          if (g.id !== groupId) {
            return g;
          }
          const nextIds = alreadyInGroup
            ? g.productIds.filter((id) => id !== productId)
            : Array.from(new Set([...g.productIds, productId]));
          return { ...g, productIds: nextIds };
        }),
      );

      setActionFeedback({
        message: alreadyInGroup
          ? `Quitado de "${group.name}".`
          : `Añadido a "${group.name}" (${QUALITY_TIER_META[pickerTier].shortLabel}).`,
      });
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudo actualizar el grupo.',
      );
    } finally {
      setActionBusyKey(null);
    }
  }

  async function handleCreateGroupWithProduct(
    productId: string,
    canonicalProductId: string | null | undefined,
    fallbackName: string,
  ) {
    if (!isAuthenticated) {
      redirectToLogin();
      return;
    }

    const finalName = (newGroupName.trim() || fallbackName.trim()).slice(0, 100);
    if (!finalName) {
      setError('Escribe un nombre para el nuevo grupo.');
      return;
    }

    setActionBusyKey(`newgroup:${productId}`);
    setError(null);
    setActionFeedback(null);

    try {
      const response = await fetch('/api/groups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: finalName,
          baseCanonicalId: canonicalProductId ?? null,
          isSubstituteGroup: true,
          initialProduct: {
            productId,
            qualityTier: pickerTier,
          },
        }),
      });

      if (response.status === 401) {
        redirectToLogin();
        return;
      }

      const json = (await response.json()) as {
        group?: {
          id: string;
          name: string;
          color_hex: string | null;
          max_pack_size: number | null;
          is_non_perishable: boolean;
        };
        error?: string;
      };
      if (!response.ok || !json.group) {
        throw new Error(json.error ?? 'No se pudo crear el grupo.');
      }

      const created = json.group;
      setUserGroups((prev) => [
        {
          id: created.id,
          name: created.name,
          colorHex: created.color_hex ?? '#16a34a',
          maxPackSize: created.max_pack_size,
          isNonPerishable: created.is_non_perishable,
          productIds: [productId],
        },
        ...prev,
      ]);
      setNewGroupName('');
      setGroupPickerProductId(null);
      setActionFeedback({
        message: `Grupo "${created.name}" creado y producto añadido.`,
      });
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'No se pudo crear el grupo.',
      );
    } finally {
      setActionBusyKey(null);
    }
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
      {/* Cabecera editorial */}
      <header className="border-b border-stone-200 pb-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex items-center rounded-full bg-stone-900 px-3 py-1 text-[11px] font-semibold uppercase tracking-widest text-stone-50">
              Auditoría MVP · ES
            </span>
            <span className="text-xs font-medium text-stone-500">
              Ordenado por precio unitario (€/kg · €/L · €/ud)
            </span>
          </div>
          <span
            className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-medium ${
              supabaseConfigured
                ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-600/20'
                : 'bg-amber-50 text-amber-800 ring-1 ring-amber-600/20'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                supabaseConfigured ? 'bg-emerald-600' : 'bg-amber-500'
              }`}
            />
            {supabaseConfigured
              ? 'Supabase conectado en vivo'
              : 'Supabase sin configurar'}
          </span>
        </div>

        <h1 className="mt-4 font-serif text-3xl font-semibold tracking-tight text-stone-900 sm:text-4xl">
          Comparador y Auditoría de Precios de Supermercados
        </h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-stone-600">
          Compara precios reales por unidad en{' '}
          <strong className="font-semibold text-stone-800">
            Mercadona, Dia, BM Supermercados, Ahorramas, Consum, Carrefour, Alcampo, El Corte Inglés, Lidl y Aldi
          </strong>{' '}
          según tu código postal, verificando frescura de ingesta y antigüedad
          de cada fuente.
        </p>
      </header>

      {/* Barra de estado de frescura por supermercado */}
      <section aria-label="Estado de frescura por supermercado" className="mt-6">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-stone-500">
            Estado de frescura de ingesta · CP {data.postalCode}
          </h2>
          <span className="text-xs text-stone-400">
            Última sincronización verificada (sync_runs)
          </span>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {data.freshness.map((item: FreshnessItem) => {
            const style = getSupermarketStyle(item.slug);
            const active = Boolean(item.lastRecordedAt);
            return (
              <div
                key={item.slug}
                className={`rounded-xl border bg-white p-4 shadow-xs transition-colors ${
                  active ? style.accent : 'border-stone-200'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${style.badge}`}
                  >
                    <span className={`h-1.5 w-1.5 rounded-full ${style.dot}`} />
                    {item.name}
                  </span>
                  <span className="text-[11px] font-medium text-stone-500">
                    {formatDataSourceLabel(item.dataSource)}
                  </span>
                </div>
                <p className="mt-3 font-mono text-xs font-medium text-stone-900 tabular-nums">
                  {formatDateTimeEs(item.lastRecordedAt)}
                </p>
                <p
                  className={`mt-0.5 text-xs ${
                    active ? 'text-stone-500' : 'text-amber-700'
                  }`}
                >
                  {formatRelativeAge(item.lastRecordedAt)}
                  {typeof item.productsSynced === 'number' &&
                    item.productsSynced > 0 && (
                      <span className="text-stone-400">
                        {' '}
                        · {item.productsSynced.toLocaleString('es-ES')} prod.
                      </span>
                    )}
                </p>
                {item.lastSyncStatus === 'error' && (
                  <p className="mt-1 text-[11px] font-medium text-amber-700">
                    Último intento con incidencias
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Panel de controles: Código Postal + Buscador instantáneo */}
      <section
        aria-label="Buscador de productos"
        className="mt-6 rounded-2xl border border-stone-200 bg-white p-4 shadow-xs sm:p-5"
      >
        <div className="grid gap-4 sm:grid-cols-[150px_1fr]">
          <div>
            <label
              htmlFor="postal-code-input"
              className="block text-xs font-semibold uppercase tracking-wider text-stone-600"
            >
              Código Postal
            </label>
            <input
              id="postal-code-input"
              type="text"
              inputMode="numeric"
              maxLength={5}
              value={postalCode}
              onChange={(e) =>
                setPostalCode(e.target.value.replace(/\D/g, '').slice(0, 5))
              }
              placeholder="28010"
              className={`mt-1.5 w-full rounded-xl border px-3.5 py-2.5 font-mono text-sm font-medium text-stone-900 tabular-nums outline-none transition focus:ring-2 ${
                cpValid
                  ? 'border-stone-300 bg-stone-50/50 focus:border-stone-900 focus:bg-white focus:ring-stone-900/10'
                  : 'border-rose-400 bg-rose-50/40 focus:border-rose-600 focus:ring-rose-500/15'
              }`}
            />
          </div>

          <div>
            <label
              htmlFor="product-search-input"
              className="block text-xs font-semibold uppercase tracking-wider text-stone-600"
            >
              Buscar producto o código de barras EAN
            </label>
            <div className="relative mt-1.5">
              <input
                id="product-search-input"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Ej. aceite oliva, orégano, sal fina, 8480017070081..."
                className="w-full rounded-xl border border-stone-300 bg-stone-50/50 px-4 py-2.5 pr-20 text-sm text-stone-900 placeholder:text-stone-400 outline-none transition focus:border-stone-900 focus:bg-white focus:ring-2 focus:ring-stone-900/10"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  className="absolute right-3 top-1/2 -translate-y-1/2 rounded-md px-2 py-1 text-xs font-medium text-stone-500 hover:bg-stone-100 hover:text-stone-800"
                >
                  Limpiar
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Chips rápidos de verificación */}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="text-xs text-stone-500">Pruebas rápidas:</span>
          {QUICK_QUERIES.map((chip) => {
            const active =
              query.trim().toLowerCase() === chip.value.toLowerCase();
            return (
              <button
                key={chip.value}
                type="button"
                onClick={() => setQuery(chip.value)}
                className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                  active
                    ? 'bg-stone-900 text-white'
                    : 'bg-stone-100 text-stone-700 hover:bg-stone-200'
                }`}
              >
                {chip.label}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setShowNutritionFilters((prev) => !prev)}
            className={`ml-auto inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold transition ${
              activeNutritionFilterCount > 0 || showNutritionFilters
                ? 'bg-emerald-700 text-white'
                : 'border border-stone-300 bg-white text-stone-700 hover:bg-stone-50'
            }`}
          >
            Dieta y alérgenos
            {activeNutritionFilterCount > 0 && (
              <span className="rounded-full bg-white/20 px-1.5 py-0.2 text-[10px]">
                {activeNutritionFilterCount}
              </span>
            )}
          </button>
        </div>

        {/* Barra de filtros dietéticos, exclusión de alérgenos y Nutri-Score */}
        {(showNutritionFilters || activeNutritionFilterCount > 0) && (
          <div className="mt-3.5 space-y-2.5 rounded-xl border border-stone-200 bg-stone-50/70 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-stone-600">
                Filtros nutricionales (Open Food Facts)
              </span>
              <div className="flex items-center gap-2">
                <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-stone-600">
                  Nutri-Score:
                  <select
                    aria-label="Filtrar por Nutri-Score máximo"
                    value={maxNutriscore}
                    onChange={(e) => setMaxNutriscore(e.target.value)}
                    className="rounded-lg border border-stone-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-stone-800 outline-none focus:border-stone-900"
                  >
                    <option value="">Todos</option>
                    <option value="a">Solo A</option>
                    <option value="b">A o B</option>
                    <option value="c">A, B o C</option>
                  </select>
                </label>
                {activeNutritionFilterCount > 0 && (
                  <button
                    type="button"
                    onClick={clearNutritionFilters}
                    className="rounded-lg px-2 py-0.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-50"
                  >
                    Limpiar filtros
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-[11px] font-medium text-stone-500">
                Dieta:
              </span>
              {DIET_FILTER_OPTIONS.map((option) => {
                const active = selectedDiets.includes(option.tag);
                return (
                  <button
                    key={option.tag}
                    type="button"
                    onClick={() => toggleDietFilter(option.tag)}
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
                      active
                        ? 'bg-emerald-700 text-white'
                        : 'border border-stone-200 bg-white text-stone-700 hover:bg-stone-100'
                    }`}
                  >
                    {active ? `✓ ${option.shortLabel}` : option.shortLabel}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-[11px] font-medium text-stone-500">
                Excluir alérgeno:
              </span>
              {ALLERGEN_EXCLUSION_OPTIONS.map((option) => {
                const active = excludedAllergens.includes(option.tag);
                return (
                  <button
                    key={option.tag}
                    type="button"
                    onClick={() => toggleAllergenExclusion(option.tag)}
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
                      active
                        ? 'bg-rose-700 text-white'
                        : 'border border-stone-200 bg-white text-stone-700 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-800'
                    }`}
                  >
                    {active ? `Sin ${option.shortLabel}` : option.shortLabel}
                  </button>
                );
              })}
            </div>

            {activeNutritionFilterCount > 0 && (
              <p className="text-[11px] text-stone-500">
                Mostrando solo productos con ficha nutricional verificada en
                Open Food Facts (enlace directo por EAN o herencia canónica).
              </p>
            )}
          </div>
        )}
      </section>

      {/* Avisos, filtro multi-supermercado y resumen de resultados */}
      <div className="mt-5 flex flex-wrap items-center justify-between gap-2 text-xs text-stone-600">
        <div className="flex flex-wrap items-center gap-2">
          {loading ? (
            <span className="font-medium text-stone-800">
              Consultando precios en CP {postalCode}...
            </span>
          ) : (
            <span>
              <strong className="font-semibold text-stone-900">
                {visibleGroups.length}
              </strong>{' '}
              {visibleGroups.length === 1 ? 'producto' : 'productos'} (
              {data.totalResults} ofertas)
              {data.query ? (
                <>
                  {' '}
                  para{' '}
                  <span className="font-mono text-stone-800">
                    &ldquo;{data.query}&rdquo;
                  </span>
                  {data.searchMode === 'ean' && (
                    <span className="ml-1.5 rounded bg-stone-200 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-stone-700">
                      EAN
                    </span>
                  )}
                </>
              ) : null}
            </span>
          )}
          {data.multiSupermarketGroups > 0 && (
            <button
              type="button"
              onClick={() => setOnlyMultiStore((prev) => !prev)}
              className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
                onlyMultiStore
                  ? 'bg-emerald-700 text-white'
                  : 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-600/25 hover:bg-emerald-100'
              }`}
            >
              {onlyMultiStore
                ? `Mostrando solo 2+ súper (${data.multiSupermarketGroups}) ×`
                : `Comparables en 2+ súper (${data.multiSupermarketGroups})`}
            </button>
          )}
          {staleCount > 0 && (
            <span className="inline-flex items-center rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 ring-1 ring-amber-600/25">
              {staleCount} con antigüedad &gt; 7 días
            </span>
          )}
          {isAuthenticated && excludedInResultsCount > 0 && (
            <button
              type="button"
              onClick={() => setShowExcluded((prev) => !prev)}
              className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
                showExcluded
                  ? 'bg-stone-900 text-white'
                  : 'bg-stone-100 text-stone-700 hover:bg-stone-200'
              }`}
            >
              {showExcluded
                ? `Mostrando descartados (${excludedInResultsCount}) ×`
                : `${excludedInResultsCount} descartados ocultos · Mostrar`}
            </button>
          )}
          {isAuthenticated && userGroups.length > 0 && (
            <select
              aria-label="Filtrar por grupo propio"
              value={selectedGroupFilterId}
              onChange={(e) => setSelectedGroupFilterId(e.target.value)}
              className="rounded-full border border-stone-300 bg-white px-2.5 py-0.5 text-[11px] font-semibold text-stone-700 outline-none focus:border-stone-900"
            >
              <option value="">Todos los productos</option>
              {userGroups.map((g) => (
                <option key={g.id} value={g.id}>
                  Grupo: {g.name} ({g.productIds.length})
                </option>
              ))}
            </select>
          )}
        </div>
        <span className="text-stone-400">
          Ordenación: Comparativas multi-súper y mejor €/unidad
        </span>
      </div>

      {actionFeedback && (
        <div
          role="status"
          className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-900"
        >
          <span>{actionFeedback.message}</span>
          <div className="flex items-center gap-3">
            {actionFeedback.undoProductId && (
              <button
                type="button"
                onClick={() =>
                  handleToggleExclude(actionFeedback.undoProductId as string)
                }
                className="font-semibold underline underline-offset-2 hover:text-emerald-950"
              >
                Deshacer
              </button>
            )}
            <Link
              href={`/grupos?cp=${encodeURIComponent(postalCode)}`}
              className="font-semibold underline underline-offset-2 hover:text-emerald-950"
            >
              Ver mis grupos →
            </Link>
            <button
              type="button"
              onClick={() => setActionFeedback(null)}
              className="text-emerald-700 hover:text-emerald-950"
              aria-label="Cerrar aviso"
            >
              ×
            </button>
          </div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
        >
          {error}
        </div>
      )}

      {/* Tarjetas agrupadas por producto canónico */}
      <section aria-label="Tarjetas comparativas agrupadas" className="mt-4 space-y-4">
        {visibleGroups.length === 0 ? (
          <div className="rounded-2xl border border-stone-200 bg-white px-6 py-14 text-center shadow-xs">
            <p className="font-serif text-lg font-medium text-stone-800">
              {data.query
                ? 'No hay coincidencias para esa búsqueda en este código postal'
                : 'Escribe un producto o EAN para comparar precios'}
            </p>
            <p className="mt-1.5 text-sm text-stone-500">
              {data.query
                ? `Prueba otro término o verifica que el CP ${data.postalCode} tenga categorías ingestadas (ej. CP 28010).`
                : 'Selecciona una prueba rápida arriba para comparar Mercadona, Dia, BM Supermercados, Ahorramas y Consum.'}
            </p>
          </div>
        ) : (
          visibleGroups.map((group: SearchCanonicalGroup) => {
            const isMulti = group.supermarketCount >= 2;
            return (
              <article
                key={group.groupId}
                className={`overflow-hidden rounded-2xl border bg-white shadow-xs transition-colors ${
                  isMulti ? 'border-emerald-200/90' : 'border-stone-200'
                }`}
              >
                {/* Cabecera del grupo canónico */}
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-stone-100 bg-stone-50/60 px-4 py-3.5 sm:px-5">
                  <div className="flex min-w-0 items-start gap-3">
                    <ProductThumbnail
                      src={group.imageUrl}
                      alt={group.canonicalName}
                    />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-serif text-base font-semibold leading-snug text-stone-900">
                          {group.canonicalName}
                        </h3>
                        {group.brand && (
                          <span className="rounded bg-stone-200/70 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-stone-700">
                            {group.brand}
                          </span>
                        )}
                      </div>

                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        {group.supermarkets.map((market) => {
                          const style = getSupermarketStyle(market.slug);
                          return (
                            <span
                              key={market.slug}
                              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${style.badge}`}
                            >
                              <span
                                className={`h-1.5 w-1.5 rounded-full ${style.dot}`}
                              />
                              {market.name}
                            </span>
                          );
                        })}
                        {group.ean && (
                          <span className="font-mono text-[11px] text-stone-400">
                            EAN {group.ean}
                          </span>
                        )}
                        {group.nutrition?.nutriscoreGrade && (
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                              NUTRISCORE_BADGE_STYLES[
                                group.nutrition.nutriscoreGrade
                              ]
                            }`}
                          >
                            Nutri-Score{' '}
                            {group.nutrition.nutriscoreGrade.toUpperCase()}
                          </span>
                        )}
                        {group.nutrition?.novaGroup && (
                          <span className="rounded bg-stone-200 px-1.5 py-0.5 text-[10px] font-semibold text-stone-700">
                            NOVA {group.nutrition.novaGroup}
                          </span>
                        )}
                        {group.nutrition?.proteins100g !== null &&
                          group.nutrition?.proteins100g !== undefined &&
                          group.nutrition.proteins100g > 0 && (
                            <span className="rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-900 ring-1 ring-sky-600/20">
                              {group.nutrition.proteins100g.toLocaleString(
                                'es-ES',
                                { maximumFractionDigits: 1 },
                              )}{' '}
                              g prot./100g
                              {group.bestPricePer100gProtein !== null &&
                              group.bestPricePer100gProtein !== undefined
                                ? ` · desde ${formatProteinPriceEs(group.bestPricePer100gProtein)}`
                                : ''}
                            </span>
                          )}
                      </div>

                      {group.nutrition &&
                        (group.nutrition.dietLabels.length > 0 ||
                          group.nutrition.allergens.length > 0) && (
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            {group.nutrition.dietLabels.slice(0, 4).map((tag) => (
                              <span
                                key={tag}
                                className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-800 ring-1 ring-emerald-600/15"
                              >
                                {formatDietLabelEs(tag)}
                              </span>
                            ))}
                            {group.nutrition.allergens.length > 0 && (
                              <span className="text-[10px] font-medium text-amber-800">
                                Alérgenos:{' '}
                                {group.nutrition.allergens
                                  .map(formatAllergenLabelEs)
                                  .join(', ')}
                              </span>
                            )}
                          </div>
                        )}
                    </div>
                  </div>

                  {/* Mejor precio unitario y ahorro frente al más caro */}
                  <div className="flex flex-col items-end gap-1 text-right">
                    {group.bestUnitPrice !== null ? (
                      <div className="font-mono text-lg font-bold text-emerald-800 tabular-nums">
                        Desde{' '}
                        {formatUnitPriceEs(group.bestUnitPrice, group.baseUnit)}
                      </div>
                    ) : (
                      <div className="font-mono text-base font-bold text-stone-900 tabular-nums">
                        {formatCurrencyEs(group.bestPrice)}
                      </div>
                    )}
                    {group.savingsUnitAmount !== null &&
                    group.savingsPercentage !== null &&
                    group.savingsPercentage > 0 ? (
                      <span className="inline-flex items-center rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-900 ring-1 ring-emerald-600/20">
                        Ahorra hasta {group.savingsPercentage}% (-
                        {formatUnitPriceEs(
                          group.savingsUnitAmount,
                          group.baseUnit,
                        )}{' '}
                        vs. más caro)
                      </span>
                    ) : (
                      <span className="text-[11px] text-stone-500">
                        {group.offers.length}{' '}
                        {group.offers.length === 1 ? 'oferta' : 'ofertas'} en{' '}
                        {group.supermarketCount}{' '}
                        {group.supermarketCount === 1
                          ? 'supermercado'
                          : 'supermercados'}
                      </span>
                    )}
                  </div>
                </div>

                {/* Ofertas internas ordenadas de menor a mayor precio unitario */}
                <div className="divide-y divide-stone-100">
                  {group.offers.map((item: SearchProductItem, idx: number) => {
                    const style = getSupermarketStyle(item.supermarket.slug);
                    const isBestOffer =
                      idx === 0 &&
                      group.offers.length > 1 &&
                      item.unitPrice !== null;
                    const isWatched = watchedIds.has(item.id);
                    const isExcluded = excludedIds.has(item.id);
                    const memberGroupsCount = userGroups.filter((g) =>
                      g.productIds.includes(item.id),
                    ).length;
                    const isPickerOpen = groupPickerProductId === item.id;

                    return (
                      <div
                        key={`${item.supermarket.slug}-${item.id}`}
                        className={`px-4 py-3 text-sm sm:px-5 ${
                          isExcluded
                            ? 'bg-stone-100/70 opacity-75'
                            : isBestOffer
                              ? 'bg-emerald-50/40'
                              : 'hover:bg-stone-50/70'
                        }`}
                      >
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[140px_1fr_90px_90px_135px] sm:items-center sm:gap-3">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${style.badge}`}
                            >
                              <span
                                className={`h-1.5 w-1.5 rounded-full ${style.dot}`}
                              />
                              {item.supermarket.name}
                            </span>
                            {isBestOffer && (
                              <span className="rounded bg-emerald-700 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-white">
                                Más barato
                              </span>
                            )}
                          </div>

                          <div className="min-w-0">
                            <p className="truncate font-medium text-stone-900">
                              {item.rawName}
                            </p>
                            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-stone-500">
                              <span>
                                {formatRelativeAge(item.effectiveUpdatedAt)}
                              </span>
                              {item.productUrl && (
                                <a
                                  href={item.productUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="font-medium text-stone-700 underline decoration-stone-300 underline-offset-2 hover:text-stone-950"
                                >
                                  Verificar en tienda ↗
                                </a>
                              )}
                              {item.dataOrigin &&
                                item.dataOrigin !== 'ecommerce_api' &&
                                formatDataOriginLabel(item.dataOrigin) && (
                                  <span className="rounded bg-stone-100 px-1.5 py-0.5 text-[10px] font-semibold text-stone-700 ring-1 ring-stone-300/80">
                                    {formatDataOriginLabel(item.dataOrigin)}
                                  </span>
                                )}
                              {item.validUntil &&
                                formatShortDateEs(item.validUntil) && (
                                  <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-800 ring-1 ring-blue-600/20">
                                    Hasta {formatShortDateEs(item.validUntil)}
                                  </span>
                                )}
                              {typeof item.loyaltyPrice === 'number' &&
                                item.loyaltyPrice > 0 &&
                                item.loyaltyPrice < item.price && (
                                  <span className="rounded bg-amber-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-900 ring-1 ring-amber-600/25">
                                    Con{' '}
                                    {formatLoyaltyCardLabel(
                                      item.supermarket.slug,
                                    )}
                                    : {formatCurrencyEs(item.loyaltyPrice)}
                                  </span>
                                )}
                              {item.isStale && (
                                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                                  &gt; 7 días
                                </span>
                              )}
                              {isExcluded && (
                                <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold text-rose-800">
                                  Descartado
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="font-mono text-xs font-medium text-stone-600 tabular-nums sm:text-right">
                            {item.formattedFormat}
                          </div>

                          <div className="font-mono text-sm text-stone-700 tabular-nums sm:text-right">
                            {formatCurrencyEs(item.price)}
                          </div>

                          <div className="sm:text-right">
                            {item.unitPrice !== null ? (
                              <div>
                                <span
                                  className={`font-mono text-sm font-bold tabular-nums ${
                                    isBestOffer
                                      ? 'text-emerald-800'
                                      : 'text-stone-950'
                                  }`}
                                >
                                  {formatUnitPriceEs(item.unitPrice, item.unitType)}
                                </span>
                                {item.pricePer100gProtein !== null &&
                                  item.pricePer100gProtein !== undefined && (
                                    <div className="font-mono text-[10px] font-medium text-sky-800 tabular-nums">
                                      {formatProteinPriceEs(
                                        item.pricePer100gProtein,
                                      )}
                                    </div>
                                  )}
                              </div>
                            ) : (
                              <span className="text-xs text-stone-400">—</span>
                            )}
                          </div>
                        </div>

                        {/* Acciones rápidas: + Grupo, Seguir precio, Descartar */}
                        <div className="mt-2 flex flex-wrap items-center gap-1.5 sm:pl-[152px]">
                          <button
                            type="button"
                            onClick={() => {
                              if (!isAuthenticated) {
                                redirectToLogin();
                                return;
                              }
                              setGroupPickerProductId((prev) =>
                                prev === item.id ? null : item.id,
                              );
                              setNewGroupName('');
                            }}
                            className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                              memberGroupsCount > 0
                                ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-600/25 hover:bg-emerald-100'
                                : 'border border-stone-200 bg-white text-stone-700 hover:border-stone-300 hover:bg-stone-50'
                            }`}
                          >
                            {memberGroupsCount > 0
                              ? `✓ En ${memberGroupsCount} ${memberGroupsCount === 1 ? 'grupo' : 'grupos'}`
                              : '+ Grupo'}
                          </button>

                          <button
                            type="button"
                            disabled={actionBusyKey === `watch:${item.id}`}
                            onClick={() => handleToggleWatch(item.id)}
                            className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                              isWatched
                                ? 'bg-sky-50 text-sky-800 ring-1 ring-sky-600/25 hover:bg-sky-100'
                                : 'border border-stone-200 bg-white text-stone-700 hover:border-stone-300 hover:bg-stone-50'
                            }`}
                          >
                            {isWatched ? '★ Siguiendo' : 'Seguir precio'}
                          </button>

                          <button
                            type="button"
                            disabled={actionBusyKey === `exclude:${item.id}`}
                            onClick={() =>
                              handleToggleExclude(item.id, item.rawName)
                            }
                            className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                              isExcluded
                                ? 'bg-amber-100 text-amber-900 hover:bg-amber-200'
                                : 'border border-stone-200 bg-white text-stone-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700'
                            }`}
                          >
                            {isExcluded ? 'Restaurar' : 'Descartar'}
                          </button>
                        </div>

                        {/* Selector inline para añadir a grupo existente o crear grupo rápido */}
                        {isAuthenticated && isPickerOpen && (
                          <div className="mt-2.5 rounded-xl border border-stone-200 bg-stone-50/90 p-3 sm:ml-[152px]">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-[11px] font-semibold uppercase tracking-wider text-stone-600">
                                Añadir a grupo de sustitutos
                              </span>
                              <div className="flex items-center gap-1.5">
                                <span className="text-[11px] text-stone-500">
                                  Calidad:
                                </span>
                                <select
                                  aria-label="Nivel de calidad"
                                  value={pickerTier}
                                  onChange={(e) =>
                                    setPickerTier(
                                      Number(e.target.value) as QualityTier,
                                    )
                                  }
                                  className="rounded-md border border-stone-300 bg-white px-2 py-0.5 text-[11px] font-medium text-stone-800"
                                >
                                  <option value={1}>★ Favorito</option>
                                  <option value={2}>Aceptable</option>
                                  <option value={3}>Solo oferta</option>
                                </select>
                              </div>
                            </div>

                            {userGroups.length > 0 && (
                              <div className="mt-2 flex flex-wrap gap-1.5">
                                {userGroups.map((g) => {
                                  const inGroup = g.productIds.includes(item.id);
                                  const busy =
                                    actionBusyKey ===
                                    `group:${g.id}:${item.id}`;
                                  return (
                                    <button
                                      key={g.id}
                                      type="button"
                                      disabled={busy}
                                      onClick={() =>
                                        handleToggleProductInGroup(
                                          g.id,
                                          item.id,
                                        )
                                      }
                                      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                                        inGroup
                                          ? 'bg-emerald-700 text-white'
                                          : 'border border-stone-300 bg-white text-stone-700 hover:bg-stone-100'
                                      }`}
                                    >
                                      <span
                                        className="h-2 w-2 rounded-full"
                                        style={{ backgroundColor: g.colorHex }}
                                      />
                                      {inGroup ? `✓ ${g.name}` : g.name}
                                    </button>
                                  );
                                })}
                              </div>
                            )}

                            <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-stone-200/80 pt-2.5">
                              <input
                                type="text"
                                maxLength={100}
                                value={newGroupName}
                                onChange={(e) =>
                                  setNewGroupName(e.target.value)
                                }
                                placeholder={`Nuevo grupo (ej. ${group.canonicalName})`}
                                className="min-w-[180px] flex-1 rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs text-stone-900 outline-none focus:border-stone-900"
                              />
                              <button
                                type="button"
                                disabled={
                                  actionBusyKey === `newgroup:${item.id}`
                                }
                                onClick={() =>
                                  handleCreateGroupWithProduct(
                                    item.id,
                                    item.canonicalProductId,
                                    group.canonicalName,
                                  )
                                }
                                className="rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-stone-800 disabled:opacity-60"
                              >
                                Crear y añadir
                              </button>
                              <button
                                type="button"
                                onClick={() => setGroupPickerProductId(null)}
                                className="rounded-lg px-2 py-1.5 text-xs font-medium text-stone-500 hover:text-stone-800"
                              >
                                Cerrar
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </article>
            );
          })
        )}
      </section>
    </div>
  );
}
