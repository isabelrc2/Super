'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import PriceSparkline from '@/components/PriceSparkline';
import {
  formatDataOriginLabel,
  formatLoyaltyCardLabel,
  type SearchCanonicalGroup,
} from '@/lib/search-service';
import type {
  OffersPageData,
  PersonalWatchAlert,
  SparklineWindowDays,
  StockpileRadarAlert,
  TrendRadarItem,
} from '@/lib/trends-service';

type RadarTab = 'market' | 'stockpile' | 'shrinkflation' | 'personal';

type Props = {
  initialData: OffersPageData;
  supabaseConfigured: boolean;
  initialError?: string | null;
};

const SUPERMARKET_BADGES: Record<string, { badge: string; dot: string }> = {
  mercadona: {
    badge: 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-600/20',
    dot: 'bg-emerald-600',
  },
  dia: {
    badge: 'bg-rose-50 text-rose-800 ring-1 ring-rose-600/20',
    dot: 'bg-rose-600',
  },
  consum: {
    badge: 'bg-amber-50 text-amber-800 ring-1 ring-amber-600/20',
    dot: 'bg-amber-600',
  },
  bm: {
    badge: 'bg-indigo-50 text-indigo-800 ring-1 ring-indigo-600/20',
    dot: 'bg-indigo-600',
  },
  ahorramas: {
    badge: 'bg-orange-50 text-orange-800 ring-1 ring-orange-600/20',
    dot: 'bg-orange-600',
  },
  carrefour: {
    badge: 'bg-sky-50 text-sky-800 ring-1 ring-sky-600/20',
    dot: 'bg-sky-600',
  },
  alcampo: {
    badge: 'bg-violet-50 text-violet-800 ring-1 ring-violet-600/20',
    dot: 'bg-violet-600',
  },
  eci: {
    badge: 'bg-teal-50 text-teal-800 ring-1 ring-teal-600/20',
    dot: 'bg-teal-600',
  },
  lidl: {
    badge: 'bg-blue-50 text-blue-800 ring-1 ring-blue-600/20',
    dot: 'bg-blue-600',
  },
  aldi: {
    badge: 'bg-cyan-50 text-cyan-800 ring-1 ring-cyan-600/20',
    dot: 'bg-cyan-600',
  },
};

function getMarketBadge(slug: string) {
  return (
    SUPERMARKET_BADGES[slug.toLowerCase()] ?? {
      badge: 'bg-stone-100 text-stone-800 ring-1 ring-stone-500/20',
      dot: 'bg-stone-500',
    }
  );
}

function formatEuroEs(value: number): string {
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
  const suffix =
    unitType === 'kg'
      ? '€/kg'
      : unitType === 'l'
        ? '€/L'
        : unitType === 'ud'
          ? '€/ud'
          : '€/ud';
  return `${num} ${suffix}`;
}

function formatPct(value: number | null): string {
  if (value === null) {
    return '—';
  }
  const sign = value > 0 ? '+' : '';
  return `${sign}${new Intl.NumberFormat('es-ES', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(value)}%`;
}

function TrendCard({
  item,
  windowDays,
  variant,
  extraBadge,
}: {
  item: TrendRadarItem;
  windowDays: SparklineWindowDays;
  variant: 'drop' | 'shrinkflation' | 'neutral';
  extraBadge?: string | null;
}) {
  const style = getMarketBadge(item.supermarket.slug);
  const points = windowDays === 30 ? item.history30d : item.history90d;

  return (
    <article className="flex flex-col justify-between gap-4 rounded-2xl border border-stone-200 bg-white p-4 shadow-xs sm:flex-row sm:items-center sm:px-5">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${style.badge}`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${style.dot}`} />
            {item.supermarket.name}
          </span>

          {item.is30dLow && (
            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-900 ring-1 ring-emerald-600/20">
              Mínimo 30 días
            </span>
          )}

          {item.isShrinkflation && (
            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900 ring-1 ring-amber-600/25">
              Reduflación {formatPct(item.quantityDeltaPct)}
            </span>
          )}

          {item.deltaPrevPct !== null && item.deltaPrevPct < 0 && (
            <span className="rounded-full bg-emerald-700 px-2 py-0.5 font-mono text-[11px] font-semibold text-white">
              {formatPct(item.deltaPrevPct)}
            </span>
          )}

          {extraBadge && (
            <span className="rounded-full bg-stone-900 px-2 py-0.5 text-[11px] font-semibold text-white">
              {extraBadge}
            </span>
          )}

          {item.dataOrigin &&
            item.dataOrigin !== 'ecommerce_api' &&
            formatDataOriginLabel(item.dataOrigin) && (
              <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[11px] font-semibold text-stone-700 ring-1 ring-stone-300/80">
                {formatDataOriginLabel(item.dataOrigin)}
              </span>
            )}

          {item.validUntil && !Number.isNaN(Date.parse(item.validUntil)) && (
            <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-800 ring-1 ring-blue-600/20">
              Hasta{' '}
              {new Intl.DateTimeFormat('es-ES', {
                day: '2-digit',
                month: 'short',
              }).format(new Date(item.validUntil))}
            </span>
          )}

          {typeof item.loyaltyPrice === 'number' &&
            item.loyaltyPrice > 0 &&
            item.loyaltyPrice < item.currentPrice && (
              <span className="rounded-full bg-amber-50 px-2 py-0.5 font-mono text-[11px] font-semibold text-amber-900 ring-1 ring-amber-600/25">
                Con {formatLoyaltyCardLabel(item.supermarket.slug)}:{' '}
                {formatEuroEs(item.loyaltyPrice)}
              </span>
            )}
        </div>

        <h3 className="mt-2 font-serif text-base font-semibold text-stone-900">
          {item.rawName}
        </h3>

        <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-stone-600">
          <span className="font-mono font-semibold text-stone-900 tabular-nums">
            {formatEuroEs(item.currentPrice)}
          </span>
          <span className="font-mono font-bold text-emerald-800 tabular-nums">
            {formatUnitPriceEs(item.currentUnitPrice, item.unitType)}
          </span>
          <span>
            Formato:{' '}
            <strong className="font-mono text-stone-800">
              {item.isShrinkflation && item.previousFormattedFormat
                ? `${item.previousFormattedFormat} → ${item.formattedFormat}`
                : item.formattedFormat}
            </strong>
          </span>
          {item.previousUnitPrice !== null && (
            <span className="text-stone-400">
              Antes:{' '}
              <span className="font-mono line-through">
                {formatUnitPriceEs(item.previousUnitPrice, item.unitType)}
              </span>
            </span>
          )}
          {item.productUrl && (
            <a
              href={item.productUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-stone-700 underline decoration-stone-300 underline-offset-2 hover:text-stone-950"
            >
              Ver en tienda ↗
            </a>
          )}
        </div>
      </div>

      <div className="shrink-0">
        <PriceSparkline
          points={points}
          windowDays={windowDays}
          unitType={item.unitType}
          variant={variant}
        />
      </div>
    </article>
  );
}

export default function OffersRadar({
  initialData,
  supabaseConfigured,
  initialError = null,
}: Props) {
  const [postalCode, setPostalCode] = useState(initialData.postalCode);
  const [data, setData] = useState<OffersPageData>(initialData);
  const [activeTab, setActiveTab] = useState<RadarTab>('market');
  const [windowDays, setWindowDays] = useState<SparklineWindowDays>(30);
  const [selectedMarket, setSelectedMarket] = useState<string>('all');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(initialError);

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
        const response = await fetch(
          `/api/trends?cp=${encodeURIComponent(postalCode.trim())}`,
          {
            cache: 'no-store',
            signal: controller.signal,
          },
        );
        const json = (await response.json()) as OffersPageData & {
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
            : 'No se pudo actualizar el radar de precios.',
        );
      } finally {
        setLoading(false);
      }
    }, 250);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [postalCode, cpValid, supabaseConfigured]);

  const filterByMarket = <T extends { supermarket: { slug: string } }>(
    list: T[],
  ) =>
    selectedMarket === 'all'
      ? list
      : list.filter((item) => item.supermarket.slug === selectedMarket);

  const visibleMarketDrops = filterByMarket(data.marketDrops);
  const visibleStockpile = filterByMarket(data.stockpileAlerts);
  const visibleShrinkflation = filterByMarket(data.shrinkflationAlerts);
  const visiblePersonal = filterByMarket(data.personalDrops);
  const visibleHighlights: SearchCanonicalGroup[] =
    selectedMarket === 'all'
      ? data.crossStoreHighlights
      : data.crossStoreHighlights.filter((g) =>
          g.supermarkets.some((m) => m.slug === selectedMarket),
        );

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
      <header className="border-b border-stone-200 pb-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="inline-flex items-center rounded-full bg-stone-900 px-3 py-1 text-[11px] font-semibold uppercase tracking-widest text-stone-50">
            Radar de Precios · Fase 3
          </span>
          <span className="text-xs text-stone-500">
            Actualizado automáticamente tras cada sincronización nocturna
          </span>
        </div>

        <h1 className="mt-4 font-serif text-3xl font-semibold tracking-tight text-stone-900 sm:text-4xl">
          Radar de Ofertas y Detector de Reduflación
        </h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-stone-600">
          Supervisa bajadas reales de precio unitario, mínimos de 30 días y
          recortes encubiertos de cantidad (reduflación) en tu código postal{' '}
          <strong className="font-mono text-stone-900">
            {data.postalCode}
          </strong>
          . Las pestañas de{' '}
          <strong className="font-semibold text-stone-800">
            Mercado general
          </strong>{' '}
          y{' '}
          <strong className="font-semibold text-stone-800">
            Alertas de reduflación
          </strong>{' '}
          son públicas sin registro.
        </p>
      </header>

      {/* Controles: Código Postal, Supermercado y Ventana Sparkline 30/90 días */}
      <section
        aria-label="Controles del radar"
        className="mt-6 flex flex-wrap items-end justify-between gap-4 rounded-2xl border border-stone-200 bg-white p-4 shadow-xs"
      >
        <div className="flex flex-wrap items-end gap-4">
          <div className="w-36">
            <label
              htmlFor="radar-cp"
              className="block text-xs font-semibold uppercase tracking-wider text-stone-600"
            >
              Código Postal
            </label>
            <input
              id="radar-cp"
              type="text"
              inputMode="numeric"
              maxLength={5}
              value={postalCode}
              onChange={(e) =>
                setPostalCode(e.target.value.replace(/\D/g, '').slice(0, 5))
              }
              className={`mt-1.5 w-full rounded-xl border px-3 py-2 font-mono text-sm font-medium text-stone-900 outline-none focus:ring-2 ${
                cpValid
                  ? 'border-stone-300 bg-stone-50/50 focus:border-stone-900 focus:bg-white focus:ring-stone-900/10'
                  : 'border-rose-400 bg-rose-50/40 focus:border-rose-600 focus:ring-rose-500/15'
              }`}
            />
          </div>

          <div>
            <span className="block text-xs font-semibold uppercase tracking-wider text-stone-600">
              Supermercado
            </span>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {[
                { slug: 'all', label: 'Todos' },
                { slug: 'mercadona', label: 'Mercadona' },
                { slug: 'dia', label: 'Dia' },
                { slug: 'bm', label: 'BM' },
                { slug: 'ahorramas', label: 'Ahorramas' },
                { slug: 'consum', label: 'Consum' },
                { slug: 'carrefour', label: 'Carrefour' },
                { slug: 'alcampo', label: 'Alcampo' },
                { slug: 'eci', label: 'El Corte Inglés' },
              ].map((m) => (
                <button
                  key={m.slug}
                  type="button"
                  onClick={() => setSelectedMarket(m.slug)}
                  className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                    selectedMarket === m.slug
                      ? 'bg-stone-900 text-white'
                      : 'bg-stone-100 text-stone-700 hover:bg-stone-200'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div>
          <span className="block text-xs font-semibold uppercase tracking-wider text-stone-600">
            Sparkline histórico
          </span>
          <div className="mt-1.5 inline-flex rounded-xl bg-stone-100 p-1 text-xs font-semibold">
            {([30, 90] as const).map((days) => (
              <button
                key={days}
                type="button"
                onClick={() => setWindowDays(days)}
                className={`rounded-lg px-3 py-1 transition ${
                  windowDays === days
                    ? 'bg-white text-stone-900 shadow-xs'
                    : 'text-stone-600 hover:text-stone-900'
                }`}
              >
                {days} días
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Pestañas principales */}
      <div
        role="tablist"
        aria-label="Secciones del radar de ofertas"
        className="mt-6 flex flex-wrap gap-2 border-b border-stone-200 pb-3"
      >
        {(
          [
            {
              id: 'market',
              label: 'Mercado general',
              count: visibleMarketDrops.length,
            },
            {
              id: 'stockpile',
              label: 'Momento de acopio',
              count: data.isAuthenticated ? visibleStockpile.length : null,
            },
            {
              id: 'shrinkflation',
              label: 'Alertas de reduflación',
              count: visibleShrinkflation.length,
            },
            {
              id: 'personal',
              label: 'Tus bajadas hoy',
              count: data.isAuthenticated ? visiblePersonal.length : null,
            },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition ${
              activeTab === tab.id
                ? 'bg-stone-900 text-white'
                : 'bg-white text-stone-700 ring-1 ring-stone-200 hover:bg-stone-100'
            }`}
          >
            <span>{tab.label}</span>
            {tab.count !== null && (
              <span
                className={`rounded-full px-2 py-0.5 font-mono text-[11px] ${
                  activeTab === tab.id
                    ? 'bg-white/20 text-white'
                    : 'bg-stone-100 text-stone-600'
                }`}
              >
                {tab.count}
              </span>
            )}
          </button>
        ))}
      </div>

      {loading && (
        <p className="mt-4 text-xs font-medium text-stone-500">
          Actualizando radar para CP {postalCode}...
        </p>
      )}

      {error && (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
        >
          {error}
        </div>
      )}

      {/* Contenido de cada pestaña */}
      <section className="mt-5 space-y-6">
        {activeTab === 'market' && (
          <>
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-stone-500">
                  Bajadas de precio y mínimos de 30 días ({visibleMarketDrops.length})
                </h2>
                <span className="text-xs text-stone-400">
                  Ventana sparkline: {windowDays} días
                </span>
              </div>

              {visibleMarketDrops.length === 0 ? (
                <div className="rounded-2xl border border-stone-200 bg-white p-6 text-sm text-stone-600">
                  <p className="font-serif text-base font-semibold text-stone-900">
                    Serie histórica acumulando instantáneas diarias
                  </p>
                  <p className="mt-1.5 leading-relaxed">
                    Aún no se han registrado bajadas inter-día para este filtro
                    en el CP {data.postalCode}. Cada madrugada el pipeline
                    nocturno guarda las variaciones reales de precio y refresca
                    la vista de tendencias automáticamente.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {visibleMarketDrops.map((item) => (
                    <TrendCard
                      key={`${item.productId}-${item.storeZoneId}`}
                      item={item}
                      windowDays={windowDays}
                      variant="drop"
                    />
                  ))}
                </div>
              )}
            </div>

            {visibleHighlights.length > 0 && (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-stone-500">
                    Mayores diferencias activas hoy entre supermercados (
                    {visibleHighlights.length})
                  </h2>
                  <Link
                    href={`/?cp=${encodeURIComponent(data.postalCode)}`}
                    className="text-xs font-semibold text-emerald-800 hover:underline"
                  >
                    Abrir comparador completo →
                  </Link>
                </div>

                <div className="grid gap-3 md:grid-cols-2">
                  {visibleHighlights.map((group) => {
                    const bestOffer = group.offers[0];
                    return (
                      <article
                        key={group.groupId}
                        className="rounded-2xl border border-emerald-200/80 bg-white p-4 shadow-xs"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <h3 className="truncate font-serif text-sm font-semibold text-stone-900">
                              {group.canonicalName}
                            </h3>
                            <div className="mt-1.5 flex flex-wrap gap-1.5">
                              {group.supermarkets.map((m) => {
                                const style = getMarketBadge(m.slug);
                                return (
                                  <span
                                    key={m.slug}
                                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${style.badge}`}
                                  >
                                    <span
                                      className={`h-1.5 w-1.5 rounded-full ${style.dot}`}
                                    />
                                    {m.name}
                                  </span>
                                );
                              })}
                            </div>
                          </div>

                          {group.savingsPercentage !== null && (
                            <span className="shrink-0 rounded-full bg-emerald-100 px-2.5 py-0.5 font-mono text-xs font-bold text-emerald-900">
                              -{group.savingsPercentage}%
                            </span>
                          )}
                        </div>

                        <div className="mt-3 flex items-center justify-between border-t border-stone-100 pt-2.5 text-xs">
                          <span className="text-stone-600">
                            Mejor en{' '}
                            <strong className="text-stone-900">
                              {bestOffer?.supermarket.name ?? '—'}
                            </strong>
                          </span>
                          <span className="font-mono font-bold text-emerald-800 tabular-nums">
                            {formatUnitPriceEs(
                              group.bestUnitPrice,
                              group.baseUnit,
                            )}
                          </span>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </div>
            )}
          </>
        )}

        {activeTab === 'stockpile' && (
          <div className="space-y-3">
            {!data.isAuthenticated ? (
              <div className="rounded-2xl border border-stone-200 bg-white p-8 text-center shadow-xs">
                <p className="font-serif text-xl font-semibold text-stone-900">
                  Detecta el mejor momento para hacer acopio
                </p>
                <p className="mx-auto mt-2 max-w-lg text-sm text-stone-600">
                  Inicia sesión y marca tus grupos de despensa no perecederos
                  (aceite, café, arroz, conservas, detergente) para recibir
                  avisos cuando toquen su mínimo de 30 días.
                </p>
                <div className="mt-5">
                  <Link
                    href="/login?next=/ofertas"
                    className="inline-flex rounded-xl bg-stone-900 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-stone-800"
                  >
                    Entrar o crear cuenta gratuita
                  </Link>
                </div>
              </div>
            ) : data.stats.nonPerishableGroupsCount === 0 ? (
              <div className="rounded-2xl border border-emerald-200/80 bg-white p-6 text-sm text-stone-600">
                <p className="font-serif text-base font-semibold text-stone-900">
                  Aún no tienes grupos marcados como no perecederos
                </p>
                <p className="mt-1.5 leading-relaxed">
                  Marca la opción{' '}
                  <strong className="font-semibold text-stone-800">
                    No perecedero (apto para acopio)
                  </strong>{' '}
                  en tus grupos de sustitutos (por ejemplo, Aceite de oliva,
                  Café, Conservas o Detergente). Cuando alguno de sus productos
                  elegibles marque mínimo de 30 días, aparecerá aquí.
                </p>
                <div className="mt-4">
                  <Link
                    href="/grupos"
                    className="inline-flex rounded-xl bg-stone-900 px-4 py-2 text-xs font-semibold text-white transition hover:bg-stone-800"
                  >
                    Configurar grupos no perecederos →
                  </Link>
                </div>
              </div>
            ) : visibleStockpile.length === 0 ? (
              <div className="rounded-2xl border border-stone-200 bg-white p-6 text-sm text-stone-600">
                <p className="font-serif text-base font-semibold text-stone-900">
                  Sin oportunidades de acopio activas hoy en el CP{' '}
                  {data.postalCode}
                </p>
                <p className="mt-1.5 leading-relaxed">
                  Vigilando{' '}
                  <strong className="font-mono text-stone-900">
                    {data.stats.nonPerishableGroupsCount}
                  </strong>{' '}
                  {data.stats.nonPerishableGroupsCount === 1
                    ? 'grupo no perecedero'
                    : 'grupos no perecederos'}
                  . En cuanto un sustituto elegible (respetando tus exclusiones,
                  límite de envase y precio tope) toque su mínimo de 30 días,
                  aparecerá automáticamente en esta pestaña.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-stone-500">
                    No perecederos en mínimo de 30 días ({visibleStockpile.length})
                  </h2>
                  <Link
                    href="/grupos"
                    className="text-xs font-semibold text-emerald-800 hover:underline"
                  >
                    Gestionar grupos →
                  </Link>
                </div>

                {visibleStockpile.map((alert: StockpileRadarAlert) => (
                  <TrendCard
                    key={`${alert.productId}-${alert.storeZoneId}`}
                    item={alert}
                    windowDays={windowDays}
                    variant="drop"
                    extraBadge={`Acopio · ${alert.categoryName}`}
                  />
                ))}
              </div>
            )}
          </div>
        )}

        {activeTab === 'shrinkflation' && (
          <div className="space-y-3">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-stone-500">
              Alertas de reduflación detectadas ({visibleShrinkflation.length})
            </h2>

            {visibleShrinkflation.length === 0 ? (
              <div className="rounded-2xl border border-amber-200/80 bg-white p-6 text-sm text-stone-600">
                <p className="font-serif text-base font-semibold text-stone-900">
                  Sin alertas de reduflación activas en el CP {data.postalCode}
                </p>
                <p className="mt-1.5 leading-relaxed">
                  El detector compara cada noche la cantidad neta normalizada (
                  <code className="font-mono text-xs">base_quantity</code>) con
                  el registro previo del mismo producto y zona. Cuando un envase
                  reduce su peso o volumen manteniendo o subiendo su precio,
                  aparece automáticamente aquí junto a su evolución de{' '}
                  {windowDays} días.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {visibleShrinkflation.map((item) => (
                  <TrendCard
                    key={`${item.productId}-${item.storeZoneId}`}
                    item={item}
                    windowDays={windowDays}
                    variant="shrinkflation"
                  />
                ))}
              </div>
            )}
          </div>
        )}

        {activeTab === 'personal' && (
          <div className="space-y-3">
            {!data.isAuthenticated ? (
              <div className="rounded-2xl border border-stone-200 bg-white p-8 text-center shadow-xs">
                <p className="font-serif text-xl font-semibold text-stone-900">
                  Activa tu radar personal de bajadas
                </p>
                <p className="mx-auto mt-2 max-w-lg text-sm text-stone-600">
                  Inicia sesión para recibir alertas filtradas exclusivamente
                  sobre tus productos en seguimiento, grupos de sustitutos y
                  listas de la compra.
                </p>
                <div className="mt-5">
                  <Link
                    href="/login?next=/ofertas"
                    className="inline-flex rounded-xl bg-stone-900 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-stone-800"
                  >
                    Entrar o crear cuenta gratuita
                  </Link>
                </div>
              </div>
            ) : visiblePersonal.length === 0 ? (
              <div className="rounded-2xl border border-stone-200 bg-white p-6 text-sm text-stone-600">
                <p className="font-serif text-base font-semibold text-stone-900">
                  No hay alertas personales nuevas hoy
                </p>
                <p className="mt-1.5">
                  Actualmente sigues{' '}
                  <strong className="font-mono text-stone-900">
                    {data.stats.personalTrackedCount}
                  </strong>{' '}
                  productos entre tus watchlists, grupos y listas. Cuando alguno
                  alcance tu precio objetivo o registre una bajada, aparecerá
                  aquí.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {visiblePersonal.map((alert: PersonalWatchAlert) => (
                  <TrendCard
                    key={`${alert.productId}-${alert.storeZoneId}`}
                    item={alert}
                    windowDays={windowDays}
                    variant={alert.isShrinkflation ? 'shrinkflation' : 'drop'}
                    extraBadge={
                      alert.meetsTargetPrice
                        ? 'Objetivo alcanzado'
                        : alert.source === 'watchlist'
                          ? 'Seguimiento'
                          : alert.source === 'list'
                            ? 'En tu lista'
                            : 'En tu grupo'
                    }
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
