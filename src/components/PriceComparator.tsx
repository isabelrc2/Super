'use client';

import { useEffect, useRef, useState } from 'react';
import type {
  FreshnessItem,
  SearchCanonicalGroup,
  SearchProductItem,
  SearchResponse,
} from '@/lib/search-service';

type Props = {
  initialData: SearchResponse;
  supabaseConfigured: boolean;
  initialError?: string | null;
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
}: Props) {
  const [postalCode, setPostalCode] = useState(initialData.postalCode);
  const [query, setQuery] = useState(initialData.query);
  const [data, setData] = useState<SearchResponse>(initialData);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  const [onlyMultiStore, setOnlyMultiStore] = useState(false);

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
  }, [query, postalCode, cpValid, supabaseConfigured]);

  const visibleGroups: SearchCanonicalGroup[] = onlyMultiStore
    ? data.groups.filter((g) => g.supermarketCount >= 2)
    : data.groups;
  const staleCount = data.results.filter((r) => r.isStale).length;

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
            Mercadona, Dia, Consum y Carrefour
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
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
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
        </div>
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
        </div>
        <span className="text-stone-400">
          Ordenación: Comparativas multi-súper y mejor €/unidad
        </span>
      </div>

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
                : 'Selecciona una prueba rápida arriba para comparar Mercadona, Dia y Consum.'}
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
                      </div>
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

                    return (
                      <div
                        key={`${item.supermarket.slug}-${item.id}`}
                        className={`grid grid-cols-1 gap-2 px-4 py-3 text-sm sm:grid-cols-[140px_1fr_90px_90px_135px] sm:items-center sm:gap-3 sm:px-5 ${
                          isBestOffer
                            ? 'bg-emerald-50/40'
                            : 'hover:bg-stone-50/70'
                        }`}
                      >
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
                            <span>{formatRelativeAge(item.effectiveUpdatedAt)}</span>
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
                            {item.isStale && (
                              <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                                &gt; 7 días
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
                            <span
                              className={`font-mono text-sm font-bold tabular-nums ${
                                isBestOffer
                                  ? 'text-emerald-800'
                                  : 'text-stone-950'
                              }`}
                            >
                              {formatUnitPriceEs(item.unitPrice, item.unitType)}
                            </span>
                          ) : (
                            <span className="text-xs text-stone-400">—</span>
                          )}
                        </div>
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
