'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import {
  COLLABORATOR_ROLE_META,
} from '@/lib/list-collaboration-service';
import {
  LIST_MODE_META,
  type ShoppingListsOverview,
  type ShoppingListSummary,
} from '@/lib/shopping-lists-service';
import type { ShoppingListMode } from '@/lib/supabase';

type Props = {
  initialOverview: ShoppingListsOverview;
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

const MODE_BADGES: Record<ShoppingListMode, string> = {
  general: 'bg-stone-100 text-stone-800 ring-1 ring-stone-300/70',
  supermarket: 'bg-sky-50 text-sky-800 ring-1 ring-sky-600/20',
  category: 'bg-violet-50 text-violet-800 ring-1 ring-violet-600/20',
};

function formatRelativeDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return new Intl.DateTimeFormat('es-ES', {
    day: '2-digit',
    month: 'short',
  }).format(date);
}

export default function ShoppingListsDashboard({ initialOverview }: Props) {
  const [lists, setLists] = useState<ShoppingListSummary[]>(
    initialOverview.lists,
  );
  const [showArchived, setShowArchived] = useState(false);
  const [name, setName] = useState('');
  const [listMode, setListMode] = useState<ShoppingListMode>('general');
  const [supermarketId, setSupermarketId] = useState(
    initialOverview.supermarkets[0]?.id ?? '',
  );
  const [customCategoryId, setCustomCategoryId] = useState(
    initialOverview.groups[0]?.id ?? '',
  );
  const [preloadCategoryItems, setPreloadCategoryItems] = useState(true);
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const { postalCode, supermarkets, groups } = initialOverview;

  async function refreshLists(nextIncludeArchived = showArchived) {
    const res = await fetch(
      `/api/lists?cp=${encodeURIComponent(postalCode)}&includeArchived=${
        nextIncludeArchived ? 'true' : 'false'
      }`,
      { cache: 'no-store' },
    );
    if (!res.ok) {
      return;
    }
    const json = (await res.json()) as ShoppingListsOverview;
    setLists(json.lists);
  }

  async function handleToggleArchivedView() {
    const next = !showArchived;
    setShowArchived(next);
    await refreshLists(next);
  }

  async function handleCreateList(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setNotice(null);

    if (!name.trim()) {
      setError('Escribe un nombre para la lista (ej. Compra semanal).');
      return;
    }

    if (listMode === 'supermarket' && !supermarketId) {
      setError('Selecciona un supermercado para este modo de lista.');
      return;
    }

    if (listMode === 'category' && !customCategoryId) {
      setError(
        'Selecciona un grupo propio. Si todavía no tienes ninguno, créalo antes en /grupos.',
      );
      return;
    }

    setCreating(true);
    try {
      const response = await fetch('/api/lists', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          listMode,
          supermarketId: listMode === 'supermarket' ? supermarketId : null,
          customCategoryId: listMode === 'category' ? customCategoryId : null,
          preloadCategoryItems:
            listMode === 'category' ? preloadCategoryItems : false,
        }),
      });

      const json = (await response.json()) as {
        error?: string;
        list?: { id: string; name: string };
      };
      if (!response.ok) {
        throw new Error(json.error ?? 'No se pudo crear la lista.');
      }

      setName('');
      setNotice(`Lista "${json.list?.name ?? name.trim()}" creada.`);
      await refreshLists(showArchived);
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'No se pudo crear la lista.',
      );
    } finally {
      setCreating(false);
    }
  }

  async function handleToggleArchive(list: ShoppingListSummary) {
    setBusyId(list.id);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/lists/${list.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isArchived: !list.isArchived }),
      });
      const json = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(json.error ?? 'No se pudo actualizar la lista.');
      }
      setNotice(
        list.isArchived
          ? `Lista "${list.name}" restaurada.`
          : `Lista "${list.name}" archivada.`,
      );
      await refreshLists(showArchived);
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'No se pudo actualizar la lista.',
      );
    } finally {
      setBusyId(null);
    }
  }

  async function handleDeleteList(list: ShoppingListSummary) {
    if (
      !window.confirm(
        `¿Eliminar definitivamente la lista "${list.name}" y todas sus secciones e ítems?`,
      )
    ) {
      return;
    }

    setBusyId(list.id);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/lists/${list.id}`, {
        method: 'DELETE',
      });
      const json = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(json.error ?? 'No se pudo eliminar la lista.');
      }
      setLists((prev) => prev.filter((item) => item.id !== list.id));
      setNotice(`Lista "${list.name}" eliminada.`);
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'No se pudo eliminar la lista.',
      );
    } finally {
      setBusyId(null);
    }
  }

  const activeLists = lists.filter((l) => !l.isArchived);
  const archivedLists = lists.filter((l) => l.isArchived);

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-stone-200 pb-6">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-emerald-700">
            Organización de compra · CP {postalCode}
          </p>
          <h1 className="mt-1 font-serif text-3xl font-bold tracking-tight text-stone-950">
            Mis Listas de Compra
          </h1>
          <p className="mt-2 max-w-2xl text-sm text-stone-600">
            Organiza tus compras en listas generales, por supermercado o por
            categoría propia con subsecciones anidadas, ítems duales y Modo
            Supermercado en 1 clic.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleToggleArchivedView}
            className="rounded-lg border border-stone-300 bg-white px-3.5 py-2 text-xs font-semibold text-stone-700 transition hover:bg-stone-50"
          >
            {showArchived ? 'Ocultar archivadas' : 'Mostrar archivadas'}
          </button>
          <Link
            href="/grupos"
            className="rounded-lg border border-stone-300 bg-white px-3.5 py-2 text-xs font-semibold text-stone-700 transition hover:bg-stone-50"
          >
            Gestionar grupos
          </Link>
        </div>
      </header>

      {error && (
        <div
          role="alert"
          className="mt-6 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
        >
          {error}
        </div>
      )}
      {notice && (
        <div className="mt-6 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          {notice}
        </div>
      )}

      {/* Formulario de creación en los 3 modos */}
      <section className="mt-6 rounded-2xl border border-stone-200 bg-white p-5 shadow-xs">
        <h2 className="font-serif text-lg font-bold text-stone-950">
          Nueva lista de compra
        </h2>
        <p className="mt-0.5 text-xs text-stone-500">
          Elige cómo quieres estructurar la compra: multi-supermercado, ligada a
          una cadena o enfocada a un grupo temático.
        </p>

        <form onSubmit={handleCreateList} className="mt-4 space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            {(['general', 'supermarket', 'category'] as ShoppingListMode[]).map(
              (mode) => {
                const meta = LIST_MODE_META[mode];
                const selected = listMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setListMode(mode)}
                    className={`rounded-xl border p-3.5 text-left transition ${
                      selected
                        ? 'border-stone-900 bg-stone-900 text-white shadow-xs'
                        : 'border-stone-200 bg-stone-50/70 text-stone-800 hover:border-stone-300 hover:bg-white'
                    }`}
                  >
                    <div className="text-xs font-bold">{meta.label}</div>
                    <p
                      className={`mt-1 text-[11px] leading-relaxed ${
                        selected ? 'text-stone-300' : 'text-stone-500'
                      }`}
                    >
                      {meta.description}
                    </p>
                  </button>
                );
              },
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-[1fr_240px_auto] sm:items-end">
            <div>
              <label
                htmlFor="new-list-name"
                className="block text-[11px] font-semibold uppercase tracking-wider text-stone-500"
              >
                Nombre de la lista
              </label>
              <input
                id="new-list-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={120}
                placeholder={
                  listMode === 'supermarket'
                    ? 'Ej. Reposición Mercadona'
                    : listMode === 'category'
                      ? 'Ej. Desayunos del mes'
                      : 'Ej. Compra semanal'
                }
                className="mt-1 w-full rounded-lg border border-stone-300 bg-stone-50/50 px-3 py-2 text-sm text-stone-900 outline-none focus:border-stone-900 focus:bg-white"
              />
            </div>

            {listMode === 'supermarket' && (
              <div>
                <label
                  htmlFor="new-list-market"
                  className="block text-[11px] font-semibold uppercase tracking-wider text-stone-500"
                >
                  Supermercado objetivo
                </label>
                <select
                  id="new-list-market"
                  value={supermarketId}
                  onChange={(e) => setSupermarketId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-stone-50/50 px-3 py-2 text-sm text-stone-900 outline-none focus:border-stone-900 focus:bg-white"
                >
                  {supermarkets.map((market) => (
                    <option key={market.id} value={market.id}>
                      {market.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {listMode === 'category' && (
              <div>
                <label
                  htmlFor="new-list-category"
                  className="block text-[11px] font-semibold uppercase tracking-wider text-stone-500"
                >
                  Grupo / Categoría propia
                </label>
                {groups.length > 0 ? (
                  <select
                    id="new-list-category"
                    value={customCategoryId}
                    onChange={(e) => setCustomCategoryId(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-stone-300 bg-stone-50/50 px-3 py-2 text-sm text-stone-900 outline-none focus:border-stone-900 focus:bg-white"
                  >
                    {groups.map((group) => (
                      <option key={group.id} value={group.id}>
                        {group.name} ({group.itemCount} prod.)
                      </option>
                    ))}
                  </select>
                ) : (
                  <div className="mt-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                    Aún no tienes grupos.{' '}
                    <Link href="/grupos" className="font-semibold underline">
                      Crear en /grupos
                    </Link>
                  </div>
                )}
              </div>
            )}

            {listMode === 'general' && (
              <div className="rounded-lg border border-dashed border-stone-200 bg-stone-50 px-3 py-2 text-xs text-stone-600">
                Multi-súper: elige siempre la opción más barata en tu CP.
              </div>
            )}

            <button
              type="submit"
              disabled={creating || (listMode === 'category' && groups.length === 0)}
              className="rounded-lg bg-stone-900 px-4 py-2 text-sm font-semibold text-white transition hover:bg-stone-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {creating ? 'Creando...' : 'Crear lista'}
            </button>
          </div>

          {listMode === 'category' && groups.length > 0 && (
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-stone-700">
              <input
                type="checkbox"
                checked={preloadCategoryItems}
                onChange={(e) => setPreloadCategoryItems(e.target.checked)}
                className="h-4 w-4 rounded border-stone-300 text-emerald-700 focus:ring-emerald-600"
              />
              Precargar automáticamente este grupo (o sus subgrupos) como ítems
              iniciales de la lista
            </label>
          )}
        </form>
      </section>

      {/* Listas activas */}
      <section className="mt-8">
        <div className="flex items-center justify-between">
          <h2 className="font-serif text-xl font-bold text-stone-950">
            Listas activas ({activeLists.length})
          </h2>
        </div>

        {activeLists.length === 0 ? (
          <div className="mt-4 rounded-2xl border border-dashed border-stone-300 bg-stone-50/70 p-8 text-center">
            <p className="text-sm font-semibold text-stone-800">
              Todavía no tienes listas de compra activas.
            </p>
            <p className="mt-1 text-xs text-stone-500">
              Crea arriba tu primera lista general, por supermercado o por
              categoría para organizar subsecciones y comprar más rápido.
            </p>
          </div>
        ) : (
          <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {activeLists.map((list) => {
              const progressPct =
                list.totalItemsCount > 0
                  ? Math.round(
                      (list.checkedItemsCount / list.totalItemsCount) * 100,
                    )
                  : 0;

              return (
                <article
                  key={list.id}
                  className="flex flex-col justify-between rounded-2xl border border-stone-200 bg-white p-5 shadow-xs transition hover:border-stone-300"
                >
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${MODE_BADGES[list.listMode]}`}
                      >
                        {LIST_MODE_META[list.listMode].shortLabel}
                      </span>

                      {list.supermarket && (
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                            MARKET_BADGES[list.supermarket.slug.toLowerCase()] ??
                            'bg-stone-100 text-stone-800'
                          }`}
                        >
                          {list.supermarket.name}
                        </span>
                      )}

                      {list.category && (
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-stone-100 px-2.5 py-0.5 text-[11px] font-semibold text-stone-800">
                          <span
                            className="h-2 w-2 rounded-full"
                            style={{ backgroundColor: list.category.colorHex }}
                          />
                          {list.category.name}
                        </span>
                      )}

                      {list.memberCount > 1 && (
                        <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-800 ring-1 ring-indigo-600/20">
                          Compartida · {list.memberCount} miembros
                        </span>
                      )}

                      {!list.isOwner && (
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                            list.canEdit
                              ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-600/20'
                              : 'bg-stone-100 text-stone-600 ring-1 ring-stone-300/70'
                          }`}
                        >
                          {COLLABORATOR_ROLE_META[list.currentUserRole].shortLabel}
                        </span>
                      )}
                    </div>

                    <Link
                      href={`/listas/${list.id}?cp=${encodeURIComponent(postalCode)}`}
                      className="mt-3 block font-serif text-lg font-bold text-stone-950 hover:text-emerald-800"
                    >
                      {list.name}
                    </Link>

                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs text-stone-500">
                      <span>{list.pendingItemsCount} pendientes</span>
                      <span>·</span>
                      <span>{list.sectionCount} secciones</span>
                      <span>·</span>
                      <span>Act. {formatRelativeDate(list.updatedAt)}</span>
                    </div>

                    <div className="mt-3">
                      <div className="flex items-center justify-between text-[11px] text-stone-500">
                        <span>
                          Progreso ({list.checkedItemsCount}/
                          {list.totalItemsCount})
                        </span>
                        <span className="font-mono font-semibold text-stone-700">
                          {progressPct}%
                        </span>
                      </div>
                      <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-stone-100">
                        <div
                          className="h-full rounded-full bg-emerald-600 transition-all"
                          style={{ width: `${progressPct}%` }}
                        />
                      </div>
                    </div>
                  </div>

                  <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-stone-100 pt-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Link
                        href={`/listas/${list.id}?cp=${encodeURIComponent(postalCode)}`}
                        className="rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-stone-800"
                      >
                        Planificar
                      </Link>
                      <Link
                        href={`/listas/${list.id}/optimizar?cp=${encodeURIComponent(postalCode)}`}
                        className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-800 transition hover:bg-stone-50"
                      >
                        Optimizar
                      </Link>
                      <Link
                        href={`/listas/${list.id}?cp=${encodeURIComponent(postalCode)}&modo=supermercado`}
                        className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-900 transition hover:bg-emerald-100"
                      >
                        Modo Súper
                      </Link>
                    </div>

                    <div className="flex items-center gap-1">
                      {list.canEdit && (
                        <button
                          type="button"
                          disabled={busyId === list.id}
                          onClick={() => handleToggleArchive(list)}
                          className="rounded-lg px-2 py-1 text-[11px] font-semibold text-stone-500 hover:bg-stone-100 hover:text-stone-800 disabled:opacity-50"
                        >
                          Archivar
                        </button>
                      )}
                      {list.isOwner && (
                        <button
                          type="button"
                          disabled={busyId === list.id}
                          onClick={() => handleDeleteList(list)}
                          className="rounded-lg px-2 py-1 text-[11px] font-semibold text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                        >
                          Eliminar
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Listas archivadas (cuando el usuario activa el filtro) */}
      {showArchived && archivedLists.length > 0 && (
        <section className="mt-10 border-t border-stone-200 pt-6">
          <h2 className="font-serif text-lg font-bold text-stone-700">
            Listas archivadas ({archivedLists.length})
          </h2>
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {archivedLists.map((list) => (
              <article
                key={list.id}
                className="flex items-center justify-between gap-3 rounded-xl border border-stone-200 bg-stone-50 p-4"
              >
                <div className="min-w-0">
                  <Link
                    href={`/listas/${list.id}?cp=${encodeURIComponent(postalCode)}`}
                    className="truncate text-sm font-semibold text-stone-800 hover:underline"
                  >
                    {list.name}
                  </Link>
                  <p className="mt-0.5 text-xs text-stone-500">
                    {LIST_MODE_META[list.listMode].shortLabel} ·{' '}
                    {list.totalItemsCount} ítems
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {list.canEdit && (
                    <button
                      type="button"
                      disabled={busyId === list.id}
                      onClick={() => handleToggleArchive(list)}
                      className="rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-semibold text-stone-700 hover:bg-stone-100"
                    >
                      Restaurar
                    </button>
                  )}
                  {list.isOwner && (
                    <button
                      type="button"
                      disabled={busyId === list.id}
                      onClick={() => handleDeleteList(list)}
                      className="rounded-lg px-2 py-1 text-xs font-semibold text-rose-600 hover:bg-rose-100"
                    >
                      Eliminar
                    </button>
                  )}
                </div>
              </article>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
