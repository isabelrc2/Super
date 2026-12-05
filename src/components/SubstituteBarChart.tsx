'use client';

import { useState } from 'react';
import {
  QUALITY_TIER_META,
  type EnrichedCategoryItem,
  type IneligibleReason,
  type SubstituteBarSection,
} from '@/lib/custom-categories-service';

type Props = {
  sections: SubstituteBarSection[];
  unpricedItems: EnrichedCategoryItem[];
  maxPackSize: number | null;
  postalCode: string;
};

const MARKET_BAR_STYLES: Record<
  string,
  { badge: string; dot: string; bar: string }
> = {
  mercadona: {
    badge: 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-600/20',
    dot: 'bg-emerald-600',
    bar: 'bg-emerald-500/80',
  },
  dia: {
    badge: 'bg-rose-50 text-rose-800 ring-1 ring-rose-600/20',
    dot: 'bg-rose-600',
    bar: 'bg-rose-500/80',
  },
  consum: {
    badge: 'bg-amber-50 text-amber-800 ring-1 ring-amber-600/20',
    dot: 'bg-amber-600',
    bar: 'bg-amber-500/80',
  },
  carrefour: {
    badge: 'bg-sky-50 text-sky-800 ring-1 ring-sky-600/20',
    dot: 'bg-sky-600',
    bar: 'bg-sky-500/80',
  },
};

function getMarketStyle(slug: string) {
  return (
    MARKET_BAR_STYLES[slug.toLowerCase()] ?? {
      badge: 'bg-stone-100 text-stone-800 ring-1 ring-stone-500/20',
      dot: 'bg-stone-500',
      bar: 'bg-stone-500',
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

function formatUnitPriceEs(value: number, suffix: string): string {
  const formatted = new Intl.NumberFormat('es-ES', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 3,
  }).format(value);
  return `${formatted} ${suffix}`;
}

function formatReasonLabel(
  reason: IneligibleReason,
  maxPackSize: number | null,
): string {
  switch (reason) {
    case 'excluded':
      return 'Descartado';
    case 'exceeds_max_pack_size':
      return maxPackSize !== null
        ? `Supera envase máx. (${maxPackSize})`
        : 'Supera envase máx.';
    case 'exceeds_max_unit_price':
      return 'Supera tope €/ud';
    case 'tier_3_not_on_offer':
      return 'Tier 3 · esperando oferta';
    case 'no_price_in_zone':
      return 'Sin precio en este CP';
  }
}

export default function SubstituteBarChart({
  sections,
  unpricedItems,
  maxPackSize,
  postalCode,
}: Props) {
  const [onlyEligible, setOnlyEligible] = useState(false);

  const hasAnyIneligible = sections.some(
    (section) => section.eligibleCount < section.totalCount,
  );

  if (sections.length === 0 && unpricedItems.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-stone-300 bg-white px-6 py-10 text-center">
        <p className="font-serif text-base font-semibold text-stone-800">
          Todavía no hay productos en este grupo
        </p>
        <p className="mt-1 text-xs text-stone-500">
          Añade sustitutos desde el buscador inferior o desde el comparador
          principal para ver la comparativa proporcional por €/kg, €/L o €/ud.
        </p>
      </div>
    );
  }

  return (
    <section
      aria-label="Comparativa visual por precio unitario"
      className="space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-serif text-lg font-semibold text-stone-900">
            Comparativa visual de sustitutos
          </h2>
          <p className="text-xs text-stone-500">
            Barras proporcionales al precio unitario en CP {postalCode} (menor
            barra = más barato).
          </p>
        </div>

        {hasAnyIneligible && (
          <div className="inline-flex rounded-xl bg-stone-100 p-1 text-xs font-semibold">
            <button
              type="button"
              onClick={() => setOnlyEligible(false)}
              className={`rounded-lg px-2.5 py-1 transition ${
                !onlyEligible
                  ? 'bg-white text-stone-900 shadow-xs'
                  : 'text-stone-600 hover:text-stone-900'
              }`}
            >
              Mostrar todos
            </button>
            <button
              type="button"
              onClick={() => setOnlyEligible(true)}
              className={`rounded-lg px-2.5 py-1 transition ${
                onlyEligible
                  ? 'bg-emerald-700 text-white shadow-xs'
                  : 'text-stone-600 hover:text-stone-900'
              }`}
            >
              Solo elegibles
            </button>
          </div>
        )}
      </div>

      {sections.length > 1 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-2.5 text-xs text-amber-900">
          Este grupo mezcla productos medidos en distintas unidades base (
          {sections.map((s) => s.unitSuffix).join(', ')}). Se muestran escalas
          separadas para mantener una comparación rigurosa.
        </div>
      )}

      {sections.map((section) => {
        const visibleBars = onlyEligible
          ? section.bars.filter((b) => b.item.eligibility.isEligible)
          : section.bars;

        return (
          <div
            key={section.unitType}
            className="rounded-2xl border border-stone-200 bg-white p-4 shadow-xs sm:p-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 pb-3">
              <div className="flex items-center gap-2">
                <span className="rounded-lg bg-stone-900 px-2.5 py-1 font-mono text-xs font-semibold text-white">
                  {section.unitSuffix}
                </span>
                <span className="text-xs font-medium text-stone-600">
                  {section.eligibleCount} de {section.totalCount} elegibles
                </span>
              </div>
              <div className="text-right text-xs text-stone-500">
                {section.bestEligibleUnitPrice !== null ? (
                  <span>
                    Mejor opción elegible:{' '}
                    <strong className="font-mono text-emerald-800">
                      {formatUnitPriceEs(
                        section.bestEligibleUnitPrice,
                        section.unitSuffix,
                      )}
                    </strong>
                  </span>
                ) : (
                  <span className="font-medium text-amber-700">
                    Ninguna opción cumple todas las reglas activas
                  </span>
                )}
              </div>
            </div>

            {visibleBars.length === 0 ? (
              <p className="py-6 text-center text-xs text-stone-500">
                No hay sustitutos elegibles con las reglas actuales en{' '}
                {section.unitSuffix}. Pulsa &ldquo;Mostrar todos&rdquo; para ver
                los motivos de filtrado.
              </p>
            ) : (
              <ul role="list" className="mt-4 space-y-3.5">
                {visibleBars.map((entry) => {
                  const { item } = entry;
                  const marketStyle = getMarketStyle(item.supermarket.slug);
                  const isEligible = item.eligibility.isEligible;
                  const barColorClass = entry.isBestEligible
                    ? 'bg-emerald-600'
                    : isEligible
                      ? marketStyle.bar
                      : 'bg-stone-300';

                  return (
                    <li
                      key={item.itemId}
                      className={`rounded-xl border p-3 transition ${
                        entry.isBestEligible
                          ? 'border-emerald-300 bg-emerald-50/40'
                          : isEligible
                            ? 'border-stone-200/80 bg-stone-50/30'
                            : 'border-dashed border-stone-300 bg-stone-50/60 opacity-80'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${marketStyle.badge}`}
                            >
                              <span
                                className={`h-1.5 w-1.5 rounded-full ${marketStyle.dot}`}
                              />
                              {item.supermarket.name}
                            </span>

                            {entry.isBestEligible && (
                              <span className="rounded-full bg-emerald-700 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">
                                #1 Mejor elegible
                              </span>
                            )}

                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                item.qualityTier === 1
                                  ? 'bg-amber-100 text-amber-900'
                                  : item.qualityTier === 3
                                    ? 'bg-stone-200 text-stone-700'
                                    : 'bg-stone-100 text-stone-700'
                              }`}
                            >
                              {QUALITY_TIER_META[item.qualityTier].label}
                            </span>

                            {item.is30dLow && (
                              <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-900">
                                Mín. 30d
                              </span>
                            )}

                            {item.isRecentDrop && !item.is30dLow && (
                              <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-800 ring-1 ring-emerald-600/20">
                                Bajada
                              </span>
                            )}

                            {item.isShrinkflation && (
                              <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-semibold text-rose-900">
                                Reduflación
                              </span>
                            )}
                          </div>

                          <p className="mt-1 truncate text-sm font-semibold text-stone-900">
                            {item.rawName}
                          </p>

                          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-stone-500">
                            <span className="font-mono">
                              {item.formattedFormat}
                            </span>
                            {item.currentPrice !== null && (
                              <span>
                                · Envase {formatEuroEs(item.currentPrice)}
                              </span>
                            )}
                            {item.notes && (
                              <span className="italic text-stone-500">
                                · &ldquo;{item.notes}&rdquo;
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="text-right">
                          <div
                            className={`font-mono text-sm font-bold tabular-nums ${
                              entry.isBestEligible
                                ? 'text-emerald-800'
                                : 'text-stone-900'
                            }`}
                          >
                            {formatUnitPriceEs(
                              item.currentUnitPrice as number,
                              section.unitSuffix,
                            )}
                          </div>
                          <div className="mt-0.5 text-[11px] font-medium">
                            {entry.isBestEligible &&
                            entry.savingsVsWorstPct > 0 ? (
                              <span className="text-emerald-700">
                                -{entry.savingsVsWorstPct}% vs más caro
                              </span>
                            ) : entry.deltaVsBestPct > 0 ? (
                              <span className="text-stone-500">
                                +{entry.deltaVsBestPct}% vs mejor
                              </span>
                            ) : (
                              <span className="text-stone-400">Referencia</span>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Barra horizontal proporcional */}
                      <div className="mt-2.5 flex items-center gap-3">
                        <div className="h-3 flex-1 overflow-hidden rounded-full bg-stone-200/80">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${barColorClass}`}
                            style={{ width: `${entry.widthPct}%` }}
                            aria-hidden="true"
                          />
                        </div>
                        <span className="w-10 text-right font-mono text-[11px] text-stone-500 tabular-nums">
                          {entry.widthPct}%
                        </span>
                      </div>

                      {!isEligible &&
                        item.eligibility.ineligibleReasons.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {item.eligibility.ineligibleReasons.map(
                              (reason) => (
                                <span
                                  key={reason}
                                  className="rounded-md bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-900"
                                >
                                  {formatReasonLabel(reason, maxPackSize)}
                                </span>
                              ),
                            )}
                          </div>
                        )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        );
      })}

      {unpricedItems.length > 0 && (
        <div className="rounded-2xl border border-stone-200 bg-white p-4">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-stone-500">
            Sin precio unitario activo en CP {postalCode} ({unpricedItems.length}
            )
          </h3>
          <ul className="mt-2 divide-y divide-stone-100 text-xs">
            {unpricedItems.map((item) => (
              <li
                key={item.itemId}
                className="flex flex-wrap items-center justify-between gap-2 py-2"
              >
                <span className="font-medium text-stone-700">
                  {item.supermarket.name} · {item.rawName} (
                  {item.formattedFormat})
                </span>
                <span className="font-mono text-stone-500">
                  {item.currentPrice !== null
                    ? formatEuroEs(item.currentPrice)
                    : 'Sin registro vigente'}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
