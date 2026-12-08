'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import {
  CATEGORY_COLOR_PRESETS,
  DEFAULT_CATEGORY_COLOR,
  formatUnitSuffix,
  type CustomCategorySummary,
  type EnrichedProductExclusion,
} from '@/lib/custom-categories-service';

type Props = {
  initialGroups: CustomCategorySummary[];
  initialExclusions: EnrichedProductExclusion[];
  postalCode: string;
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

function formatUnitPrice(value: number, unitType: string | null): string {
  const num = new Intl.NumberFormat('es-ES', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 3,
  }).format(value);
  return `${num} ${formatUnitSuffix(unitType)}`;
}

export default function GroupsDashboard({
  initialGroups,
  initialExclusions,
  postalCode,
}: Props) {
  const [groups, setGroups] = useState<CustomCategorySummary[]>(initialGroups);
  const [exclusions, setExclusions] =
    useState<EnrichedProductExclusion[]>(initialExclusions);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [colorHex, setColorHex] = useState<string>(DEFAULT_CATEGORY_COLOR);
  const [maxPackSize, setMaxPackSize] = useState('');
  const [isNonPerishable, setIsNonPerishable] = useState(false);
  const [parentId, setParentId] = useState('');
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function refreshDashboard() {
    const res = await fetch(
      `/api/groups?cp=${encodeURIComponent(postalCode)}`,
      { cache: 'no-store' },
    );
    if (!res.ok) {
      return;
    }
    const json = (await res.json()) as {
      groups: CustomCategorySummary[];
      exclusions: EnrichedProductExclusion[];
    };
    setGroups(json.groups);
    setExclusions(json.exclusions);
  }

  async function handleCreateGroup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setNotice(null);

    if (!name.trim()) {
      setError('Escribe un nombre para el grupo (ej. Leche semidesnatada).');
      return;
    }

    setCreating(true);
    try {
      const response = await fetch('/api/groups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          description: description.trim() || null,
          colorHex,
          maxPackSize: maxPackSize.trim() ? Number(maxPackSize) : null,
          isNonPerishable,
          parentId: parentId || null,
          isSubstituteGroup: true,
        }),
      });

      const json = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(json.error ?? 'No se pudo crear el grupo.');
      }

      setName('');
      setDescription('');
      setMaxPackSize('');
      setIsNonPerishable(false);
      setParentId('');
      setNotice('Grupo creado correctamente.');
      await refreshDashboard();
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'No se pudo crear el grupo.',
      );
    } finally {
      setCreating(false);
    }
  }

  async function handleDeleteGroup(groupId: string, groupName: string) {
    if (
      !window.confirm(
        `¿Eliminar el grupo "${groupName}" y su configuración de sustitutos?`,
      )
    ) {
      return;
    }

    setBusyId(groupId);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/groups/${groupId}`, {
        method: 'DELETE',
      });
      const json = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(json.error ?? 'No se pudo eliminar el grupo.');
      }
      setGroups((prev) => prev.filter((g) => g.id !== groupId));
      setNotice(`Grupo "${groupName}" eliminado.`);
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'No se pudo eliminar el grupo.',
      );
    } finally {
      setBusyId(null);
    }
  }

  async function handleRestoreExclusion(productId: string) {
    setBusyId(productId);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(
        `/api/exclusions?productId=${encodeURIComponent(productId)}`,
        { method: 'DELETE' },
      );
      const json = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(json.error ?? 'No se pudo restaurar el producto.');
      }
      setExclusions((prev) => prev.filter((e) => e.productId !== productId));
      setNotice('Producto restaurado en el comparador y grupos.');
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudo restaurar el producto.',
      );
    } finally {
      setBusyId(null);
    }
  }

  const groupNameById = new Map(groups.map((g) => [g.id, g.name]));

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
      <header className="border-b border-stone-200 pb-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="inline-flex items-center rounded-full bg-emerald-50 px-3 py-1 text-[11px] font-semibold uppercase tracking-widest text-emerald-800 ring-1 ring-emerald-600/20">
            Sustitutos subjetivos · CP {postalCode}
          </span>
          <Link
            href={`/?cp=${encodeURIComponent(postalCode)}`}
            className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 transition hover:bg-stone-50"
          >
            Buscar productos en el comparador →
          </Link>
        </div>

        <h1 className="mt-4 font-serif text-3xl font-semibold tracking-tight text-stone-900">
          Mis Grupos de Sustitutos y Reglas Personales
        </h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-stone-600">
          Agrupa marcas y formatos que consideras intercambiables, define tu
          nivel de preferencia (<strong className="text-stone-800">Favorito</strong>,{' '}
          <strong className="text-stone-800">Aceptable</strong> o{' '}
          <strong className="text-stone-800">Solo en oferta</strong>), fija un
          límite máximo de envase y controla qué productos no quieres volver a
          ver.
        </p>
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

      <div className="mt-6 grid gap-6 lg:grid-cols-[340px_1fr] lg:items-start">
        {/* Formulario de creación */}
        <section
          aria-label="Crear nuevo grupo"
          className="rounded-2xl border border-stone-200 bg-white p-5 shadow-xs"
        >
          <h2 className="font-serif text-lg font-semibold text-stone-900">
            Nuevo grupo de sustitutos
          </h2>
          <p className="mt-1 text-xs text-stone-500">
            Ejemplo: &ldquo;Leche entera&rdquo;, &ldquo;Aceite AOVE&rdquo; o
            &ldquo;Café molido&rdquo;.
          </p>

          <form onSubmit={handleCreateGroup} className="mt-4 space-y-3.5">
            <div>
              <label
                htmlFor="group-name"
                className="block text-xs font-semibold uppercase tracking-wider text-stone-600"
              >
                Nombre *
              </label>
              <input
                id="group-name"
                type="text"
                required
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ej. Leche semidesnatada"
                className="mt-1 w-full rounded-xl border border-stone-300 bg-stone-50/50 px-3 py-2 text-sm text-stone-900 outline-none focus:border-stone-900 focus:bg-white focus:ring-2 focus:ring-stone-900/10"
              />
            </div>

            <div>
              <label
                htmlFor="group-description"
                className="block text-xs font-semibold uppercase tracking-wider text-stone-600"
              >
                Descripción (opcional)
              </label>
              <textarea
                id="group-description"
                rows={2}
                maxLength={300}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Notas sobre marcas aceptables o formato preferido..."
                className="mt-1 w-full rounded-xl border border-stone-300 bg-stone-50/50 px-3 py-2 text-xs text-stone-900 outline-none focus:border-stone-900 focus:bg-white focus:ring-2 focus:ring-stone-900/10"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="group-max-pack"
                  className="block text-xs font-semibold uppercase tracking-wider text-stone-600"
                >
                  Envase máx. (kg/L/ud)
                </label>
                <input
                  id="group-max-pack"
                  type="number"
                  step="0.05"
                  min="0.01"
                  value={maxPackSize}
                  onChange={(e) => setMaxPackSize(e.target.value)}
                  placeholder="Ej. 1.5"
                  className="mt-1 w-full rounded-xl border border-stone-300 bg-stone-50/50 px-3 py-2 font-mono text-xs text-stone-900 outline-none focus:border-stone-900 focus:bg-white"
                />
              </div>

              <div>
                <label
                  htmlFor="group-parent"
                  className="block text-xs font-semibold uppercase tracking-wider text-stone-600"
                >
                  Categoría padre
                </label>
                <select
                  id="group-parent"
                  value={parentId}
                  onChange={(e) => setParentId(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-stone-300 bg-stone-50/50 px-2.5 py-2 text-xs text-stone-900 outline-none focus:border-stone-900 focus:bg-white"
                >
                  <option value="">Ninguna (raíz)</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <span className="block text-xs font-semibold uppercase tracking-wider text-stone-600">
                Color identificador
              </span>
              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                {CATEGORY_COLOR_PRESETS.map((preset) => (
                  <button
                    key={preset.hex}
                    type="button"
                    onClick={() => setColorHex(preset.hex)}
                    title={preset.label}
                    aria-label={`Color ${preset.label}`}
                    className={`h-6 w-6 rounded-full transition ${
                      colorHex === preset.hex
                        ? 'ring-2 ring-stone-900 ring-offset-2'
                        : 'opacity-80 hover:opacity-100'
                    }`}
                    style={{ backgroundColor: preset.hex }}
                  />
                ))}
              </div>
            </div>

            <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-stone-200 bg-stone-50/60 p-3 text-xs text-stone-700">
              <input
                type="checkbox"
                checked={isNonPerishable}
                onChange={(e) => setIsNonPerishable(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-stone-300 accent-emerald-700"
              />
              <span>
                <strong className="font-semibold text-stone-900">
                  No perecedero (acopio)
                </strong>
                <span className="mt-0.5 block text-[11px] text-stone-500">
                  Activa futuras alertas de momento de acopio cuando alcance
                  mínimo de 30 días.
                </span>
              </span>
            </label>

            <button
              type="submit"
              disabled={creating}
              className="w-full rounded-xl bg-stone-900 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-stone-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {creating ? 'Creando grupo...' : 'Crear grupo'}
            </button>
          </form>
        </section>

        {/* Listado de grupos y exclusiones */}
        <div className="space-y-6">
          <section aria-label="Listado de grupos">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-stone-500">
                Tus grupos ({groups.length})
              </h2>
            </div>

            {groups.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-stone-300 bg-white px-6 py-12 text-center">
                <p className="font-serif text-lg font-medium text-stone-800">
                  Aún no has creado ningún grupo de sustitutos
                </p>
                <p className="mt-1.5 text-sm text-stone-500">
                  Crea tu primer grupo a la izquierda o pulsa{' '}
                  <strong className="text-stone-700">+ Grupo</strong> en
                  cualquier producto del comparador principal.
                </p>
              </div>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2">
                {groups.map((group) => (
                  <article
                    key={group.id}
                    className="flex flex-col justify-between rounded-2xl border border-stone-200 bg-white p-4 shadow-xs transition hover:border-stone-300"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span
                            className="h-3.5 w-3.5 shrink-0 rounded-full"
                            style={{ backgroundColor: group.colorHex }}
                            aria-hidden="true"
                          />
                          <h3 className="truncate font-serif text-base font-semibold text-stone-900">
                            {group.name}
                          </h3>
                        </div>
                        <button
                          type="button"
                          disabled={busyId === group.id}
                          onClick={() => handleDeleteGroup(group.id, group.name)}
                          className="rounded-md px-2 py-1 text-[11px] font-medium text-stone-400 transition hover:bg-rose-50 hover:text-rose-700"
                        >
                          Eliminar
                        </button>
                      </div>

                      {group.parentId && groupNameById.get(group.parentId) && (
                        <p className="mt-1 text-[11px] text-stone-500">
                          Dentro de{' '}
                          <span className="font-medium text-stone-700">
                            {groupNameById.get(group.parentId)}
                          </span>
                        </p>
                      )}

                      {group.description && (
                        <p className="mt-1.5 line-clamp-2 text-xs text-stone-600">
                          {group.description}
                        </p>
                      )}

                      <div className="mt-3 flex flex-wrap gap-1.5">
                        <span className="rounded-full bg-stone-100 px-2.5 py-0.5 text-[11px] font-semibold text-stone-700">
                          {group.itemCount}{' '}
                          {group.itemCount === 1 ? 'producto' : 'productos'}
                        </span>
                        {group.maxPackSize !== null && (
                          <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 ring-1 ring-amber-600/20">
                            Máx. {group.maxPackSize}
                          </span>
                        )}
                        {group.isNonPerishable && (
                          <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800 ring-1 ring-emerald-600/20">
                            No perecedero
                          </span>
                        )}
                      </div>

                      {group.supermarkets.length > 0 && (
                        <div className="mt-2.5 flex flex-wrap gap-1">
                          {group.supermarkets.map((market) => (
                            <span
                              key={market.slug}
                              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                MARKET_BADGES[market.slug.toLowerCase()] ??
                                'bg-stone-100 text-stone-700'
                              }`}
                            >
                              {market.name}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="mt-4 flex items-center justify-between border-t border-stone-100 pt-3">
                      <div className="text-xs">
                        {group.bestUnitPrice !== null ? (
                          <span className="font-mono font-bold text-emerald-800">
                            Desde{' '}
                            {formatUnitPrice(
                              group.bestUnitPrice,
                              group.baseUnit,
                            )}
                          </span>
                        ) : (
                          <span className="text-stone-400">
                            Sin precios aún
                          </span>
                        )}
                      </div>
                      <Link
                        href={`/grupos/${group.id}?cp=${encodeURIComponent(postalCode)}`}
                        className="rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-stone-800"
                      >
                        Comparativa visual →
                      </Link>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>

          {/* Exclusiones subjetivas */}
          <section
            aria-label="Productos descartados"
            className="rounded-2xl border border-stone-200 bg-white p-5 shadow-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-serif text-base font-semibold text-stone-900">
                  Productos descartados (&ldquo;No mostrar&rdquo;)
                </h2>
                <p className="text-xs text-stone-500">
                  Estos productos se ocultan automáticamente en tu comparador y
                  se excluyen como sustitutos elegibles.
                </p>
              </div>
              <span className="rounded-full bg-stone-100 px-2.5 py-0.5 font-mono text-xs font-semibold text-stone-700">
                {exclusions.length}
              </span>
            </div>

            {exclusions.length === 0 ? (
              <p className="mt-4 text-xs text-stone-500">
                No tienes ningún producto descartado. Puedes pulsar{' '}
                <strong>Descartar</strong> en cualquier oferta del comparador
                para excluir marcas que no te gusten.
              </p>
            ) : (
              <ul className="mt-4 divide-y divide-stone-100">
                {exclusions.map((item) => (
                  <li
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-3 py-2.5 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            MARKET_BADGES[
                              item.supermarket.slug.toLowerCase()
                            ] ?? 'bg-stone-100 text-stone-700'
                          }`}
                        >
                          {item.supermarket.name}
                        </span>
                        <span className="truncate font-medium text-stone-900">
                          {item.rawName}
                        </span>
                        <span className="font-mono text-stone-400">
                          {item.formattedFormat}
                        </span>
                      </div>
                      {item.reason && (
                        <p className="mt-0.5 text-[11px] text-stone-500">
                          Motivo: {item.reason}
                        </p>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={busyId === item.productId}
                      onClick={() => handleRestoreExclusion(item.productId)}
                      className="rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-semibold text-stone-700 transition hover:bg-stone-50"
                    >
                      Restaurar
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
