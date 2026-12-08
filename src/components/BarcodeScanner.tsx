'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import PriceSparkline from '@/components/PriceSparkline';
import {
  formatDataOriginLabel,
  formatLoyaltyCardLabel,
} from '@/lib/search-service';
import type {
  EanLookupFoundResult,
  EanLookupResult,
  EanStoreOffer,
} from '@/lib/ean-scanner-service';

type Props = {
  initialPostalCode: string;
  initialEan?: string;
  initialResult?: EanLookupResult | null;
  initialError?: string | null;
  supabaseConfigured: boolean;
  isAuthenticated: boolean;
};

type RecentScan = {
  ean: string;
  title: string;
  scannedAt: string;
};

type Html5QrcodeInstance = {
  start: (
    cameraIdOrConfig: string | { facingMode: string },
    configuration: {
      fps?: number;
      qrbox?: { width: number; height: number };
      aspectRatio?: number;
    },
    qrCodeSuccessCallback: (decodedText: string) => void,
    qrCodeErrorCallback?: (errorMessage: string) => void,
  ) => Promise<null>;
  stop: () => Promise<void>;
  clear: () => void;
};

const RECENT_SCANS_STORAGE_KEY = 'super_recent_scans_v1';
const READER_ELEMENT_ID = 'super-ean-reader';

const SAMPLE_EANS = [
  { ean: '8411090617306', label: 'El Águila Limón 33 cl (multi-súper)' },
  { ean: '8410500003654', label: 'Activia 0% Piña Pack 4' },
  { ean: '8000139910289', label: 'Tagliatelle Nido 500 g' },
] as const;

const REPORTABLE_SUPERMARKETS = [
  { slug: 'lidl', name: 'Lidl' },
  { slug: 'aldi', name: 'Aldi' },
  { slug: 'carrefour', name: 'Carrefour' },
  { slug: 'alcampo', name: 'Alcampo' },
  { slug: 'eci', name: 'El Corte Inglés' },
  { slug: 'mercadona', name: 'Mercadona' },
  { slug: 'dia', name: 'Dia' },
  { slug: 'consum', name: 'Consum' },
  { slug: 'bm', name: 'BM Supermercados' },
  { slug: 'ahorramas', name: 'Ahorramas' },
] as const;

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

function formatPromoLabel(
  promoType: string | null,
  promoMinUnits: number | null,
): string | null {
  switch (promoType) {
    case '3x2':
      return 'Promo 3x2';
    case '2nd_50_pct':
      return '2ª unidad -50%';
    case '2nd_70_pct':
      return '2ª unidad -70%';
    case 'pack_discount':
      return promoMinUnits && promoMinUnits > 1
        ? `Descuento pack (${promoMinUnits} ud)`
        : 'Descuento pack';
    default:
      return null;
  }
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

function normalizeEanInput(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 14);
}

function describeCameraError(err: unknown): string {
  const raw = err instanceof Error ? `${err.name} ${err.message}` : String(err);
  if (/NotAllowedError|Permission denied|permission/i.test(raw)) {
    return 'Permiso de cámara denegado. Activa el acceso a la cámara en el navegador o introduce el código EAN manualmente.';
  }
  if (/NotFoundError|Requested device not found|no camera/i.test(raw)) {
    return 'No se detectó ninguna cámara disponible en este dispositivo. Puedes usar la entrada manual de EAN.';
  }
  if (/NotReadableError|TrackStartError/i.test(raw)) {
    return 'La cámara está siendo usada por otra aplicación. Ciérrala e inténtalo de nuevo.';
  }
  if (/secure context|https/i.test(raw)) {
    return 'El acceso a la cámara requiere HTTPS (o localhost). Usa la entrada manual mientras tanto.';
  }
  return 'No se pudo iniciar la cámara para escanear códigos de barras. Puedes introducir el EAN manualmente.';
}

export default function BarcodeScanner({
  initialPostalCode,
  initialEan = '',
  initialResult = null,
  initialError = null,
  supabaseConfigured,
  isAuthenticated,
}: Props) {
  const router = useRouter();
  const [postalCode, setPostalCode] = useState(initialPostalCode);
  const [eanInput, setEanInput] = useState(initialEan);
  const [activeEan, setActiveEan] = useState(
    initialResult?.found ? initialResult.ean : initialEan,
  );
  const [result, setResult] = useState<EanLookupResult | null>(initialResult);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [recentScans, setRecentScans] = useState<RecentScan[]>([]);
  const [watchingProductId, setWatchingProductId] = useState<string | null>(
    null,
  );
  const [watchedProductIds, setWatchedProductIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [watchNotice, setWatchNotice] = useState<string | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const [reportSupermarket, setReportSupermarket] = useState<string>('carrefour');
  const [reportPrice, setReportPrice] = useState('');
  const [reportLoyaltyPrice, setReportLoyaltyPrice] = useState('');
  const [reportProductName, setReportProductName] = useState('');
  const [reportSubmitting, setReportSubmitting] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);
  const [reportOutlierWarning, setReportOutlierWarning] = useState<string | null>(
    null,
  );
  const [reportSuccess, setReportSuccess] = useState<string | null>(null);

  const scannerRef = useRef<Html5QrcodeInstance | null>(null);
  const isScanningRef = useRef(false);
  const lastDecodedRef = useRef<{ ean: string; at: number } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const isFirstCpRender = useRef(true);

  const cpValid = /^\d{5}$/.test(postalCode.trim());

  // Cargar historial reciente de localStorage
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(RECENT_SCANS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as RecentScan[];
        if (Array.isArray(parsed)) {
          setRecentScans(parsed.slice(0, 6));
        }
      }
    } catch {
      // Ignorar errores de almacenamiento privado
    }
  }, []);

  const saveRecentScan = useCallback((ean: string, title: string) => {
    setRecentScans((prev) => {
      const next: RecentScan[] = [
        { ean, title, scannedAt: new Date().toISOString() },
        ...prev.filter((item) => item.ean !== ean),
      ].slice(0, 6);
      try {
        window.localStorage.setItem(
          RECENT_SCANS_STORAGE_KEY,
          JSON.stringify(next),
        );
      } catch {
        // Ignorar cuota/modo incógnito
      }
      return next;
    });
  }, []);

  const stopCamera = useCallback(async () => {
    const instance = scannerRef.current;
    if (instance && isScanningRef.current) {
      isScanningRef.current = false;
      try {
        await instance.stop();
      } catch {
        // Ignorar si ya estaba detenido
      }
      try {
        instance.clear();
      } catch {
        // Ignorar limpieza si el DOM cambió
      }
    }
    scannerRef.current = null;
    setCameraActive(false);
    setCameraStarting(false);
  }, []);

  // Limpieza segura al desmontar
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      void stopCamera();
    };
  }, [stopCamera]);

  const lookupEan = useCallback(
    async (rawEan: string, targetCp?: string) => {
      const normalized = normalizeEanInput(rawEan);
      const effectiveCp = (targetCp ?? postalCode).trim();

      if (!/^\d{8,14}$/.test(normalized)) {
        setError(
          'Introduce un código de barras EAN válido de 8 a 14 dígitos (ej. 8411090617306).',
        );
        return;
      }
      if (!/^\d{5}$/.test(effectiveCp)) {
        setError('Introduce un código postal válido de 5 dígitos (ej. 28010).');
        return;
      }
      if (!supabaseConfigured) {
        setError('Supabase no está configurado en el servidor.');
        return;
      }

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setLoading(true);
      setError(null);
      setWatchNotice(null);
      setReportError(null);
      setReportOutlierWarning(null);
      setReportSuccess(null);
      setReportOpen(false);
      setEanInput(normalized);
      setActiveEan(normalized);

      try {
        const response = await fetch(
          `/api/products/ean/${encodeURIComponent(normalized)}?cp=${encodeURIComponent(effectiveCp)}`,
          {
            cache: 'no-store',
            signal: controller.signal,
          },
        );

        const json = (await response.json()) as EanLookupResult & {
          error?: string;
        };

        if (response.status === 404) {
          setResult({
            found: false,
            ean: normalized,
            postalCode: effectiveCp,
            responseTimeMs: json.responseTimeMs ?? 0,
          });
          return;
        }

        if (!response.ok) {
          throw new Error(json.error ?? `Error HTTP ${response.status}`);
        }

        setResult(json);
        if (json.found) {
          saveRecentScan(json.ean, json.title);
        }
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        setError(
          err instanceof Error
            ? err.message
            : 'No se pudo consultar el código de barras.',
        );
      } finally {
        setLoading(false);
      }
    },
    [postalCode, saveRecentScan, supabaseConfigured],
  );

  // Si cambia el código postal con un EAN activo, reconsultar automáticamente
  useEffect(() => {
    if (isFirstCpRender.current) {
      isFirstCpRender.current = false;
      return;
    }
    if (!activeEan || !cpValid) {
      return;
    }
    const timer = setTimeout(() => {
      void lookupEan(activeEan, postalCode);
    }, 300);
    return () => clearTimeout(timer);
  }, [postalCode, cpValid, activeEan, lookupEan]);

  const startCamera = useCallback(async () => {
    if (cameraActive || cameraStarting) {
      return;
    }
    setCameraError(null);
    setCameraStarting(true);

    try {
      // Importación dinámica estrictamente en cliente para evitar problemas SSR en Next.js 15
      const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import(
        'html5-qrcode'
      );

      const readerEl = document.getElementById(READER_ELEMENT_ID);
      if (!readerEl) {
        throw new Error('Contenedor del escáner no disponible.');
      }

      const scanner = new Html5Qrcode(READER_ELEMENT_ID, {
        formatsToSupport: [
          Html5QrcodeSupportedFormats.EAN_13,
          Html5QrcodeSupportedFormats.EAN_8,
          Html5QrcodeSupportedFormats.UPC_A,
          Html5QrcodeSupportedFormats.UPC_E,
        ],
        verbose: false,
      }) as unknown as Html5QrcodeInstance;

      scannerRef.current = scanner;

      const scanConfig = {
        fps: 10,
        qrbox: { width: 260, height: 140 },
        aspectRatio: 1.6,
      };

      const onDecoded = (decodedText: string) => {
        const cleaned = normalizeEanInput(decodedText);
        if (!/^\d{8,14}$/.test(cleaned)) {
          return;
        }
        const nowMs = Date.now();
        if (
          lastDecodedRef.current &&
          lastDecodedRef.current.ean === cleaned &&
          nowMs - lastDecodedRef.current.at < 2500
        ) {
          return;
        }
        lastDecodedRef.current = { ean: cleaned, at: nowMs };

        if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
          try {
            navigator.vibrate(60);
          } catch {
            // Ignorar navegadores sin vibración
          }
        }

        void stopCamera();
        void lookupEan(cleaned);
      };

      try {
        await scanner.start(
          { facingMode: 'environment' },
          scanConfig,
          onDecoded,
        );
      } catch {
        const cameras = await Html5Qrcode.getCameras();
        if (!cameras || cameras.length === 0) {
          throw new Error('NotFoundError');
        }
        const rearCamera =
          cameras.find((cam) => /back|rear|trasera|environment/i.test(cam.label)) ??
          cameras[0]!;
        await scanner.start(rearCamera.id, scanConfig, onDecoded);
      }

      isScanningRef.current = true;
      setCameraActive(true);
    } catch (err: unknown) {
      await stopCamera();
      setCameraError(describeCameraError(err));
    } finally {
      setCameraStarting(false);
    }
  }, [cameraActive, cameraStarting, lookupEan, stopCamera]);

  function handleManualSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void lookupEan(eanInput);
  }

  async function handleFollowPrice(offer: EanStoreOffer) {
    if (!isAuthenticated) {
      const nextUrl = activeEan
        ? `/escaner?ean=${encodeURIComponent(activeEan)}&cp=${encodeURIComponent(postalCode)}`
        : '/escaner';
      router.push(`/login?next=${encodeURIComponent(nextUrl)}`);
      return;
    }

    setWatchingProductId(offer.productId);
    setWatchNotice(null);
    try {
      const response = await fetch('/api/watchlists', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          supermarketProductId: offer.productId,
          minDropPercent: 5,
        }),
      });
      if (response.status === 401) {
        router.push('/login?next=/escaner');
        return;
      }
      if (!response.ok) {
        const json = (await response.json()) as { error?: string };
        throw new Error(json.error ?? 'No se pudo activar el seguimiento.');
      }
      setWatchedProductIds((prev) => new Set(prev).add(offer.productId));
      setWatchNotice(
        `Seguimiento activado para ${offer.rawName} (${offer.supermarket.name}).`,
      );
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudo activar el seguimiento de precio.',
      );
    } finally {
      setWatchingProductId(null);
    }
  }

  async function submitAislePriceReport(confirmOutlier = false) {
    if (!result) {
      return;
    }

    if (!isAuthenticated) {
      const nextUrl = `/escaner?ean=${encodeURIComponent(result.ean)}&cp=${encodeURIComponent(postalCode)}`;
      router.push(`/login?next=${encodeURIComponent(nextUrl)}`);
      return;
    }

    setReportSubmitting(true);
    setReportError(null);
    setReportSuccess(null);
    if (!confirmOutlier) {
      setReportOutlierWarning(null);
    }

    try {
      const response = await fetch(
        `/api/products/ean/${encodeURIComponent(result.ean)}/report-price`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            supermarketSlug: reportSupermarket,
            postalCode: postalCode.trim(),
            price: reportPrice,
            loyaltyPrice: reportLoyaltyPrice.trim() || null,
            productName: !result.found ? reportProductName.trim() : null,
            confirmOutlier,
          }),
        },
      );

      const json = (await response.json()) as {
        saved?: boolean;
        error?: string;
        code?: string;
        comparison?: EanLookupResult;
      };

      if (response.status === 401) {
        const nextUrl = `/escaner?ean=${encodeURIComponent(result.ean)}&cp=${encodeURIComponent(postalCode)}`;
        router.push(`/login?next=${encodeURIComponent(nextUrl)}`);
        return;
      }

      if (response.status === 422 && json.code === 'PRICE_OUTLIER') {
        setReportOutlierWarning(
          json.error ??
            'El precio introducido se desvía demasiado de la mediana actual. Revisa el importe antes de confirmar.',
        );
        return;
      }

      if (!response.ok) {
        throw new Error(json.error ?? `Error HTTP ${response.status}`);
      }

      if (json.comparison) {
        setResult(json.comparison);
        if (json.comparison.found) {
          saveRecentScan(json.comparison.ean, json.comparison.title);
        }
      }
      setReportPrice('');
      setReportLoyaltyPrice('');
      setReportProductName('');
      setReportOutlierWarning(null);
      setReportOpen(false);
      const marketLabel =
        REPORTABLE_SUPERMARKETS.find((m) => m.slug === reportSupermarket)
          ?.name ?? reportSupermarket;
      setReportSuccess(
        `Precio registrado en ${marketLabel} (${postalCode}) y comparativa actualizada al instante.`,
      );
    } catch (err: unknown) {
      setReportError(
        err instanceof Error
          ? err.message
          : 'No se pudo registrar el precio visto en tienda.',
      );
    } finally {
      setReportSubmitting(false);
    }
  }

  function handleReportFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submitAislePriceReport(false);
  }

  function renderAislePriceReportPanel(isUnlistedEan: boolean) {
    const clubLabel = formatLoyaltyCardLabel(reportSupermarket);

    return (
      <div className="mt-4 rounded-xl border border-stone-200 bg-stone-50/80 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-xs font-semibold text-stone-900">
              ¿Estás viendo otro precio en tienda? Regístralo en 1 toque
            </p>
            <p className="text-[11px] text-stone-500">
              Se valida contra la mediana del catálogo y se etiqueta como{' '}
              <span className="font-medium text-stone-700">Precio en tienda</span>.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              if (!isAuthenticated) {
                const nextUrl = result
                  ? `/escaner?ean=${encodeURIComponent(result.ean)}&cp=${encodeURIComponent(postalCode)}`
                  : '/escaner';
                router.push(`/login?next=${encodeURIComponent(nextUrl)}`);
                return;
              }
              setReportOpen((prev) => !prev);
              setReportError(null);
              setReportOutlierWarning(null);
            }}
            className="rounded-xl border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-800 transition hover:bg-stone-100"
          >
            {reportOpen
              ? 'Cerrar formulario'
              : isAuthenticated
                ? 'Registrar precio visto en tienda'
                : 'Iniciar sesión para registrar precio'}
          </button>
        </div>

        {reportSuccess && (
          <div
            role="status"
            className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-900"
          >
            {reportSuccess}
          </div>
        )}

        {reportOpen && (
          <form
            onSubmit={handleReportFormSubmit}
            className="mt-3 space-y-3 border-t border-stone-200 pt-3"
          >
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label
                  htmlFor="aisle-report-market"
                  className="block text-[11px] font-semibold uppercase tracking-wider text-stone-600"
                >
                  Supermercado
                </label>
                <select
                  id="aisle-report-market"
                  value={reportSupermarket}
                  onChange={(e) => setReportSupermarket(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs font-medium text-stone-900 outline-none focus:border-stone-900"
                >
                  {REPORTABLE_SUPERMARKETS.map((market) => (
                    <option key={market.slug} value={market.slug}>
                      {market.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="aisle-report-price"
                  className="block text-[11px] font-semibold uppercase tracking-wider text-stone-600"
                >
                  PVP etiqueta (€)
                </label>
                <input
                  id="aisle-report-price"
                  type="text"
                  inputMode="decimal"
                  required
                  placeholder="Ej. 1,45"
                  value={reportPrice}
                  onChange={(e) => setReportPrice(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 font-mono text-xs text-stone-900 outline-none focus:border-stone-900"
                />
              </div>

              <div>
                <label
                  htmlFor="aisle-report-loyalty"
                  className="block text-[11px] font-semibold uppercase tracking-wider text-stone-600"
                >
                  {clubLabel} (€, opcional)
                </label>
                <input
                  id="aisle-report-loyalty"
                  type="text"
                  inputMode="decimal"
                  placeholder="Ej. 1,19"
                  value={reportLoyaltyPrice}
                  onChange={(e) => setReportLoyaltyPrice(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 font-mono text-xs text-stone-900 outline-none focus:border-stone-900"
                />
              </div>
            </div>

            {isUnlistedEan && (
              <div>
                <label
                  htmlFor="aisle-report-name"
                  className="block text-[11px] font-semibold uppercase tracking-wider text-stone-600"
                >
                  Nombre y formato del producto
                </label>
                <input
                  id="aisle-report-name"
                  type="text"
                  required
                  placeholder="Ej. Leche entera Milbona 1 L"
                  value={reportProductName}
                  onChange={(e) => setReportProductName(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs text-stone-900 outline-none focus:border-stone-900"
                />
              </div>
            )}

            {reportError && (
              <div
                role="alert"
                className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
              >
                {reportError}
              </div>
            )}

            {reportOutlierWarning && (
              <div
                role="alert"
                className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs text-amber-950"
              >
                <p className="font-semibold">Posible error de importe detectado</p>
                <p className="mt-1">{reportOutlierWarning}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={reportSubmitting}
                    onClick={() => void submitAislePriceReport(true)}
                    className="rounded-lg bg-amber-900 px-3 py-1 text-[11px] font-semibold text-white hover:bg-amber-800 disabled:opacity-60"
                  >
                    Sí, el precio es correcto (guardar igualmente)
                  </button>
                  <button
                    type="button"
                    onClick={() => setReportOutlierWarning(null)}
                    className="rounded-lg border border-amber-300 bg-white px-3 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100"
                  >
                    Corregir importe
                  </button>
                </div>
              </div>
            )}

            <div className="flex items-center justify-end gap-2">
              <button
                type="submit"
                disabled={reportSubmitting}
                className="rounded-xl bg-emerald-700 px-4 py-2 text-xs font-semibold text-white transition hover:bg-emerald-800 disabled:opacity-60"
              >
                {reportSubmitting ? 'Guardando...' : 'Guardar precio en tienda'}
              </button>
            </div>
          </form>
        )}
      </div>
    );
  }

  const foundResult: EanLookupFoundResult | null =
    result && result.found ? result : null;

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 lg:px-8">
      <header className="border-b border-stone-200 pb-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="inline-flex items-center rounded-full bg-stone-900 px-3 py-1 text-[11px] font-semibold uppercase tracking-widest text-stone-50">
            Modo En el Pasillo · Escáner EAN
          </span>
          <span className="text-xs text-stone-500">
            Acceso libre sin registro · Herencia canónica multi-supermercado
          </span>
        </div>

        <h1 className="mt-4 font-serif text-3xl font-semibold tracking-tight text-stone-900 sm:text-4xl">
          Escáner de Código de Barras
        </h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-stone-600">
          Apunta con la cámara al código de barras o teclea el EAN para saber al
          instante si ese producto está más barato en otro supermercado de tu CP{' '}
          <strong className="font-mono text-stone-900">{postalCode}</strong> o
          si está en su mínimo de 30 días.
        </p>
      </header>

      {/* Panel de escaneo: Cámara + Entrada manual + CP */}
      <section
        aria-label="Escáner y entrada manual de EAN"
        className="mt-6 grid gap-5 lg:grid-cols-[1.15fr_0.85fr]"
      >
        <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-serif text-lg font-semibold text-stone-900">
                Cámara móvil (EAN-13 / EAN-8 / UPC)
              </h2>
              <p className="text-xs text-stone-500">
                Usa la cámara trasera y detiene el vídeo al detectar el código.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                if (cameraActive) {
                  void stopCamera();
                } else {
                  void startCamera();
                }
              }}
              disabled={cameraStarting}
              className={`rounded-xl px-4 py-2 text-xs font-semibold transition ${
                cameraActive
                  ? 'border border-rose-300 bg-rose-50 text-rose-800 hover:bg-rose-100'
                  : 'bg-stone-900 text-white hover:bg-stone-800'
              } disabled:opacity-60`}
            >
              {cameraStarting
                ? 'Iniciando cámara...'
                : cameraActive
                  ? 'Detener cámara'
                  : 'Abrir cámara y escanear'}
            </button>
          </div>

          <div
            className={`mt-4 overflow-hidden rounded-xl border ${
              cameraActive
                ? 'border-emerald-300 bg-stone-950'
                : 'border-dashed border-stone-300 bg-stone-50'
            }`}
          >
            <div
              id={READER_ELEMENT_ID}
              className={cameraActive ? 'min-h-[240px] w-full' : 'hidden'}
            />
            {!cameraActive && (
              <div className="flex min-h-[168px] flex-col items-center justify-center px-4 py-6 text-center">
                <span className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-stone-900 font-mono text-sm font-bold text-white">
                  |||
                </span>
                <p className="mt-3 text-sm font-medium text-stone-800">
                  Cámara en espera
                </p>
                <p className="mt-1 max-w-xs text-xs text-stone-500">
                  Pulsa «Abrir cámara y escanear» o escribe un código EAN en el
                  formulario de la derecha.
                </p>
              </div>
            )}
          </div>

          {cameraError && (
            <div
              role="alert"
              className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900"
            >
              {cameraError}
            </div>
          )}
        </div>

        <div className="flex flex-col justify-between gap-4 rounded-2xl border border-stone-200 bg-white p-5 shadow-xs">
          <form onSubmit={handleManualSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="scanner-cp"
                className="block text-xs font-semibold uppercase tracking-wider text-stone-600"
              >
                Código Postal
              </label>
              <input
                id="scanner-cp"
                type="text"
                inputMode="numeric"
                maxLength={5}
                value={postalCode}
                onChange={(e) =>
                  setPostalCode(e.target.value.replace(/\D/g, '').slice(0, 5))
                }
                className={`mt-1.5 w-36 rounded-xl border px-3 py-2 font-mono text-sm font-medium text-stone-900 outline-none focus:ring-2 ${
                  cpValid
                    ? 'border-stone-300 bg-stone-50/50 focus:border-stone-900 focus:bg-white focus:ring-stone-900/10'
                    : 'border-rose-400 bg-rose-50/40 focus:border-rose-600 focus:ring-rose-500/15'
                }`}
              />
            </div>

            <div>
              <label
                htmlFor="scanner-ean-input"
                className="block text-xs font-semibold uppercase tracking-wider text-stone-600"
              >
                Entrada manual de EAN
              </label>
              <div className="mt-1.5 flex gap-2">
                <input
                  id="scanner-ean-input"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  placeholder="Ej. 8411090617306"
                  value={eanInput}
                  onChange={(e) => setEanInput(normalizeEanInput(e.target.value))}
                  className="min-w-0 flex-1 rounded-xl border border-stone-300 bg-stone-50/50 px-3 py-2 font-mono text-sm text-stone-900 outline-none focus:border-stone-900 focus:bg-white focus:ring-2 focus:ring-stone-900/10"
                />
                <button
                  type="submit"
                  disabled={loading}
                  className="shrink-0 rounded-xl bg-stone-900 px-4 py-2 text-xs font-semibold text-white transition hover:bg-stone-800 disabled:opacity-60"
                >
                  {loading ? 'Buscando...' : 'Comprobar'}
                </button>
              </div>
            </div>
          </form>

          <div className="border-t border-stone-100 pt-3">
            <span className="block text-[11px] font-semibold uppercase tracking-wider text-stone-500">
              Probar con códigos reales del catálogo
            </span>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {SAMPLE_EANS.map((sample) => (
                <button
                  key={sample.ean}
                  type="button"
                  onClick={() => void lookupEan(sample.ean)}
                  className="rounded-full bg-stone-100 px-2.5 py-1 text-[11px] font-medium text-stone-700 transition hover:bg-stone-200 hover:text-stone-950"
                >
                  <span className="font-mono">{sample.ean}</span> ·{' '}
                  {sample.label}
                </button>
              ))}
            </div>
          </div>

          {recentScans.length > 0 && (
            <div className="border-t border-stone-100 pt-3">
              <span className="block text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                Escaneados recientemente
              </span>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {recentScans.map((scan) => (
                  <button
                    key={scan.ean}
                    type="button"
                    onClick={() => void lookupEan(scan.ean)}
                    className="max-w-full truncate rounded-full border border-stone-200 bg-white px-2.5 py-1 text-[11px] text-stone-700 transition hover:border-stone-400"
                    title={`${scan.ean} — ${scan.title}`}
                  >
                    <span className="font-mono font-semibold">{scan.ean}</span>{' '}
                    · {scan.title}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      {error && (
        <div
          role="alert"
          className="mt-5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
        >
          {error}
        </div>
      )}

      {watchNotice && (
        <div
          role="status"
          className="mt-5 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
        >
          {watchNotice}
        </div>
      )}

      {/* Estado 404 amigable */}
      {result && !result.found && !loading && (
        <section
          aria-label="Producto no encontrado"
          className="mt-6 rounded-2xl border border-stone-200 bg-white p-6 shadow-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="rounded-full bg-stone-100 px-2.5 py-0.5 font-mono text-xs font-semibold text-stone-700">
              EAN {result.ean}
            </span>
            <span className="font-mono text-xs text-stone-400">
              {result.responseTimeMs} ms
            </span>
          </div>
          <h2 className="mt-3 font-serif text-xl font-semibold text-stone-900">
            Este código de barras aún no está enlazado en el catálogo
          </h2>
          <p className="mt-1.5 text-sm leading-relaxed text-stone-600">
            Algunos productos de marca blanca de Mercadona o Dia no publican su
            EAN en la tienda online. Puedes buscarlo por nombre en el comparador
            general para el CP{' '}
            <strong className="font-mono text-stone-900">
              {result.postalCode}
            </strong>
            .
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Link
              href={`/?cp=${encodeURIComponent(result.postalCode)}`}
              className="inline-flex rounded-xl bg-stone-900 px-4 py-2 text-xs font-semibold text-white transition hover:bg-stone-800"
            >
              Buscar por nombre en el comparador →
            </Link>
            <button
              type="button"
              onClick={() => void startCamera()}
              className="inline-flex rounded-xl border border-stone-300 bg-white px-4 py-2 text-xs font-semibold text-stone-700 transition hover:bg-stone-50"
            >
              Escanear otro producto
            </button>
          </div>
          {renderAislePriceReportPanel(true)}
        </section>
      )}

      {/* Resultado encontrado "En el pasillo" */}
      {foundResult && !loading && (
        <section
          aria-label="Comparativa del producto escaneado"
          className="mt-6 space-y-5"
        >
          {/* Cabecera + Veredicto instantáneo */}
          <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-xs">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex min-w-0 items-start gap-4">
                {foundResult.imageUrl && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={foundResult.imageUrl}
                    alt={foundResult.title}
                    className="h-16 w-16 shrink-0 rounded-xl border border-stone-100 bg-white object-contain p-1"
                  />
                )}
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-full bg-stone-100 px-2.5 py-0.5 font-mono text-xs font-semibold text-stone-800">
                      EAN {foundResult.ean}
                    </span>
                    <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800 ring-1 ring-emerald-600/20">
                      {foundResult.matchedBy === 'direct_ean'
                        ? 'EAN directo'
                        : 'Cruce canónico multi-súper'}
                    </span>
                    <span className="font-mono text-[11px] text-stone-400">
                      {foundResult.responseTimeMs} ms
                    </span>
                  </div>

                  <h2 className="mt-2 font-serif text-xl font-semibold text-stone-900">
                    {foundResult.title}
                  </h2>

                  <p className="mt-0.5 text-xs text-stone-500">
                    {[foundResult.brand, foundResult.categoryName]
                      .filter(Boolean)
                      .join(' · ') || 'Producto del catálogo'}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <Link
                  href={`/?q=${encodeURIComponent(foundResult.title)}&cp=${encodeURIComponent(foundResult.postalCode)}`}
                  className="rounded-xl border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 transition hover:bg-stone-50"
                >
                  Ver similares en comparador
                </Link>
                <button
                  type="button"
                  onClick={() => void startCamera()}
                  className="rounded-xl bg-stone-900 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-stone-800"
                >
                  Escanear otro
                </button>
              </div>
            </div>

            {/* Banner de veredicto */}
            <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50/70 p-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-emerald-900">
                  Veredicto en tu CP {foundResult.postalCode}
                </span>
                {foundResult.aisleSummary.maxSavingsPercentage !== null &&
                  foundResult.aisleSummary.maxSavingsPercentage > 0 && (
                    <span className="rounded-full bg-emerald-700 px-2.5 py-0.5 font-mono text-xs font-bold text-white">
                      Ahorro -{foundResult.aisleSummary.maxSavingsPercentage}%
                    </span>
                  )}
                {foundResult.aisleSummary.any30dLow && (
                  <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-900 ring-1 ring-emerald-600/20">
                    Mínimo 30 días
                  </span>
                )}
                {foundResult.aisleSummary.anyRecentDrop && (
                  <span className="rounded-full bg-white px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800 ring-1 ring-emerald-600/20">
                    Bajada reciente
                  </span>
                )}
                {foundResult.aisleSummary.anyShrinkflation && (
                  <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-semibold text-amber-900 ring-1 ring-amber-600/25">
                    Alerta reduflación
                  </span>
                )}
              </div>
              <p className="mt-1.5 text-sm font-medium text-emerald-950">
                {foundResult.aisleSummary.verdict}
              </p>
            </div>

            {renderAislePriceReportPanel(false)}
          </div>

          {/* Ofertas por supermercado + sparkline 30 días */}
          <div className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-stone-500">
              Comparativa entre supermercados y tendencia de 30 días (
              {foundResult.offers.length})
            </h3>

            {foundResult.offers.length === 0 ? (
              <div className="rounded-2xl border border-stone-200 bg-white p-5 text-sm text-stone-600">
                No hay precios vigentes registrados para este producto en el CP{' '}
                <strong className="font-mono text-stone-900">
                  {foundResult.postalCode}
                </strong>
                . Prueba con otro código postal como{' '}
                <button
                  type="button"
                  onClick={() => setPostalCode('28010')}
                  className="font-mono font-semibold text-emerald-800 underline"
                >
                  28010
                </button>
                .
              </div>
            ) : (
              foundResult.offers.map((offer, index) => {
                const badge = getMarketBadge(offer.supermarket.slug);
                const promoLabel = formatPromoLabel(
                  offer.promoType,
                  offer.promoMinUnits,
                );
                const isBest = index === 0;
                const isWatched = watchedProductIds.has(offer.productId);

                return (
                  <article
                    key={offer.productId}
                    className={`flex flex-col justify-between gap-4 rounded-2xl border bg-white p-4 shadow-xs sm:flex-row sm:items-center sm:px-5 ${
                      isBest
                        ? 'border-emerald-300 ring-1 ring-emerald-600/15'
                        : 'border-stone-200'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${badge.badge}`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${badge.dot}`}
                          />
                          {offer.supermarket.name}
                        </span>

                        {isBest && (
                          <span className="rounded-full bg-emerald-700 px-2 py-0.5 text-[11px] font-semibold text-white">
                            Mejor precio
                          </span>
                        )}

                        {offer.is30dLow && (
                          <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-900">
                            Mínimo 30d
                          </span>
                        )}

                        {offer.deltaPrevPct !== null &&
                          offer.deltaPrevPct < 0 && (
                            <span className="rounded-full bg-emerald-50 px-2 py-0.5 font-mono text-[11px] font-semibold text-emerald-800 ring-1 ring-emerald-600/20">
                              {formatPct(offer.deltaPrevPct)}
                            </span>
                          )}

                        {offer.isShrinkflation && (
                          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
                            Reduflación {formatPct(offer.quantityDeltaPct)}
                          </span>
                        )}

                        {promoLabel && (
                          <span className="rounded-full bg-stone-900 px-2 py-0.5 text-[11px] font-semibold text-white">
                            {promoLabel}
                          </span>
                        )}

                        {offer.loyaltyPrice !== null && (
                          <span className="rounded-full bg-sky-50 px-2 py-0.5 font-mono text-[11px] font-semibold text-sky-900 ring-1 ring-sky-600/20">
                            Club {formatEuroEs(offer.loyaltyPrice)}
                          </span>
                        )}

                        {offer.dataOrigin &&
                          offer.dataOrigin !== 'ecommerce_api' &&
                          formatDataOriginLabel(offer.dataOrigin) && (
                            <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[11px] font-semibold text-stone-700 ring-1 ring-stone-300/80">
                              {formatDataOriginLabel(offer.dataOrigin)}
                            </span>
                          )}

                        {!offer.isExactEanMatch && (
                          <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[10px] font-medium text-stone-600">
                            Equivalente canónico
                          </span>
                        )}
                      </div>

                      <h4 className="mt-2 font-serif text-base font-semibold text-stone-900">
                        {offer.rawName}
                      </h4>

                      <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-stone-600">
                        <span className="font-mono text-sm font-semibold text-stone-900 tabular-nums">
                          {formatEuroEs(offer.price)}
                        </span>
                        <span className="font-mono text-sm font-bold text-emerald-800 tabular-nums">
                          {formatUnitPriceEs(offer.unitPrice, offer.unitType)}
                        </span>
                        <span>
                          Formato:{' '}
                          <strong className="font-mono text-stone-800">
                            {offer.formattedFormat}
                          </strong>
                        </span>
                        {offer.minUnitPrice30d !== null && (
                          <span className="text-stone-500">
                            Mín 30d:{' '}
                            <span className="font-mono text-stone-700">
                              {formatUnitPriceEs(
                                offer.minUnitPrice30d,
                                offer.unitType,
                              )}
                            </span>
                          </span>
                        )}
                        {offer.avgUnitPrice30d !== null && (
                          <span className="text-stone-500">
                            Media 30d:{' '}
                            <span className="font-mono text-stone-700">
                              {formatUnitPriceEs(
                                offer.avgUnitPrice30d,
                                offer.unitType,
                              )}
                            </span>
                          </span>
                        )}
                        {offer.isStale && (
                          <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                            Dato &gt; 7 días
                          </span>
                        )}
                      </div>

                      <div className="mt-2.5 flex flex-wrap items-center gap-3 text-xs">
                        {offer.productUrl && (
                          <a
                            href={offer.productUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-medium text-stone-700 underline decoration-stone-300 underline-offset-2 hover:text-stone-950"
                          >
                            Ver en tienda ↗
                          </a>
                        )}
                        <button
                          type="button"
                          disabled={
                            watchingProductId === offer.productId || isWatched
                          }
                          onClick={() => void handleFollowPrice(offer)}
                          className="rounded-lg border border-stone-200 bg-stone-50 px-2.5 py-1 text-[11px] font-semibold text-stone-700 transition hover:bg-stone-100 disabled:opacity-60"
                        >
                          {isWatched
                            ? '✓ En seguimiento'
                            : watchingProductId === offer.productId
                              ? 'Guardando...'
                              : 'Seguir precio'}
                        </button>
                      </div>
                    </div>

                    <div className="shrink-0">
                      <PriceSparkline
                        points={offer.history30d}
                        windowDays={30}
                        unitType={offer.unitType}
                        variant={
                          offer.isShrinkflation
                            ? 'shrinkflation'
                            : offer.is30dLow || offer.isRecentDrop
                              ? 'drop'
                              : 'neutral'
                        }
                      />
                    </div>
                  </article>
                );
              })
            )}
          </div>
        </section>
      )}
    </div>
  );
}
