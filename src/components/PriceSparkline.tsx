'use client';

import type {
  PriceHistoryPoint,
  SparklineWindowDays,
} from '@/lib/trends-service';

type Props = {
  points: PriceHistoryPoint[];
  windowDays: SparklineWindowDays;
  unitType?: string | null;
  variant?: 'drop' | 'shrinkflation' | 'neutral';
  width?: number;
  height?: number;
};

const VARIANT_COLORS: Record<
  NonNullable<Props['variant']>,
  { stroke: string; fill: string; dot: string }
> = {
  drop: {
    stroke: '#047857',
    fill: 'rgba(16, 185, 129, 0.14)',
    dot: '#059669',
  },
  shrinkflation: {
    stroke: '#b45309',
    fill: 'rgba(245, 158, 11, 0.16)',
    dot: '#d97706',
  },
  neutral: {
    stroke: '#44403c',
    fill: 'rgba(120, 113, 108, 0.12)',
    dot: '#292524',
  },
};

function formatPriceShort(value: number, unitType?: string | null): string {
  const num = new Intl.NumberFormat('es-ES', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
  const suffix =
    unitType === 'kg'
      ? '€/kg'
      : unitType === 'l'
        ? '€/L'
        : unitType === 'ud'
          ? '€/ud'
          : '€';
  return `${num} ${suffix}`;
}

export default function PriceSparkline({
  points,
  windowDays,
  unitType = null,
  variant = 'neutral',
  width = 140,
  height = 40,
}: Props) {
  const palette = VARIANT_COLORS[variant];
  const values = points.map((p) => p.unitPrice ?? p.price);

  if (values.length === 0) {
    return (
      <div
        className="flex items-center justify-center rounded-lg border border-dashed border-stone-200 bg-stone-50/70 px-2 text-[10px] text-stone-400"
        style={{ width, height }}
        aria-label={`Sin serie histórica de ${windowDays} días`}
      >
        Sin historial {windowDays}d
      </div>
    );
  }

  const padX = 6;
  const padY = 6;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;

  if (values.length === 1) {
    const y = Math.round(height / 2);
    const val = values[0]!;
    return (
      <div className="flex flex-col items-end gap-0.5">
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={`Precio actual ${formatPriceShort(val, unitType)} (1 muestra en ${windowDays} días)`}
          className="overflow-visible"
        >
          <line
            x1={padX}
            y1={y}
            x2={width - padX}
            y2={y}
            stroke="#d6d3d1"
            strokeDasharray="3 3"
            strokeWidth={1.5}
          />
          <circle cx={width - padX} cy={y} r={3.5} fill={palette.dot} />
        </svg>
        <span className="text-[10px] text-stone-400">
          1 muestra ({windowDays}d)
        </span>
      </div>
    );
  }

  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const range = maxVal - minVal;

  const coords = values.map((val, index) => {
    const x = padX + (index / (values.length - 1)) * innerW;
    const normalizedY = range === 0 ? 0.5 : (val - minVal) / range;
    const y = padY + (1 - normalizedY) * innerH;
    return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)), val };
  });

  const polylinePoints = coords.map((c) => `${c.x},${c.y}`).join(' ');
  const areaPath = `M ${coords[0]!.x} ${height - padY} L ${coords
    .map((c) => `${c.x} ${c.y}`)
    .join(' L ')} L ${coords[coords.length - 1]!.x} ${height - padY} Z`;

  const last = coords[coords.length - 1]!;
  const first = coords[0]!;

  return (
    <div className="flex flex-col items-end gap-0.5">
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`Evolución ${windowDays} días: desde ${formatPriceShort(first.val, unitType)} hasta ${formatPriceShort(last.val, unitType)}`}
        className="overflow-visible"
      >
        <path d={areaPath} fill={palette.fill} />
        <polyline
          fill="none"
          stroke={palette.stroke}
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          points={polylinePoints}
        />
        <circle cx={last.x} cy={last.y} r={3.2} fill={palette.dot} />
      </svg>
      <span className="font-mono text-[10px] text-stone-400 tabular-nums">
        Mín {formatPriceShort(minVal, unitType)} · {values.length} pts ({windowDays}d)
      </span>
    </div>
  );
}
