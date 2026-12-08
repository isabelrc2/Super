'use client';

import Link from 'next/link';
import { useState, type ChangeEvent, type FormEvent } from 'react';
import type {
  ConfirmReceiptResult,
  ParsedReceiptCandidateLine,
  ParseReceiptResult,
  ReceiptUploadHistoryItem,
} from '@/lib/receipt-ocr-service';
import { formatLoyaltyCardLabel } from '@/lib/search-service';

type Props = {
  initialPostalCode: string;
  geminiConfigured: boolean;
  initialHistory: ReceiptUploadHistoryItem[];
};

type EditableReceiptLine = {
  lineId: string;
  selected: boolean;
  rawLine: string;
  expandedName: string;
  brand: string;
  ean: string;
  packSizeText: string;
  price: string;
  loyaltyPrice: string;
  canonicalProductId: string | null;
  canonicalName: string | null;
  matchMethod: ParsedReceiptCandidateLine['matchMethod'];
  matchConfidence: number;
  benchmarkMedian: number | null;
  benchmarkComparedUnit: ParsedReceiptCandidateLine['benchmarkComparedUnit'];
  isOutlier: boolean;
  outlierReason: string | null;
  confirmOutlier: boolean;
};

const SUPERMARKET_OPTIONS = [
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

const SUPERMARKET_BADGES: Record<string, string> = {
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

const SAMPLE_LIDL_TICKET = [
  'LIDL SUPERMERCADOS S.A.U.',
  'C/ Bravo Murillo 45',
  '28010 MADRID',
  'Fecha: 08/12/2026 11:20',
  '--------------------------------',
  'LECHE ENT MILBONA 1L',
  '  6 x 0,91   5,46 B',
  'QUES FRESC BURGOS MILBONA 250G   1,49 B',
  'Dto. Lidl Plus                   -0,30',
  'YOG GRIEG NAT MILBONA 4X125G     1,39 B',
  'AOVE BARESA 1L                   6,45 B',
  '--------------------------------',
  'TOTAL A PAGAR                   14,49',
].join('\n');

const SAMPLE_CARREFOUR_TICKET = [
  'CENTROS COMERCIALES CARREFOUR S.A.',
  'CP: 28010 MADRID',
  '08/12/2026',
  '8410500003654 ACTIVIA 0% PINA P4   2,15',
  'Descuento Club Carrefour          -0,25',
  'MACARR CARREF 500G   2 x 0,85      1,70',
  'ATUN CL ACEIT GIRAS 3X80G          2,65',
  'TOTAL                              6,25',
].join('\n');

function formatEuroEs(value: number): string {
  return new Intl.NumberFormat('es-ES', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

function formatSourceTypeLabel(sourceType: string): string {
  switch (sourceType) {
    case 'digital_pdf':
      return 'PDF digital';
    case 'photo_ocr':
      return 'Foto OCR';
    default:
      return 'Texto digital';
  }
}

function formatBenchmarkUnit(unit: ParsedReceiptCandidateLine['benchmarkComparedUnit']): string {
  if (unit === 'kg') return '€/kg';
  if (unit === 'l') return '€/L';
  if (unit === 'ud') return '€/ud';
  return '€';
}

function toEditableLine(line: ParsedReceiptCandidateLine): EditableReceiptLine {
  return {
    lineId: line.lineId,
    selected: line.selectedByDefault,
    rawLine: line.rawLine,
    expandedName: line.expandedName,
    brand: line.detectedBrand ?? '',
    ean: line.ean ?? '',
    packSizeText: line.packSizeText ?? '',
    price: line.price.toFixed(2).replace('.', ','),
    loyaltyPrice:
      line.loyaltyPrice !== null
        ? line.loyaltyPrice.toFixed(2).replace('.', ',')
        : '',
    canonicalProductId: line.canonicalProductId,
    canonicalName: line.canonicalName,
    matchMethod: line.matchMethod,
    matchConfidence: line.matchConfidence,
    benchmarkMedian: line.benchmarkMedian,
    benchmarkComparedUnit: line.benchmarkComparedUnit,
    isOutlier: line.isOutlier,
    outlierReason: line.outlierReason,
    confirmOutlier: false,
  };
}

export default function ReceiptUploader({
  initialPostalCode,
  geminiConfigured,
  initialHistory,
}: Props) {
  const [inputMode, setInputMode] = useState<'file' | 'text'>('file');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [rawText, setRawText] = useState('');
  const [supermarketSlug, setSupermarketSlug] = useState<string>('');
  const [postalCode, setPostalCode] = useState(initialPostalCode);
  const [purchaseDate, setPurchaseDate] = useState(() =>
    new Date().toISOString().slice(0, 10),
  );

  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [parsedMeta, setParsedMeta] = useState<ParseReceiptResult | null>(null);
  const [lines, setLines] = useState<EditableReceiptLine[]>([]);

  const [confirming, setConfirming] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [confirmResult, setConfirmResult] =
    useState<ConfirmReceiptResult | null>(null);

  const [history, setHistory] =
    useState<ReceiptUploadHistoryItem[]>(initialHistory);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const selectedCount = lines.filter((l) => l.selected).length;
  const activeClubLabel = formatLoyaltyCardLabel(supermarketSlug || 'lidl');

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null;
    setSelectedFile(file);
    setParseError(null);
  }

  async function handleParseSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setParsing(true);
    setParseError(null);
    setConfirmError(null);
    setConfirmResult(null);

    try {
      let response: Response;
      if (inputMode === 'file' && selectedFile) {
        const formData = new FormData();
        formData.append('file', selectedFile);
        if (supermarketSlug) formData.append('supermarketSlug', supermarketSlug);
        if (postalCode.trim()) formData.append('postalCode', postalCode.trim());
        if (purchaseDate.trim())
          formData.append('purchaseDate', purchaseDate.trim());

        response = await fetch('/api/receipts/parse', {
          method: 'POST',
          body: formData,
        });
      } else {
        response = await fetch('/api/receipts/parse', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            rawText,
            supermarketSlug: supermarketSlug || null,
            postalCode: postalCode.trim(),
            purchaseDate: purchaseDate.trim(),
          }),
        });
      }

      const json = (await response.json()) as ParseReceiptResult & {
        error?: string;
      };

      if (!response.ok) {
        throw new Error(json.error ?? `Error HTTP ${response.status}`);
      }

      setParsedMeta(json);
      if (json.supermarketSlug) {
        setSupermarketSlug(json.supermarketSlug);
      }
      if (json.postalCode) {
        setPostalCode(json.postalCode);
      }
      if (json.purchaseDate) {
        setPurchaseDate(json.purchaseDate);
      }
      setLines(json.lines.map(toEditableLine));
    } catch (err: unknown) {
      setParseError(
        err instanceof Error
          ? err.message
          : 'No se pudo analizar el ticket.',
      );
    } finally {
      setParsing(false);
    }
  }

  function updateLine(
    lineId: string,
    patch: Partial<EditableReceiptLine>,
  ) {
    setLines((prev) =>
      prev.map((line) => (line.lineId === lineId ? { ...line, ...patch } : line)),
    );
  }

  async function handleConfirmSave() {
    if (!parsedMeta) {
      return;
    }
    if (!supermarketSlug) {
      setConfirmError(
        'Selecciona el supermercado del ticket antes de confirmar.',
      );
      return;
    }

    const chosen = lines.filter((l) => l.selected);
    if (chosen.length === 0) {
      setConfirmError('Marca al menos una línea de producto para guardar.');
      return;
    }

    setConfirming(true);
    setConfirmError(null);
    setConfirmResult(null);

    try {
      const response = await fetch('/api/receipts/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          supermarketSlug,
          postalCode: postalCode.trim(),
          purchaseDate,
          sourceType: parsedMeta.sourceType,
          itemsDetected: parsedMeta.itemsDetected,
          lines: chosen.map((l) => ({
            rawLine: l.rawLine,
            expandedName: l.expandedName,
            brand: l.brand.trim() || null,
            ean: l.ean.trim() || null,
            packSizeText: l.packSizeText.trim() || null,
            price: l.price,
            loyaltyPrice: l.loyaltyPrice.trim() || null,
            canonicalProductId: l.canonicalProductId,
            confirmOutlier: l.confirmOutlier,
          })),
        }),
      });

      const json = (await response.json()) as ConfirmReceiptResult & {
        error?: string;
      };

      if (!response.ok) {
        throw new Error(json.error ?? `Error HTTP ${response.status}`);
      }

      setConfirmResult(json);
      setHistory((prev) => [
        {
          id: json.receiptUpload.id,
          supermarketId: json.receiptUpload.supermarket_id,
          supermarketSlug: json.supermarketSlug,
          supermarketName: json.supermarketName,
          postalCode: json.postalCode,
          purchaseDate: json.receiptUpload.purchase_date,
          sourceType: json.receiptUpload.source_type,
          itemsDetected: json.receiptUpload.items_detected,
          itemsIngested: json.receiptUpload.items_ingested,
          createdAt: json.receiptUpload.created_at,
        },
        ...prev,
      ]);
      setParsedMeta(null);
      setLines([]);
      setSelectedFile(null);
      setRawText('');
    } catch (err: unknown) {
      setConfirmError(
        err instanceof Error
          ? err.message
          : 'No se pudieron guardar los precios del ticket.',
      );
    } finally {
      setConfirming(false);
    }
  }

  async function handleDeleteHistory(id: string) {
    setDeletingId(id);
    try {
      const res = await fetch(
        `/api/receipts/confirm?id=${encodeURIComponent(id)}`,
        { method: 'DELETE' },
      );
      if (res.ok) {
        setHistory((prev) => prev.filter((item) => item.id !== id));
      }
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
      <header className="border-b border-stone-200 pb-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="inline-flex items-center rounded-full bg-stone-900 px-3 py-1 text-[11px] font-semibold uppercase tracking-widest text-stone-50">
            Coste 0 € · Tickets Digitales y OCR
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-stone-100 px-3 py-1 text-[11px] font-medium text-stone-700">
            <span
              className={`h-2 w-2 rounded-full ${
                geminiConfigured ? 'bg-emerald-600' : 'bg-amber-500'
              }`}
            />
            {geminiConfigured
              ? 'PDF/texto determinista + OCR fotos Gemini Flash activo'
              : 'PDF/texto determinista 0 € activo (fotos OCR opcional con GEMINI_API_KEY)'}
          </span>
        </div>

        <h1 className="mt-4 font-serif text-3xl font-semibold tracking-tight text-stone-900 sm:text-4xl">
          Subir Tickets de Compra
        </h1>
        <p className="mt-2 max-w-3xl text-sm leading-relaxed text-stone-600">
          Sube tus tickets digitales en PDF (<em>Lidl Plus</em>,{' '}
          <em>Mi Carrefour</em>, <em>App Alcampo</em>,{' '}
          <em>El Corte Inglés</em>), pega el texto del ticket o sube una foto.
          Expandimos las abreviaturas de caja, sugerimos el cruce en el catálogo
          canónico y actualizamos los precios reales solo tras tu confirmación.
        </p>
      </header>

      {/* Formulario de entrada */}
      <section
        aria-label="Subida o pegado de ticket"
        className="mt-6 rounded-2xl border border-stone-200 bg-white p-5 shadow-xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-100 pb-4">
          <div className="inline-flex rounded-xl bg-stone-100 p-1">
            <button
              type="button"
              onClick={() => setInputMode('file')}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                inputMode === 'file'
                  ? 'bg-white text-stone-900 shadow-xs'
                  : 'text-stone-600 hover:text-stone-900'
              }`}
            >
              Subir PDF o foto
            </button>
            <button
              type="button"
              onClick={() => setInputMode('text')}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                inputMode === 'text'
                  ? 'bg-white text-stone-900 shadow-xs'
                  : 'text-stone-600 hover:text-stone-900'
              }`}
            >
              Pegar texto de ticket
            </button>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                setInputMode('text');
                setRawText(SAMPLE_LIDL_TICKET);
                setSupermarketSlug('lidl');
                setParseError(null);
              }}
              className="rounded-full bg-blue-50 px-3 py-1 text-[11px] font-semibold text-blue-800 ring-1 ring-blue-600/20 transition hover:bg-blue-100"
            >
              Ejemplo Lidl Plus (con dto. club)
            </button>
            <button
              type="button"
              onClick={() => {
                setInputMode('text');
                setRawText(SAMPLE_CARREFOUR_TICKET);
                setSupermarketSlug('carrefour');
                setParseError(null);
              }}
              className="rounded-full bg-sky-50 px-3 py-1 text-[11px] font-semibold text-sky-800 ring-1 ring-sky-600/20 transition hover:bg-sky-100"
            >
              Ejemplo Mi Carrefour (con EAN)
            </button>
          </div>
        </div>

        <form onSubmit={handleParseSubmit} className="mt-4 space-y-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label
                htmlFor="receipt-market"
                className="block text-xs font-semibold uppercase tracking-wider text-stone-600"
              >
                Supermercado (auto-detectable)
              </label>
              <select
                id="receipt-market"
                value={supermarketSlug}
                onChange={(e) => setSupermarketSlug(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-stone-300 bg-stone-50/60 px-3 py-2 text-sm text-stone-900 outline-none focus:border-stone-900 focus:bg-white"
              >
                <option value="">Detectar automáticamente</option>
                {SUPERMARKET_OPTIONS.map((m) => (
                  <option key={m.slug} value={m.slug}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="receipt-cp"
                className="block text-xs font-semibold uppercase tracking-wider text-stone-600"
              >
                Código Postal
              </label>
              <input
                id="receipt-cp"
                type="text"
                inputMode="numeric"
                maxLength={5}
                value={postalCode}
                onChange={(e) =>
                  setPostalCode(e.target.value.replace(/\D/g, '').slice(0, 5))
                }
                className="mt-1.5 w-full rounded-xl border border-stone-300 bg-stone-50/60 px-3 py-2 font-mono text-sm text-stone-900 outline-none focus:border-stone-900 focus:bg-white"
              />
            </div>

            <div>
              <label
                htmlFor="receipt-date"
                className="block text-xs font-semibold uppercase tracking-wider text-stone-600"
              >
                Fecha de compra
              </label>
              <input
                id="receipt-date"
                type="date"
                value={purchaseDate}
                onChange={(e) => setPurchaseDate(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-stone-300 bg-stone-50/60 px-3 py-2 font-mono text-sm text-stone-900 outline-none focus:border-stone-900 focus:bg-white"
              />
            </div>
          </div>

          {inputMode === 'file' ? (
            <div className="rounded-xl border border-dashed border-stone-300 bg-stone-50/70 p-5">
              <label
                htmlFor="receipt-file"
                className="block text-xs font-semibold uppercase tracking-wider text-stone-700"
              >
                Archivo de ticket (.pdf, .jpg, .png, .webp, .txt · máx. 6 MB)
              </label>
              <input
                id="receipt-file"
                type="file"
                accept=".pdf,application/pdf,image/jpeg,image/png,image/webp,.txt,text/plain"
                onChange={handleFileChange}
                className="mt-2 block w-full text-xs text-stone-700 file:mr-3 file:rounded-lg file:border-0 file:bg-stone-900 file:px-3.5 py-1.5 file:text-xs file:font-semibold file:text-white hover:file:bg-stone-800"
              />
              {selectedFile && (
                <p className="mt-2 text-xs text-stone-600">
                  Seleccionado:{' '}
                  <strong className="font-mono text-stone-900">
                    {selectedFile.name}
                  </strong>{' '}
                  ({Math.max(1, Math.round(selectedFile.size / 1024))} KB)
                </p>
              )}
            </div>
          ) : (
            <div>
              <label
                htmlFor="receipt-raw-text"
                className="block text-xs font-semibold uppercase tracking-wider text-stone-600"
              >
                Texto del ticket digital
              </label>
              <textarea
                id="receipt-raw-text"
                rows={7}
                value={rawText}
                onChange={(e) => setRawText(e.target.value)}
                placeholder="Pega aquí las líneas copiadas de tu ticket digital de Lidl Plus, Mi Carrefour, Alcampo, Aldi o El Corte Inglés..."
                className="mt-1.5 w-full rounded-xl border border-stone-300 bg-stone-50/50 p-3 font-mono text-xs text-stone-900 outline-none focus:border-stone-900 focus:bg-white"
              />
            </div>
          )}

          {parseError && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800"
            >
              {parseError}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-3">
            <button
              type="submit"
              disabled={
                parsing ||
                (inputMode === 'file' ? !selectedFile : !rawText.trim())
              }
              className="rounded-xl bg-stone-900 px-5 py-2.5 text-xs font-semibold text-white transition hover:bg-stone-800 disabled:opacity-50"
            >
              {parsing
                ? 'Analizando ticket...'
                : 'Analizar y previsualizar líneas'}
            </button>
          </div>
        </form>
      </section>

      {/* Confirmación exitosa */}
      {confirmResult && (
        <section
          role="status"
          className="mt-6 rounded-2xl border border-emerald-200 bg-emerald-50/80 p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-serif text-lg font-semibold text-emerald-950">
                Ticket guardado y precios actualizados ({confirmResult.supermarketName})
              </h2>
              <p className="mt-1 text-xs text-emerald-900">
                Productos procesados:{' '}
                <strong className="font-mono">
                  {confirmResult.ingest.productsUpserted}
                </strong>{' '}
                · Nuevos precios registrados:{' '}
                <strong className="font-mono">
                  {confirmResult.ingest.pricesInserted}
                </strong>{' '}
                · Sin cambios (24 h):{' '}
                <strong className="font-mono">
                  {confirmResult.ingest.pricesSkippedUnchanged}
                </strong>{' '}
                · Enlaces canónicos aplicados:{' '}
                <strong className="font-mono">
                  {confirmResult.canonicalLinksApplied}
                </strong>
                .
              </p>
            </div>
            <Link
              href={`/?cp=${encodeURIComponent(confirmResult.postalCode)}`}
              className="rounded-xl bg-emerald-800 px-4 py-2 text-xs font-semibold text-white transition hover:bg-emerald-900"
            >
              Ver en el comparador →
            </Link>
          </div>
        </section>
      )}

      {/* Tabla interactiva de revisión humana antes de guardar */}
      {parsedMeta && lines.length > 0 && (
        <section
          aria-label="Previsualización de líneas detectadas"
          className="mt-6 rounded-2xl border border-stone-200 bg-white p-5 shadow-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-100 pb-4">
            <div>
              <h2 className="font-serif text-xl font-semibold text-stone-900">
                Revisión antes de guardar ({selectedCount}/{lines.length} líneas)
              </h2>
              <p className="mt-0.5 text-xs text-stone-500">
                Motor:{' '}
                <span className="font-mono text-stone-700">
                  {parsedMeta.extractionEngine}
                </span>{' '}
                · Origen al guardar:{' '}
                <span className="font-semibold text-stone-700">
                  Ticket verificado
                </span>
                {parsedMeta.outlierCount > 0 && (
                  <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
                    {parsedMeta.outlierCount} alerta(s) anti-outlier
                  </span>
                )}
              </p>
            </div>

            <button
              type="button"
              disabled={confirming || selectedCount === 0}
              onClick={() => void handleConfirmSave()}
              className="rounded-xl bg-emerald-700 px-5 py-2.5 text-xs font-semibold text-white transition hover:bg-emerald-800 disabled:opacity-50"
            >
              {confirming
                ? 'Actualizando catálogo...'
                : `Confirmar y actualizar precios (${selectedCount})`}
            </button>
          </div>

          {confirmError && (
            <div
              role="alert"
              className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800"
            >
              {confirmError}
            </div>
          )}

          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[780px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-stone-200 text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                  <th className="py-2 pr-2">Incluir</th>
                  <th className="py-2 pr-3">Producto expandido y original</th>
                  <th className="py-2 pr-3">Cruce canónico</th>
                  <th className="py-2 pr-3">PVP (€)</th>
                  <th className="py-2 pr-2">{activeClubLabel} (€)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {lines.map((line) => (
                  <tr
                    key={line.lineId}
                    className={
                      line.isOutlier
                        ? 'bg-amber-50/50'
                        : line.selected
                          ? 'bg-white'
                          : 'bg-stone-50/50 opacity-60'
                    }
                  >
                    <td className="py-3 pr-2 align-top">
                      <input
                        type="checkbox"
                        checked={line.selected}
                        onChange={(e) =>
                          updateLine(line.lineId, {
                            selected: e.target.checked,
                          })
                        }
                        aria-label={`Incluir ${line.expandedName}`}
                        className="mt-1 h-4 w-4 rounded border-stone-300 accent-emerald-700"
                      />
                    </td>
                    <td className="py-3 pr-3 align-top">
                      <input
                        type="text"
                        value={line.expandedName}
                        onChange={(e) =>
                          updateLine(line.lineId, {
                            expandedName: e.target.value,
                          })
                        }
                        className="w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs font-medium text-stone-900 outline-none focus:border-stone-900"
                      />
                      <p className="mt-1 font-mono text-[10px] text-stone-500">
                        Caja: {line.rawLine}
                        {line.ean ? ` · EAN ${line.ean}` : ''}
                      </p>
                      {line.isOutlier && line.outlierReason && (
                        <div className="mt-1.5 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-950">
                          <p>{line.outlierReason}</p>
                          <label className="mt-1 inline-flex items-center gap-1.5 font-semibold">
                            <input
                              type="checkbox"
                              checked={line.confirmOutlier}
                              onChange={(e) =>
                                updateLine(line.lineId, {
                                  confirmOutlier: e.target.checked,
                                  selected: e.target.checked || line.selected,
                                })
                              }
                              className="h-3.5 w-3.5 accent-amber-800"
                            />
                            Confirmo que el importe es correcto
                          </label>
                        </div>
                      )}
                    </td>
                    <td className="py-3 pr-3 align-top">
                      {line.canonicalName ? (
                        <div>
                          <span className="inline-flex rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 ring-1 ring-emerald-600/20">
                            {line.canonicalName}
                          </span>
                          <p className="mt-1 text-[10px] text-stone-500">
                            {line.matchMethod === 'ean'
                              ? 'EAN exacto'
                              : line.matchMethod === 'white_label_key'
                                ? 'Clave marca blanca'
                                : `Similitud ${Math.round(line.matchConfidence * 100)}%`}
                            {line.benchmarkMedian !== null &&
                              ` · Mediana ${formatEuroEs(line.benchmarkMedian)} ${formatBenchmarkUnit(line.benchmarkComparedUnit)}`}
                          </p>
                        </div>
                      ) : (
                        <span className="inline-flex rounded-full bg-stone-100 px-2 py-0.5 text-[11px] font-medium text-stone-600">
                          Nuevo en catálogo
                        </span>
                      )}
                    </td>
                    <td className="py-3 pr-3 align-top">
                      <input
                        type="text"
                        inputMode="decimal"
                        value={line.price}
                        onChange={(e) =>
                          updateLine(line.lineId, { price: e.target.value })
                        }
                        className="w-24 rounded-lg border border-stone-300 bg-white px-2 py-1.5 font-mono text-xs text-stone-900 outline-none focus:border-stone-900"
                      />
                    </td>
                    <td className="py-3 pr-2 align-top">
                      <input
                        type="text"
                        inputMode="decimal"
                        placeholder="—"
                        value={line.loyaltyPrice}
                        onChange={(e) =>
                          updateLine(line.lineId, {
                            loyaltyPrice: e.target.value,
                          })
                        }
                        className="w-24 rounded-lg border border-stone-300 bg-white px-2 py-1.5 font-mono text-xs text-stone-900 outline-none focus:border-stone-900"
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Historial privado RLS del usuario */}
      <section
        aria-label="Historial de tickets procesados"
        className="mt-8 rounded-2xl border border-stone-200 bg-white p-5 shadow-xs"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-serif text-lg font-semibold text-stone-900">
            Tus tickets procesados ({history.length})
          </h2>
          <span className="text-[11px] text-stone-500">
            Historial privado protegido por RLS
          </span>
        </div>

        {history.length === 0 ? (
          <p className="mt-3 text-xs text-stone-500">
            Aún no has subido ningún ticket. Prueba con uno de los ejemplos
            superiores o sube un PDF digital de Lidl Plus o Mi Carrefour.
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-stone-100">
            {history.map((item) => (
              <li
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                      SUPERMARKET_BADGES[item.supermarketSlug] ??
                      'bg-stone-100 text-stone-800'
                    }`}
                  >
                    {item.supermarketName}
                  </span>
                  <span className="font-mono text-stone-700">
                    {item.purchaseDate}
                  </span>
                  <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[10px] font-medium text-stone-600">
                    CP {item.postalCode}
                  </span>
                  <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[10px] font-medium text-stone-600">
                    {formatSourceTypeLabel(item.sourceType)}
                  </span>
                  <span className="text-stone-600">
                    <strong className="font-mono text-stone-900">
                      {item.itemsIngested}
                    </strong>{' '}
                    de {item.itemsDetected} líneas guardadas
                  </span>
                </div>

                <button
                  type="button"
                  disabled={deletingId === item.id}
                  onClick={() => void handleDeleteHistory(item.id)}
                  className="rounded-lg border border-stone-200 px-2.5 py-1 text-[11px] font-medium text-stone-600 transition hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
                >
                  {deletingId === item.id ? 'Eliminando...' : 'Eliminar'}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
