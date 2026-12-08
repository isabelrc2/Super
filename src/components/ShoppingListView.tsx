'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import {
  COLLABORATOR_ROLE_META,
  computeListItemsExpenseBreakdown,
  type ShoppingListCollaborator,
} from '@/lib/list-collaboration-service';
import {
  formatUnitSuffix,
  LIST_MODE_META,
  type EnrichedShoppingListItem,
  type ShoppingListDetail,
  type ShoppingListSectionNode,
} from '@/lib/shopping-lists-service';
import type { SearchProductItem, SearchResponse } from '@/lib/search-service';
import type {
  ExpenseScope,
  QuantityUnit,
  ShoppingListMode,
  ShoppingListRole,
} from '@/lib/supabase';

export type ShoppingListViewMode = 'planning' | 'supermarket';

type Props = {
  initialDetail: ShoppingListDetail;
  initialViewMode?: ShoppingListViewMode;
};

type AddItemTab = 'group' | 'product' | 'label';
type SupermarketGroupingMode = 'store' | 'aisle';

type FlatSectionOption = {
  id: string;
  label: string;
  breadcrumb: string;
  depth: number;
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

function formatQuantityEs(quantity: number, unit: QuantityUnit): string {
  const num = new Intl.NumberFormat('es-ES', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(quantity);
  return `${num} ${unit}`;
}

function flattenSectionTree(
  nodes: ShoppingListSectionNode[],
): FlatSectionOption[] {
  const result: FlatSectionOption[] = [];
  function walk(list: ShoppingListSectionNode[]) {
    for (const node of list) {
      const prefix = node.depth > 0 ? `${'— '.repeat(node.depth)}` : '';
      result.push({
        id: node.id,
        label: `${prefix}${node.name}`,
        breadcrumb: node.breadcrumb,
        depth: node.depth,
      });
      if (node.children.length > 0) {
        walk(node.children);
      }
    }
  }
  walk(nodes);
  return result;
}

function resolvePersonalOwnerLabel(
  assignedUserId: string | null,
  collaborators: ShoppingListCollaborator[],
): string | null {
  if (!assignedUserId) {
    return null;
  }
  const found = collaborators.find((c) => c.userId === assignedUserId);
  if (found) {
    return found.isCurrentUser ? `${found.displayName} (tú)` : found.displayName;
  }
  return `Miembro #${assignedUserId.slice(0, 4)}`;
}

function PlanningItemRow({
  item,
  sectionOptions,
  supermarkets,
  collaborators,
  currentUserId,
  canEdit,
  busy,
  onToggleChecked,
  onPatchItem,
  onDeleteItem,
}: {
  item: EnrichedShoppingListItem;
  sectionOptions: FlatSectionOption[];
  supermarkets: Array<{ id: string; slug: string; name: string }>;
  collaborators: ShoppingListCollaborator[];
  currentUserId: string;
  canEdit: boolean;
  busy: boolean;
  onToggleChecked: (item: EnrichedShoppingListItem) => Promise<void>;
  onPatchItem: (
    itemId: string,
    patch: {
      quantity?: number;
      quantityUnit?: QuantityUnit;
      sectionId?: string | null;
      lockedSupermarketId?: string | null;
      expenseScope?: ExpenseScope;
      assignedToUserId?: string | null;
      notes?: string | null;
    },
  ) => Promise<void>;
  onDeleteItem: (itemId: string) => Promise<void>;
}) {
  const [editingDetails, setEditingDetails] = useState(false);
  const [qty, setQty] = useState(String(item.quantity));
  const [unit, setUnit] = useState<QuantityUnit>(item.quantityUnit);
  const [notes, setNotes] = useState(item.notes ?? '');

  const effectivePersonalUserId =
    item.expenseScope === 'personal'
      ? item.effectiveAssignedUserId ?? item.assignedToUserId ?? item.userId
      : null;
  const personalOwnerLabel = resolvePersonalOwnerLabel(
    effectivePersonalUserId,
    collaborators,
  );
  const scopeSelectValue =
    item.expenseScope === 'personal'
      ? `personal:${effectivePersonalUserId ?? currentUserId}`
      : 'shared';

  async function handleSaveInline(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsedQty = Number(qty);
    if (!Number.isFinite(parsedQty) || parsedQty <= 0) {
      return;
    }
    await onPatchItem(item.id, {
      quantity: parsedQty,
      quantityUnit: unit,
      notes: notes.trim() || null,
    });
    setEditingDetails(false);
  }

  return (
    <div
      className={`rounded-xl border p-3.5 transition ${
        item.isChecked
          ? 'border-stone-200 bg-stone-50/70 opacity-70'
          : 'border-stone-200 bg-white'
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <input
            type="checkbox"
            checked={item.isChecked}
            disabled={!canEdit}
            onChange={() => {
              if (canEdit) {
                void onToggleChecked(item);
              }
            }}
            aria-label={`Marcar ${item.displayName}`}
            className="mt-1 h-4 w-4 cursor-pointer rounded border-stone-300 text-emerald-700 focus:ring-emerald-600 disabled:cursor-not-allowed disabled:opacity-50"
          />

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              {item.kind === 'substitute_group' && (
                <span className="inline-flex items-center gap-1 rounded-full bg-violet-50 px-2 py-0.5 text-[10px] font-semibold text-violet-800 ring-1 ring-violet-600/20">
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{
                      backgroundColor: item.groupMeta?.colorHex ?? '#7c3aed',
                    }}
                  />
                  Grupo sustitutos
                </span>
              )}

              {item.kind === 'label' && (
                <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[10px] font-semibold text-stone-700">
                  Nota libre
                </span>
              )}

              {item.effectiveSupermarket && (
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                    MARKET_BADGES[
                      item.effectiveSupermarket.slug.toLowerCase()
                    ] ?? 'bg-stone-100 text-stone-800'
                  }`}
                >
                  {item.effectiveSupermarket.name}
                  {item.lockedSupermarketId ? ' · Fijo' : ''}
                </span>
              )}

              {canEdit ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    onPatchItem(
                      item.id,
                      item.expenseScope === 'shared'
                        ? {
                            expenseScope: 'personal',
                            assignedToUserId: currentUserId,
                          }
                        : {
                            expenseScope: 'shared',
                            assignedToUserId: null,
                          },
                    )
                  }
                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold transition ${
                    item.expenseScope === 'personal'
                      ? 'bg-amber-50 text-amber-800 ring-1 ring-amber-600/20 hover:bg-amber-100'
                      : 'bg-stone-100 text-stone-700 hover:bg-stone-200'
                  }`}
                  title="Cambiar entre gasto Común y Personal"
                >
                  {item.expenseScope === 'personal'
                    ? `Personal${personalOwnerLabel ? ` · ${personalOwnerLabel}` : ''}`
                    : 'Común'}
                </button>
              ) : (
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                    item.expenseScope === 'personal'
                      ? 'bg-amber-50 text-amber-800 ring-1 ring-amber-600/20'
                      : 'bg-stone-100 text-stone-700'
                  }`}
                >
                  {item.expenseScope === 'personal'
                    ? `Personal${personalOwnerLabel ? ` · ${personalOwnerLabel}` : ''}`
                    : 'Común'}
                </span>
              )}

              {!item.matchesTargetSupermarket && (
                <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-900">
                  Sin opción en súper objetivo
                </span>
              )}
            </div>

            <div className="mt-1 flex flex-wrap items-baseline gap-2">
              <p
                className={`text-sm font-semibold ${
                  item.isChecked
                    ? 'text-stone-500 line-through'
                    : 'text-stone-900'
                }`}
              >
                {item.displayName}
              </p>
              <span className="font-mono text-xs font-semibold text-stone-600">
                × {formatQuantityEs(item.quantity, item.quantityUnit)}
              </span>
              {item.customCategoryId && (
                <Link
                  href={`/grupos/${item.customCategoryId}`}
                  className="text-[11px] font-semibold text-emerald-700 hover:underline"
                >
                  Ver grupo →
                </Link>
              )}
            </div>

            {/* Resolución de sustituto o detalle de producto concreto */}
            {item.kind === 'substitute_group' && (
              <div className="mt-1 text-xs text-stone-600">
                {item.resolvedOffer ? (
                  <span>
                    Mejor apto:{' '}
                    <strong className="font-semibold text-stone-800">
                      {item.resolvedOffer.rawName}
                    </strong>{' '}
                    ({item.resolvedOffer.formattedFormat} ·{' '}
                    <span className="font-mono">
                      {formatUnitPriceEs(
                        item.resolvedOffer.currentUnitPrice,
                        item.resolvedOffer.unitType,
                      )}
                    </span>
                    ) ·{' '}
                    <span className="text-stone-500">
                      {item.eligibleSubstituteCount}/{item.totalSubstituteCount}{' '}
                      aptos
                    </span>
                  </span>
                ) : (
                  <span className="text-amber-800">
                    Sin candidatos elegibles en tu CP (
                    {item.totalSubstituteCount} en el grupo).
                  </span>
                )}
              </div>
            )}

            {item.kind === 'product' && item.resolvedOffer && (
              <div className="mt-0.5 text-xs text-stone-500">
                {item.resolvedOffer.formattedFormat} ·{' '}
                <span className="font-mono">
                  {formatUnitPriceEs(
                    item.resolvedOffer.currentUnitPrice,
                    item.resolvedOffer.unitType,
                  )}
                </span>
                {item.resolvedOffer.is30dLow && (
                  <span className="ml-1.5 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                    Mín. 30d
                  </span>
                )}
              </div>
            )}

            {item.notes && (
              <p className="mt-1 text-xs italic text-stone-500">
                Nota: {item.notes}
              </p>
            )}
          </div>
        </div>

        <div className="text-right font-mono text-xs tabular-nums">
          <div className="font-bold text-stone-900">
            {formatEuroEs(item.estimatedLineTotal)}
          </div>
          {item.estimatedPacks !== null && item.estimatedPacks > 1 && (
            <div className="text-[11px] text-stone-500">
              {item.estimatedPacks} envases
            </div>
          )}
        </div>
      </div>

      {/* Controles rápidos de sección, supermercado bloqueado, ámbito y edición */}
      {canEdit && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-stone-100 pt-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Sección del ítem"
              value={item.sectionId ?? ''}
              disabled={busy}
              onChange={(e) =>
                onPatchItem(item.id, { sectionId: e.target.value || null })
              }
              className="rounded-lg border border-stone-200 bg-stone-50 px-2 py-1 text-xs text-stone-700 outline-none focus:border-stone-900"
            >
              <option value="">Sin sección</option>
              {sectionOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>

            <select
              aria-label="Bloquear supermercado"
              value={item.lockedSupermarketId ?? ''}
              disabled={busy}
              onChange={(e) =>
                onPatchItem(item.id, {
                  lockedSupermarketId: e.target.value || null,
                })
              }
              className="rounded-lg border border-stone-200 bg-stone-50 px-2 py-1 text-xs text-stone-700 outline-none focus:border-stone-900"
            >
              <option value="">Súper automático</option>
              {supermarkets.map((m) => (
                <option key={m.id} value={m.id}>
                  Fijar: {m.name}
                </option>
              ))}
            </select>

            <select
              aria-label="Ámbito y persona del gasto"
              value={scopeSelectValue}
              disabled={busy}
              onChange={(e) => {
                const raw = e.target.value;
                if (raw === 'shared') {
                  void onPatchItem(item.id, {
                    expenseScope: 'shared',
                    assignedToUserId: null,
                  });
                } else if (raw.startsWith('personal:')) {
                  void onPatchItem(item.id, {
                    expenseScope: 'personal',
                    assignedToUserId: raw.slice('personal:'.length),
                  });
                }
              }}
              className="rounded-lg border border-stone-200 bg-stone-50 px-2 py-1 text-xs text-stone-700 outline-none focus:border-stone-900"
            >
              <option value="shared">Gasto: Común</option>
              {collaborators.map((member) => (
                <option key={member.userId} value={`personal:${member.userId}`}>
                  Personal · {member.displayName}
                  {member.isCurrentUser ? ' (tú)' : ''}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => setEditingDetails((prev) => !prev)}
              className="rounded-lg px-2 py-1 font-semibold text-stone-600 hover:bg-stone-100"
            >
              {editingDetails ? 'Cerrar' : 'Cantidad / Nota'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => onDeleteItem(item.id)}
              className="rounded-lg px-2 py-1 font-semibold text-rose-600 hover:bg-rose-50"
            >
              Quitar
            </button>
          </div>
        </div>
      )}

      {canEdit && editingDetails && (
        <form
          onSubmit={handleSaveInline}
          className="mt-2.5 grid gap-2 rounded-lg bg-stone-50 p-2.5 sm:grid-cols-[100px_90px_1fr_auto]"
        >
          <input
            type="number"
            step="0.1"
            min="0.01"
            value={qty}
            onChange={(e) => setQty(e.target.value)}
            className="rounded-lg border border-stone-300 bg-white px-2 py-1.5 text-xs text-stone-900"
          />
          <select
            value={unit}
            onChange={(e) => setUnit(e.target.value as QuantityUnit)}
            className="rounded-lg border border-stone-300 bg-white px-2 py-1.5 text-xs text-stone-900"
          >
            <option value="ud">ud</option>
            <option value="kg">kg</option>
            <option value="l">l</option>
          </select>
          <input
            type="text"
            maxLength={240}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Nota opcional (ej. maduros, sin lactosa...)"
            className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs text-stone-900"
          />
          <button
            type="submit"
            disabled={busy}
            className="rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-stone-800"
          >
            Guardar
          </button>
        </form>
      )}
    </div>
  );
}

function SupermarketChecklistRow({
  item,
  collaborators,
  canEdit,
  onToggleChecked,
}: {
  item: EnrichedShoppingListItem;
  collaborators: ShoppingListCollaborator[];
  canEdit: boolean;
  onToggleChecked: (item: EnrichedShoppingListItem) => Promise<void>;
}) {
  const [showAlternatives, setShowAlternatives] = useState(false);

  const primaryTitle =
    item.kind === 'substitute_group' && item.resolvedOffer
      ? item.resolvedOffer.rawName
      : item.displayName;
  const personalOwnerLabel =
    item.expenseScope === 'personal'
      ? resolvePersonalOwnerLabel(
          item.effectiveAssignedUserId ?? item.assignedToUserId ?? item.userId,
          collaborators,
        )
      : null;

  return (
    <div
      className={`rounded-xl border transition ${
        item.isChecked
          ? 'border-stone-200 bg-stone-50 opacity-70'
          : 'border-stone-200 bg-white shadow-2xs'
      }`}
    >
      <div
        role={canEdit ? 'button' : undefined}
        tabIndex={canEdit ? 0 : undefined}
        onClick={() => {
          if (canEdit) {
            void onToggleChecked(item);
          }
        }}
        onKeyDown={(e) => {
          if (canEdit && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            void onToggleChecked(item);
          }
        }}
        className={`flex items-start justify-between gap-3 p-4 select-none ${
          canEdit ? 'cursor-pointer' : 'cursor-default'
        }`}
      >
        <div className="flex min-w-0 flex-1 items-start gap-3.5">
          <span
            aria-hidden="true"
            className={`mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border-2 text-xs font-bold transition ${
              item.isChecked
                ? 'border-emerald-600 bg-emerald-600 text-white'
                : 'border-stone-300 bg-white text-transparent'
            }`}
          >
            ✓
          </span>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              {item.sectionBreadcrumb && (
                <span className="rounded bg-stone-100 px-2 py-0.5 text-[11px] font-semibold text-stone-600">
                  {item.sectionBreadcrumb}
                </span>
              )}
              <span className="rounded bg-stone-900 px-2 py-0.5 font-mono text-[11px] font-bold text-white">
                {formatQuantityEs(item.quantity, item.quantityUnit)}
              </span>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                  item.expenseScope === 'personal'
                    ? 'bg-amber-50 text-amber-800'
                    : 'bg-stone-100 text-stone-600'
                }`}
              >
                {item.expenseScope === 'personal'
                  ? `Personal${personalOwnerLabel ? ` · ${personalOwnerLabel}` : ''}`
                  : 'Común'}
              </span>
            </div>

            <p
              className={`mt-1.5 text-base font-bold leading-snug ${
                item.isChecked
                  ? 'text-stone-500 line-through'
                  : 'text-stone-950'
              }`}
            >
              {primaryTitle}
            </p>

            {item.kind === 'substitute_group' && (
              <p className="mt-0.5 text-xs text-stone-600">
                Sustituto de{' '}
                <span className="font-semibold text-stone-800">
                  {item.displayName}
                </span>
                {item.resolvedOffer
                  ? ` · ${item.resolvedOffer.formattedFormat} · ${formatEuroEs(item.resolvedOffer.currentPrice)}/env.`
                  : ' · Sin oferta en CP'}
              </p>
            )}

            {item.kind === 'product' && item.resolvedOffer && (
              <p className="mt-0.5 text-xs text-stone-500">
                {item.resolvedOffer.formattedFormat} ·{' '}
                {formatEuroEs(item.resolvedOffer.currentPrice)}/env. (
                {formatUnitPriceEs(
                  item.resolvedOffer.currentUnitPrice,
                  item.resolvedOffer.unitType,
                )}
                )
              </p>
            )}

            {item.notes && (
              <p className="mt-1 text-xs font-medium text-emerald-800">
                Nota: {item.notes}
              </p>
            )}
          </div>
        </div>

        <div className="shrink-0 text-right font-mono text-sm font-bold tabular-nums text-stone-900">
          {formatEuroEs(item.estimatedLineTotal)}
        </div>
      </div>

      {item.kind === 'substitute_group' && item.alternativeOffers.length > 0 && (
        <div className="border-t border-stone-100 px-4 py-2">
          <button
            type="button"
            onClick={() => setShowAlternatives((prev) => !prev)}
            className="text-xs font-semibold text-emerald-800 hover:underline"
          >
            {showAlternatives
              ? 'Ocultar alternativas'
              : `¿Sin stock? Ver ${item.alternativeOffers.length} sustituto(s) aptos`}
          </button>

          {showAlternatives && (
            <ul className="mt-2 space-y-1.5 pb-1 text-xs text-stone-700">
              {item.alternativeOffers.map((alt) => (
                <li
                  key={alt.productId}
                  className="flex items-center justify-between gap-2 rounded-lg bg-stone-50 px-2.5 py-1.5"
                >
                  <span className="min-w-0 truncate">
                    <span className="font-semibold">{alt.supermarket.name}</span>{' '}
                    · {alt.rawName} ({alt.formattedFormat})
                  </span>
                  <span className="shrink-0 font-mono font-semibold text-stone-900">
                    {formatEuroEs(alt.currentPrice)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export default function ShoppingListView({
  initialDetail,
  initialViewMode = 'planning',
}: Props) {
  const router = useRouter();
  const [detail, setDetail] = useState<ShoppingListDetail>(initialDetail);
  const [viewMode, setViewMode] =
    useState<ShoppingListViewMode>(initialViewMode);
  const [supermarketGrouping, setSupermarketGrouping] =
    useState<SupermarketGroupingMode>('store');
  const [showCheckedDrawer, setShowCheckedDrawer] = useState(false);

  // Edición de cabecera de lista
  const [editingListMeta, setEditingListMeta] = useState(false);
  const [editName, setEditName] = useState(initialDetail.list.name);
  const [editMode, setEditMode] = useState<ShoppingListMode>(
    initialDetail.list.list_mode,
  );
  const [editSupermarketId, setEditSupermarketId] = useState(
    initialDetail.list.supermarket_id ??
      initialDetail.availableSupermarkets[0]?.id ??
      '',
  );
  const [editCategoryId, setEditCategoryId] = useState(
    initialDetail.list.custom_category_id ??
      initialDetail.availableGroups[0]?.id ??
      '',
  );

  // Creación de secciones y subsecciones
  const [newSectionName, setNewSectionName] = useState('');
  const [newSectionParentId, setNewSectionParentId] = useState('');
  const [inlineSubParentId, setInlineSubParentId] = useState<string | null>(
    null,
  );
  const [inlineSubName, setInlineSubName] = useState('');
  const [renamingSectionId, setRenamingSectionId] = useState<string | null>(
    null,
  );
  const [renameSectionValue, setRenameSectionValue] = useState('');

  // Panel colaborativo de miembros del hogar
  const [showCollaboratorsPanel, setShowCollaboratorsPanel] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'editor' | 'viewer'>('editor');

  // Panel de añadir ítems duales
  const [addTab, setAddTab] = useState<AddItemTab>(
    initialDetail.availableGroups.length > 0 ? 'group' : 'product',
  );
  const [targetSectionId, setTargetSectionId] = useState('');
  const [itemQty, setItemQty] = useState('1');
  const [itemUnit, setItemUnit] = useState<QuantityUnit>('ud');
  const [itemScope, setItemScope] = useState<ExpenseScope>('shared');
  const [itemAssignedUserId, setItemAssignedUserId] = useState(
    initialDetail.currentUserId,
  );
  const [itemLockedMarketId, setItemLockedMarketId] = useState('');
  const [itemNotes, setItemNotes] = useState('');
  const [selectedGroupId, setSelectedGroupId] = useState(
    initialDetail.availableGroups[0]?.id ?? '',
  );
  const [freeLabel, setFreeLabel] = useState('');

  // Buscador de producto concreto
  const [searchQuery, setSearchQuery] = useState('');
  const [searchMarketSlug, setSearchMarketSlug] = useState(
    initialDetail.targetSupermarket?.slug ?? '',
  );
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<SearchProductItem[]>([]);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const listId = detail.list.id;
  const postalCode = detail.postalCode;
  const sectionOptions = flattenSectionTree(detail.sectionTree);
  const liveExpenseBreakdown = computeListItemsExpenseBreakdown(
    detail.items,
    detail.collaborators,
  );

  async function reloadDetail() {
    const res = await fetch(
      `/api/lists/${listId}?cp=${encodeURIComponent(postalCode)}`,
      { cache: 'no-store' },
    );
    if (!res.ok) {
      return;
    }
    const fresh = (await res.json()) as ShoppingListDetail;
    setDetail(fresh);
  }

  async function handleInviteMember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleaned = inviteEmail.trim().toLowerCase();
    if (!cleaned) {
      setError('Introduce el correo electrónico de la persona a invitar.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/lists/${listId}/members`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: cleaned, role: inviteRole }),
      });
      const json = (await response.json()) as {
        error?: string;
        member?: ShoppingListCollaborator;
      };
      if (!response.ok) {
        throw new Error(json.error ?? 'No se pudo invitar al miembro.');
      }
      setInviteEmail('');
      await reloadDetail();
      setNotice(
        `${json.member?.displayName ?? cleaned} añadido como ${COLLABORATOR_ROLE_META[inviteRole].shortLabel}.`,
      );
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'No se pudo invitar al miembro.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleUpdateMemberRole(
    memberUserId: string,
    role: ShoppingListRole,
  ) {
    if (role !== 'editor' && role !== 'viewer') {
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/lists/${listId}/members`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: memberUserId, role }),
      });
      const json = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(json.error ?? 'No se pudo actualizar el rol.');
      }
      await reloadDetail();
      setNotice('Rol del miembro actualizado.');
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'No se pudo actualizar el rol.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveOrLeaveMember(member: ShoppingListCollaborator) {
    const confirmMsg = member.isCurrentUser
      ? `¿Salir de la lista compartida "${detail.list.name}"? Dejarás de verla hasta que vuelvan a invitarte.`
      : `¿Quitar a "${member.displayName}" de esta lista?`;
    if (!window.confirm(confirmMsg)) {
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(
        `/api/lists/${listId}/members?userId=${encodeURIComponent(member.userId)}`,
        { method: 'DELETE' },
      );
      const json = (await response.json()) as {
        error?: string;
        leftList?: boolean;
      };
      if (!response.ok) {
        throw new Error(json.error ?? 'No se pudo actualizar los miembros.');
      }
      if (json.leftList) {
        router.push('/listas');
        router.refresh();
        return;
      }
      await reloadDetail();
      setNotice(`${member.displayName} eliminado de la lista.`);
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudo actualizar los miembros.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveListMeta(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/lists/${listId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: editName.trim(),
          listMode: editMode,
          supermarketId: editMode === 'supermarket' ? editSupermarketId : null,
          customCategoryId: editMode === 'category' ? editCategoryId : null,
        }),
      });
      const json = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(json.error ?? 'No se pudo actualizar la lista.');
      }
      await reloadDetail();
      setEditingListMeta(false);
      setNotice('Configuración de la lista actualizada.');
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'No se pudo actualizar la lista.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteList() {
    if (
      !window.confirm(
        `¿Eliminar definitivamente la lista "${detail.list.name}" y todos sus ítems?`,
      )
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/lists/${listId}`, {
        method: 'DELETE',
      });
      const json = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(json.error ?? 'No se pudo eliminar la lista.');
      }
      router.push('/listas');
      router.refresh();
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'No se pudo eliminar la lista.',
      );
      setBusy(false);
    }
  }

  async function handleCreateSection(
    name: string,
    parentSectionId: string | null,
  ) {
    if (!name.trim()) {
      setError('Escribe un nombre para la sección.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const siblings = detail.sections.filter(
        (s) => (s.parent_section_id ?? null) === (parentSectionId ?? null),
      );
      const nextSortOrder =
        siblings.length > 0
          ? Math.max(...siblings.map((s) => s.sort_order)) + 1
          : 0;

      const response = await fetch(`/api/lists/${listId}/sections`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          parentSectionId: parentSectionId || null,
          sortOrder: nextSortOrder,
        }),
      });
      const json = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(json.error ?? 'No se pudo crear la sección.');
      }
      setNewSectionName('');
      setNewSectionParentId('');
      setInlineSubParentId(null);
      setInlineSubName('');
      await reloadDetail();
      setNotice('Sección creada correctamente.');
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'No se pudo crear la sección.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handlePatchSection(
    sectionId: string,
    patch: {
      name?: string;
      parentSectionId?: string | null;
      sortOrder?: number;
    },
  ) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/lists/${listId}/sections`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sectionId, ...patch }),
      });
      const json = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(json.error ?? 'No se pudo actualizar la sección.');
      }
      setRenamingSectionId(null);
      await reloadDetail();
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudo actualizar la sección.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteSection(section: ShoppingListSectionNode) {
    if (
      !window.confirm(
        `¿Eliminar la sección "${section.name}"? Sus subsecciones también se eliminarán y los ítems pasarán a "Sin sección".`,
      )
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(
        `/api/lists/${listId}/sections?sectionId=${encodeURIComponent(section.id)}`,
        { method: 'DELETE' },
      );
      const json = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(json.error ?? 'No se pudo eliminar la sección.');
      }
      await reloadDetail();
      setNotice(`Sección "${section.name}" eliminada.`);
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'No se pudo eliminar la sección.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleAddItemPayload(payload: {
    supermarketProductId?: string | null;
    customCategoryId?: string | null;
    customLabel?: string | null;
  }) {
    const parsedQty = Number(itemQty);
    if (!Number.isFinite(parsedQty) || parsedQty <= 0) {
      setError('Introduce una cantidad mayor que 0.');
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/lists/${listId}/items`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...payload,
          sectionId: targetSectionId || null,
          quantity: parsedQty,
          quantityUnit: itemUnit,
          expenseScope: itemScope,
          assignedToUserId:
            itemScope === 'personal'
              ? itemAssignedUserId || detail.currentUserId
              : null,
          lockedSupermarketId: itemLockedMarketId || null,
          notes: itemNotes.trim() || null,
        }),
      });
      const json = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(json.error ?? 'No se pudo añadir el ítem.');
      }
      setItemQty('1');
      setItemNotes('');
      setFreeLabel('');
      await reloadDetail();
      setNotice('Ítem añadido a la lista.');
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'No se pudo añadir el ítem.',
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
      const filtered = searchMarketSlug
        ? json.results.filter(
            (r) =>
              r.supermarket.slug.toLowerCase() ===
              searchMarketSlug.toLowerCase(),
          )
        : json.results;
      setSearchResults(filtered.slice(0, 15));
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'Error buscando en el catálogo.',
      );
    } finally {
      setSearching(false);
    }
  }

  async function handleToggleChecked(item: EnrichedShoppingListItem) {
    const nextChecked = !item.isChecked;
    const prevDetail = detail;

    // Actualización optimista inmediata para el Modo Supermercado
    setDetail((current) => {
      const toggleInList = (arr: EnrichedShoppingListItem[]) =>
        arr.map((i) =>
          i.id === item.id ? { ...i, isChecked: nextChecked } : i,
        );
      const toggleInTree = (
        nodes: ShoppingListSectionNode[],
      ): ShoppingListSectionNode[] =>
        nodes.map((n) => ({
          ...n,
          items: toggleInList(n.items),
          children: toggleInTree(n.children),
        }));

      const nextItems = toggleInList(current.items);
      return {
        ...current,
        items: nextItems,
        unsectionedItems: toggleInList(current.unsectionedItems),
        sectionTree: toggleInTree(current.sectionTree),
      };
    });

    try {
      const response = await fetch(`/api/lists/${listId}/items`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ itemId: item.id, isChecked: nextChecked }),
      });
      if (!response.ok) {
        const json = (await response.json()) as { error?: string };
        throw new Error(json.error ?? 'No se pudo actualizar el ítem.');
      }
      await reloadDetail();
    } catch (err: unknown) {
      setDetail(prevDetail);
      setError(
        err instanceof Error ? err.message : 'No se pudo actualizar el ítem.',
      );
    }
  }

  async function handlePatchItem(
    itemId: string,
    patch: {
      quantity?: number;
      quantityUnit?: QuantityUnit;
      sectionId?: string | null;
      lockedSupermarketId?: string | null;
      expenseScope?: ExpenseScope;
      assignedToUserId?: string | null;
      notes?: string | null;
    },
  ) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/lists/${listId}/items`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ itemId, ...patch }),
      });
      const json = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(json.error ?? 'No se pudo actualizar el ítem.');
      }
      await reloadDetail();
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'No se pudo actualizar el ítem.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteItem(itemId: string) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/lists/${listId}/items?itemId=${encodeURIComponent(itemId)}`,
        { method: 'DELETE' },
      );
      const json = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(json.error ?? 'No se pudo eliminar el ítem.');
      }
      await reloadDetail();
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'No se pudo eliminar el ítem.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleResetChecked() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/lists/${listId}/items`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resetChecked: true }),
      });
      const json = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(
          json.error ?? 'No se pudieron desmarcar los ítems completados.',
        );
      }
      await reloadDetail();
      setNotice('Todos los ítems han vuelto a estado pendiente.');
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudieron desmarcar los ítems completados.',
      );
    } finally {
      setBusy(false);
    }
  }

  function renderPlanningSectionNode(
    node: ShoppingListSectionNode,
    siblings: ShoppingListSectionNode[],
    index: number,
  ) {
    const canMoveUp = index > 0;
    const canMoveDown = index < siblings.length - 1;

    return (
      <div
        key={node.id}
        className={`rounded-2xl border border-stone-200 bg-white ${
          node.depth > 0 ? 'ml-4 border-l-4 border-l-emerald-500/50 sm:ml-6' : ''
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 bg-stone-50/70 px-4 py-3">
          <div className="min-w-0 flex-1">
            {renamingSectionId === node.id ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handlePatchSection(node.id, {
                    name: renameSectionValue.trim(),
                  });
                }}
                className="flex items-center gap-2"
              >
                <input
                  type="text"
                  value={renameSectionValue}
                  onChange={(e) => setRenameSectionValue(e.target.value)}
                  maxLength={100}
                  className="rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-sm font-semibold text-stone-900"
                />
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-lg bg-stone-900 px-2.5 py-1 text-xs font-semibold text-white"
                >
                  Guardar
                </button>
                <button
                  type="button"
                  onClick={() => setRenamingSectionId(null)}
                  className="rounded-lg px-2 py-1 text-xs text-stone-600 hover:bg-stone-200"
                >
                  Cancelar
                </button>
              </form>
            ) : (
              <div>
                {node.depth > 0 && (
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-stone-400">
                    {node.breadcrumb}
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-serif text-base font-bold text-stone-950">
                    {node.name}
                  </h3>
                  <span className="rounded-full bg-stone-200/70 px-2 py-0.5 font-mono text-[11px] font-semibold text-stone-700">
                    {node.totalItemsCount - node.checkedItemsCount}/
                    {node.totalItemsCount}
                  </span>
                  {node.estimatedSubtotal > 0 && (
                    <span className="font-mono text-xs font-semibold text-emerald-800">
                      {formatEuroEs(node.estimatedSubtotal)}
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>

          {detail.canEdit && (
            <div className="flex flex-wrap items-center gap-1 text-xs">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setInlineSubParentId(
                    inlineSubParentId === node.id ? null : node.id,
                  );
                  setInlineSubName('');
                }}
                className="rounded-lg border border-stone-200 bg-white px-2.5 py-1 font-semibold text-stone-700 hover:bg-stone-100"
              >
                + Subsección
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setRenamingSectionId(node.id);
                  setRenameSectionValue(node.name);
                }}
                className="rounded-lg px-2 py-1 font-semibold text-stone-600 hover:bg-stone-200/70"
              >
                Renombrar
              </button>
              {canMoveUp && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    handlePatchSection(node.id, {
                      sortOrder: siblings[index - 1].sortOrder - 1,
                    })
                  }
                  aria-label={`Subir ${node.name}`}
                  className="rounded-lg px-2 py-1 font-bold text-stone-600 hover:bg-stone-200/70"
                >
                  ↑
                </button>
              )}
              {canMoveDown && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    handlePatchSection(node.id, {
                      sortOrder: siblings[index + 1].sortOrder + 1,
                    })
                  }
                  aria-label={`Bajar ${node.name}`}
                  className="rounded-lg px-2 py-1 font-bold text-stone-600 hover:bg-stone-200/70"
                >
                  ↓
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => handleDeleteSection(node)}
                className="rounded-lg px-2 py-1 font-semibold text-rose-600 hover:bg-rose-50"
              >
                Eliminar
              </button>
            </div>
          )}
        </div>

        {inlineSubParentId === node.id && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleCreateSection(inlineSubName, node.id);
            }}
            className="flex flex-wrap items-center gap-2 border-b border-stone-100 bg-emerald-50/40 px-4 py-2.5"
          >
            <input
              type="text"
              value={inlineSubName}
              onChange={(e) => setInlineSubName(e.target.value)}
              placeholder={`Nueva subsección dentro de ${node.name}...`}
              maxLength={100}
              className="min-w-[200px] flex-1 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs text-stone-900 outline-none focus:border-stone-900"
            />
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-stone-800"
            >
              Crear subsección
            </button>
            <button
              type="button"
              onClick={() => setInlineSubParentId(null)}
              className="rounded-lg px-2 py-1.5 text-xs text-stone-600 hover:bg-stone-200"
            >
              Cancelar
            </button>
          </form>
        )}

        <div className="space-y-3 p-4">
          {node.items.length === 0 && node.children.length === 0 ? (
            <p className="text-xs italic text-stone-400">
              Sección vacía. Añade ítems arriba o mueve productos aquí.
            </p>
          ) : (
            <>
              {node.items.map((item) => (
                <PlanningItemRow
                  key={item.id}
                  item={item}
                  sectionOptions={sectionOptions}
                  supermarkets={detail.availableSupermarkets}
                  collaborators={detail.collaborators}
                  currentUserId={detail.currentUserId}
                  canEdit={detail.canEdit}
                  busy={busy}
                  onToggleChecked={handleToggleChecked}
                  onPatchItem={handlePatchItem}
                  onDeleteItem={handleDeleteItem}
                />
              ))}

              {node.children.length > 0 && (
                <div className="space-y-3 pt-1">
                  {node.children.map((child, childIdx) =>
                    renderPlanningSectionNode(child, node.children, childIdx),
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    );
  }

  function renderSupermarketAisleSections(nodes: ShoppingListSectionNode[]) {
    return nodes.map((node) => {
      const pendingDirect = node.items.filter((i) => !i.isChecked);
      const hasPendingInSubtree = node.totalItemsCount - node.checkedItemsCount > 0;
      if (!hasPendingInSubtree) {
        return null;
      }

      return (
        <div
          key={node.id}
          className={`space-y-2.5 ${node.depth > 0 ? 'ml-3 sm:ml-5' : ''}`}
        >
          <div className="flex items-center justify-between border-b border-stone-200 pb-1.5">
            <h3 className="font-serif text-base font-bold text-stone-900">
              {node.breadcrumb}
            </h3>
            <span className="font-mono text-xs font-semibold text-stone-600">
              {formatEuroEs(node.estimatedSubtotal)}
            </span>
          </div>
          {pendingDirect.map((item) => (
            <SupermarketChecklistRow
              key={item.id}
              item={item}
              collaborators={detail.collaborators}
              canEdit={detail.canEdit}
              onToggleChecked={handleToggleChecked}
            />
          ))}
          {node.children.length > 0 &&
            renderSupermarketAisleSections(node.children)}
        </div>
      );
    });
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
      {/* Cabecera y conmutador Planificación / Supermercado */}
      <header className="border-b border-stone-200 pb-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link
            href={`/listas?cp=${encodeURIComponent(postalCode)}`}
            className="text-xs font-semibold text-stone-500 hover:text-stone-900"
          >
            ← Volver a Mis Listas
          </Link>

          {/* Conmutador 1-clic Modo Planificación <-> Modo Supermercado */}
          <div
            role="tablist"
            aria-label="Modo de vista de la lista"
            className="inline-flex rounded-xl border border-stone-200 bg-stone-100 p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'planning'}
              onClick={() => setViewMode('planning')}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-bold transition ${
                viewMode === 'planning'
                  ? 'bg-stone-900 text-white shadow-xs'
                  : 'text-stone-600 hover:text-stone-950'
              }`}
            >
              Modo Planificación
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'supermarket'}
              onClick={() => setViewMode('supermarket')}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-bold transition ${
                viewMode === 'supermarket'
                  ? 'bg-emerald-700 text-white shadow-xs'
                  : 'text-stone-600 hover:text-stone-950'
              }`}
            >
              Modo Supermercado
            </button>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-stone-100 px-2.5 py-0.5 text-[11px] font-semibold text-stone-700">
                {LIST_MODE_META[detail.list.list_mode].label}
              </span>
              {detail.targetSupermarket && (
                <span
                  className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                    MARKET_BADGES[
                      detail.targetSupermarket.slug.toLowerCase()
                    ] ?? 'bg-stone-100 text-stone-800'
                  }`}
                >
                  {detail.targetSupermarket.name}
                </span>
              )}
              {detail.targetCategory && (
                <Link
                  href={`/grupos/${detail.targetCategory.id}`}
                  className="inline-flex items-center gap-1.5 rounded-full bg-violet-50 px-2.5 py-0.5 text-[11px] font-semibold text-violet-900 hover:bg-violet-100"
                >
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: detail.targetCategory.colorHex }}
                  />
                  {detail.targetCategory.name}
                </Link>
              )}
              <span className="font-mono text-xs text-stone-500">
                CP {postalCode}
              </span>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                  detail.isOwner
                    ? 'bg-stone-900 text-white'
                    : detail.canEdit
                      ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-600/20'
                      : 'bg-amber-50 text-amber-900 ring-1 ring-amber-600/20'
                }`}
              >
                {COLLABORATOR_ROLE_META[detail.currentUserRole].shortLabel}
              </span>
            </div>

            <h1 className="mt-2 font-serif text-3xl font-bold tracking-tight text-stone-950">
              {detail.list.name}
            </h1>
          </div>

          {viewMode === 'planning' && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setShowCollaboratorsPanel((prev) => !prev)}
                className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                  showCollaboratorsPanel
                    ? 'border-indigo-600 bg-indigo-50 text-indigo-900'
                    : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-50'
                }`}
              >
                <span className="flex -space-x-1.5">
                  {detail.collaborators.slice(0, 3).map((m) => (
                    <span
                      key={m.userId}
                      className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-stone-900 text-[9px] font-bold text-white ring-2 ring-white"
                    >
                      {m.initials}
                    </span>
                  ))}
                </span>
                <span>
                  Hogar / Compartir ({detail.collaborators.length})
                </span>
              </button>
              <Link
                href={`/listas/${listId}/optimizar?cp=${encodeURIComponent(postalCode)}`}
                className="rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-800"
              >
                Optimizar cesta
              </Link>
              {detail.canEdit && (
                <button
                  type="button"
                  onClick={() => setEditingListMeta((prev) => !prev)}
                  className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                >
                  {editingListMeta ? 'Cerrar ajustes' : 'Editar lista'}
                </button>
              )}
              {detail.isOwner && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleDeleteList}
                  className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                >
                  Eliminar
                </button>
              )}
            </div>
          )}
        </div>

        {/* Panel desplegable de Colaboradores del Hogar */}
        {showCollaboratorsPanel && (
          <section className="mt-4 rounded-2xl border border-indigo-200 bg-indigo-50/40 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-serif text-base font-bold text-stone-950">
                  Miembros del Hogar ({detail.collaborators.length})
                </h2>
                <p className="text-xs text-stone-600">
                  Comparte esta lista con tu pareja, familia o piso compartido.
                  Los gastos comunes se dividen entre los miembros y los
                  personales se suman a cada persona.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCollaboratorsPanel(false)}
                className="rounded-lg px-2 py-1 text-xs font-semibold text-stone-600 hover:bg-stone-200/70"
              >
                Cerrar
              </button>
            </div>

            <div className="mt-3 space-y-2">
              {detail.collaborators.map((member) => (
                <div
                  key={member.userId}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-stone-200 bg-white px-3.5 py-2.5"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-stone-900 text-xs font-bold text-white">
                      {member.initials}
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-semibold text-stone-900">
                          {member.displayName}
                        </span>
                        {member.isCurrentUser && (
                          <span className="rounded bg-stone-100 px-1.5 py-0.5 text-[10px] font-semibold text-stone-600">
                            Tú
                          </span>
                        )}
                      </div>
                      {member.email && (
                        <p className="truncate text-xs text-stone-500">
                          {member.email}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {member.isOwner ? (
                      <span className="rounded-full bg-stone-900 px-2.5 py-0.5 text-[11px] font-semibold text-white">
                        Propietario
                      </span>
                    ) : detail.isOwner ? (
                      <>
                        <select
                          aria-label={`Rol de ${member.displayName}`}
                          value={member.role}
                          disabled={busy}
                          onChange={(e) =>
                            void handleUpdateMemberRole(
                              member.userId,
                              e.target.value as ShoppingListRole,
                            )
                          }
                          className="rounded-lg border border-stone-300 bg-stone-50 px-2.5 py-1 text-xs font-semibold text-stone-800"
                        >
                          <option value="editor">Editor</option>
                          <option value="viewer">Solo lectura</option>
                        </select>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleRemoveOrLeaveMember(member)}
                          className="rounded-lg px-2.5 py-1 text-xs font-semibold text-rose-600 hover:bg-rose-50"
                        >
                          Quitar
                        </button>
                      </>
                    ) : (
                      <>
                        <span className="rounded-full bg-stone-100 px-2.5 py-0.5 text-[11px] font-semibold text-stone-700">
                          {COLLABORATOR_ROLE_META[member.role].shortLabel}
                        </span>
                        {member.isCurrentUser && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void handleRemoveOrLeaveMember(member)
                            }
                            className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                          >
                            Salir de la lista
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {detail.isOwner && (
              <form
                onSubmit={handleInviteMember}
                className="mt-4 grid gap-2.5 border-t border-indigo-200/70 pt-3.5 sm:grid-cols-[1fr_160px_auto] sm:items-end"
              >
                <div>
                  <label
                    htmlFor="invite-member-email"
                    className="block text-[10px] font-semibold uppercase tracking-wider text-stone-600"
                  >
                    Invitar por correo electrónico (cuenta registrada)
                  </label>
                  <input
                    id="invite-member-email"
                    type="email"
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    placeholder="pareja@ejemplo.com"
                    className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm text-stone-900 outline-none focus:border-stone-900"
                  />
                </div>
                <div>
                  <label
                    htmlFor="invite-member-role"
                    className="block text-[10px] font-semibold uppercase tracking-wider text-stone-600"
                  >
                    Permiso
                  </label>
                  <select
                    id="invite-member-role"
                    value={inviteRole}
                    onChange={(e) =>
                      setInviteRole(e.target.value as 'editor' | 'viewer')
                    }
                    className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-sm text-stone-900"
                  >
                    <option value="editor">Editor (puede modificar)</option>
                    <option value="viewer">Solo lectura</option>
                  </select>
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-lg bg-stone-900 px-4 py-1.5 text-sm font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
                >
                  + Invitar
                </button>
              </form>
            )}
          </section>
        )}

        {/* Ajustes editables de la lista */}
        {editingListMeta && viewMode === 'planning' && (
          <form
            onSubmit={handleSaveListMeta}
            className="mt-4 grid gap-3 rounded-xl border border-stone-200 bg-stone-50 p-4 sm:grid-cols-[1fr_180px_200px_auto] sm:items-end"
          >
            <div>
              <label className="block text-[10px] font-semibold uppercase tracking-wider text-stone-500">
                Nombre
              </label>
              <input
                type="text"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                maxLength={120}
                className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm text-stone-900"
              />
            </div>

            <div>
              <label className="block text-[10px] font-semibold uppercase tracking-wider text-stone-500">
                Modo
              </label>
              <select
                value={editMode}
                onChange={(e) => setEditMode(e.target.value as ShoppingListMode)}
                className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-sm text-stone-900"
              >
                <option value="general">General</option>
                <option value="supermarket">Supermercado</option>
                <option value="category">Categoría / Grupo</option>
              </select>
            </div>

            {editMode === 'supermarket' && (
              <div>
                <label className="block text-[10px] font-semibold uppercase tracking-wider text-stone-500">
                  Supermercado
                </label>
                <select
                  value={editSupermarketId}
                  onChange={(e) => setEditSupermarketId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-sm text-stone-900"
                >
                  {detail.availableSupermarkets.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {editMode === 'category' && (
              <div>
                <label className="block text-[10px] font-semibold uppercase tracking-wider text-stone-500">
                  Grupo propio
                </label>
                <select
                  value={editCategoryId}
                  onChange={(e) => setEditCategoryId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-sm text-stone-900"
                >
                  {detail.availableGroups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {editMode === 'general' && <div />}

            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-stone-900 px-4 py-1.5 text-sm font-semibold text-white hover:bg-stone-800"
            >
              Guardar
            </button>
          </form>
        )}

        {/* Métricas resumen */}
        <div className="mt-5 grid gap-3 sm:grid-cols-4">
          <div className="rounded-xl border border-stone-200 bg-white p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
              Pendientes
            </div>
            <div className="mt-1 font-mono text-xl font-bold text-stone-950">
              {detail.totals.pendingItemsCount}{' '}
              <span className="text-xs font-normal text-stone-500">
                / {detail.totals.totalItemsCount} ítems
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-stone-200 bg-white p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
              Estimación pendiente
            </div>
            <div className="mt-1 font-mono text-xl font-bold text-emerald-800">
              {formatEuroEs(liveExpenseBreakdown.totalAmount)}
            </div>
          </div>

          <div className="rounded-xl border border-stone-200 bg-white p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
              Gasto Común ({liveExpenseBreakdown.sharedItemsCount})
            </div>
            <div className="mt-1 font-mono text-xl font-bold text-stone-900">
              {formatEuroEs(liveExpenseBreakdown.sharedTotal)}
            </div>
            {liveExpenseBreakdown.participantCount > 1 && (
              <div className="mt-0.5 font-mono text-[11px] text-stone-500">
                {formatEuroEs(liveExpenseBreakdown.sharedSharePerMember)} / persona
              </div>
            )}
          </div>

          <div className="rounded-xl border border-stone-200 bg-white p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
              Gasto Personal ({liveExpenseBreakdown.personalItemsCount})
            </div>
            <div className="mt-1 font-mono text-xl font-bold text-amber-800">
              {formatEuroEs(liveExpenseBreakdown.personalTotal)}
            </div>
          </div>
        </div>

        {/* División de gastos del hogar por miembro */}
        {(liveExpenseBreakdown.byMember.length > 1 ||
          liveExpenseBreakdown.personalTotal > 0) && (
          <div className="mt-4 rounded-2xl border border-stone-200 bg-stone-50/80 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xs font-bold uppercase tracking-wider text-stone-700">
                División de gastos del hogar ({liveExpenseBreakdown.participantCount}{' '}
                {liveExpenseBreakdown.participantCount === 1
                  ? 'persona'
                  : 'miembros'}
                )
              </h2>
              <span className="font-mono text-xs text-stone-500">
                Común ÷ {liveExpenseBreakdown.participantCount} ={' '}
                <strong className="text-stone-900">
                  {formatEuroEs(liveExpenseBreakdown.sharedSharePerMember)}
                </strong>{' '}
                / persona
              </span>
            </div>

            <div className="mt-3 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {liveExpenseBreakdown.byMember.map((member) => (
                <div
                  key={member.userId}
                  className="rounded-xl border border-stone-200 bg-white p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-stone-900 text-[10px] font-bold text-white">
                        {member.initials}
                      </span>
                      <span className="truncate text-xs font-bold text-stone-900">
                        {member.displayName}
                        {member.isCurrentUser ? ' (tú)' : ''}
                      </span>
                    </div>
                    <span className="font-mono text-sm font-bold text-emerald-800">
                      {formatEuroEs(member.totalWithSharedQuota)}
                    </span>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-stone-100 pt-1.5 font-mono text-[11px] text-stone-600">
                    <span>Común: {formatEuroEs(member.sharedQuota)}</span>
                    <span className="text-amber-800">
                      Personal ({member.personalItemsCount}):{' '}
                      {formatEuroEs(member.personalTotal)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </header>

      {error && (
        <div
          role="alert"
          className="mt-5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
        >
          {error}
        </div>
      )}
      {notice && (
        <div className="mt-5 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          {notice}
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODO PLANIFICACIÓN                                                    */}
      {/* ===================================================================== */}
      {viewMode === 'planning' ? (
        <div className="mt-6 space-y-6">
          {!detail.canEdit && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-950">
              <strong>Modo Solo lectura:</strong> participas en esta lista como
              invitado lector. Puedes consultar precios, reparto del hogar y
              simular escenarios en el optimizador sin modificar los ítems.
            </div>
          )}

          {/* Panel para añadir ítems duales */}
          {detail.canEdit && (
          <section className="rounded-2xl border border-stone-200 bg-white p-5 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-serif text-lg font-bold text-stone-950">
                  Añadir ítem a la lista
                </h2>
                <p className="text-xs text-stone-500">
                  Combina grupos de sustitutos flexibles, productos concretos del
                  catálogo o notas libres.
                </p>
              </div>

              <div className="inline-flex rounded-lg border border-stone-200 bg-stone-100 p-0.5 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setAddTab('group')}
                  className={`rounded-md px-3 py-1.5 transition ${
                    addTab === 'group'
                      ? 'bg-white text-stone-950 shadow-2xs'
                      : 'text-stone-600 hover:text-stone-900'
                  }`}
                >
                  Grupo sustitutos
                </button>
                <button
                  type="button"
                  onClick={() => setAddTab('product')}
                  className={`rounded-md px-3 py-1.5 transition ${
                    addTab === 'product'
                      ? 'bg-white text-stone-950 shadow-2xs'
                      : 'text-stone-600 hover:text-stone-900'
                  }`}
                >
                  Producto concreto
                </button>
                <button
                  type="button"
                  onClick={() => setAddTab('label')}
                  className={`rounded-md px-3 py-1.5 transition ${
                    addTab === 'label'
                      ? 'bg-white text-stone-950 shadow-2xs'
                      : 'text-stone-600 hover:text-stone-900'
                  }`}
                >
                  Nota libre
                </button>
              </div>
            </div>

            {/* Parámetros comunes del ítem */}
            <div className="mt-4 grid gap-3 sm:grid-cols-5">
              <div>
                <label className="block text-[10px] font-semibold uppercase tracking-wider text-stone-500">
                  Sección / Subsección
                </label>
                <select
                  value={targetSectionId}
                  onChange={(e) => setTargetSectionId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-stone-50/50 px-2.5 py-2 text-xs text-stone-900"
                >
                  <option value="">Sin sección</option>
                  {sectionOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[10px] font-semibold uppercase tracking-wider text-stone-500">
                  Cantidad
                </label>
                <div className="mt-1 flex gap-1">
                  <input
                    type="number"
                    step="0.1"
                    min="0.01"
                    value={itemQty}
                    onChange={(e) => setItemQty(e.target.value)}
                    className="w-full rounded-lg border border-stone-300 bg-stone-50/50 px-2.5 py-2 text-xs text-stone-900"
                  />
                  <select
                    value={itemUnit}
                    onChange={(e) => setItemUnit(e.target.value as QuantityUnit)}
                    className="rounded-lg border border-stone-300 bg-stone-50/50 px-2 py-2 text-xs text-stone-900"
                  >
                    <option value="ud">ud</option>
                    <option value="kg">kg</option>
                    <option value="l">l</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[10px] font-semibold uppercase tracking-wider text-stone-500">
                  Ámbito gasto
                </label>
                <select
                  value={itemScope}
                  onChange={(e) => setItemScope(e.target.value as ExpenseScope)}
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-stone-50/50 px-2.5 py-2 text-xs text-stone-900"
                >
                  <option value="shared">Común</option>
                  <option value="personal">Personal</option>
                </select>
                {itemScope === 'personal' && detail.collaborators.length > 1 && (
                  <select
                    aria-label="Asignar gasto personal a"
                    value={itemAssignedUserId}
                    onChange={(e) => setItemAssignedUserId(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-amber-300 bg-amber-50/60 px-2 py-1.5 text-xs text-amber-950"
                  >
                    {detail.collaborators.map((member) => (
                      <option key={member.userId} value={member.userId}>
                        De: {member.displayName}
                        {member.isCurrentUser ? ' (tú)' : ''}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div>
                <label className="block text-[10px] font-semibold uppercase tracking-wider text-stone-500">
                  Supermercado fijo
                </label>
                <select
                  value={itemLockedMarketId}
                  onChange={(e) => setItemLockedMarketId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-stone-50/50 px-2.5 py-2 text-xs text-stone-900"
                >
                  <option value="">Automático</option>
                  {detail.availableSupermarkets.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[10px] font-semibold uppercase tracking-wider text-stone-500">
                  Nota opcional
                </label>
                <input
                  type="text"
                  maxLength={240}
                  value={itemNotes}
                  onChange={(e) => setItemNotes(e.target.value)}
                  placeholder="Ej. tamaño pequeño..."
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-stone-50/50 px-2.5 py-2 text-xs text-stone-900"
                />
              </div>
            </div>

            {/* Tab 1: Grupo de sustitutos */}
            {addTab === 'group' && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!selectedGroupId) {
                    return;
                  }
                  void handleAddItemPayload({
                    customCategoryId: selectedGroupId,
                  });
                }}
                className="mt-4 flex flex-wrap items-end gap-3 border-t border-stone-100 pt-4"
              >
                {detail.availableGroups.length > 0 ? (
                  <>
                    <div className="min-w-[240px] flex-1">
                      <label className="block text-[10px] font-semibold uppercase tracking-wider text-stone-500">
                        Elige uno de tus grupos de sustitutos
                      </label>
                      <select
                        value={selectedGroupId}
                        onChange={(e) => setSelectedGroupId(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900"
                      >
                        {detail.availableGroups.map((group) => (
                          <option key={group.id} value={group.id}>
                            {group.name} ({group.itemCount} sustitutos
                            {group.bestUnitPrice !== null
                              ? ` · desde ${formatUnitPriceEs(group.bestUnitPrice, group.baseUnit)}`
                              : ''}
                            )
                          </option>
                        ))}
                      </select>
                    </div>
                    <button
                      type="submit"
                      disabled={busy || !selectedGroupId}
                      className="rounded-lg bg-stone-900 px-4 py-2 text-sm font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
                    >
                      + Añadir grupo
                    </button>
                  </>
                ) : (
                  <div className="w-full rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                    Todavía no tienes grupos de sustitutos creados.{' '}
                    <Link href="/grupos" className="font-semibold underline">
                      Crea tu primer grupo en /grupos
                    </Link>{' '}
                    o añade productos concretos en la pestaña contigua.
                  </div>
                )}
              </form>
            )}

            {/* Tab 2: Producto concreto */}
            {addTab === 'product' && (
              <div className="mt-4 border-t border-stone-100 pt-4">
                <form
                  onSubmit={handleSearchCatalog}
                  className="flex flex-wrap items-end gap-2"
                >
                  <div className="min-w-[220px] flex-1">
                    <label className="block text-[10px] font-semibold uppercase tracking-wider text-stone-500">
                      Buscar producto en catálogo (CP {postalCode})
                    </label>
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Ej. leche entera, aceite oliva, yogur griego..."
                      className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 outline-none focus:border-stone-900"
                    />
                  </div>
                  <div className="w-44">
                    <label className="block text-[10px] font-semibold uppercase tracking-wider text-stone-500">
                      Filtrar cadena
                    </label>
                    <select
                      value={searchMarketSlug}
                      onChange={(e) => setSearchMarketSlug(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 text-sm text-stone-900"
                    >
                      <option value="">Todos los súpers</option>
                      {detail.availableSupermarkets.map((m) => (
                        <option key={m.id} value={m.slug}>
                          {m.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <button
                    type="submit"
                    disabled={searching}
                    className="rounded-lg bg-stone-900 px-4 py-2 text-sm font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
                  >
                    {searching ? 'Buscando...' : 'Buscar'}
                  </button>
                </form>

                {searchResults.length > 0 && (
                  <div className="mt-3 max-h-72 space-y-2 overflow-y-auto pr-1">
                    {searchResults.map((prod) => (
                      <div
                        key={prod.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-stone-200 bg-stone-50/70 p-2.5"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                MARKET_BADGES[
                                  prod.supermarket.slug.toLowerCase()
                                ] ?? 'bg-stone-100 text-stone-800'
                              }`}
                            >
                              {prod.supermarket.name}
                            </span>
                            <span className="font-mono text-[11px] text-stone-500">
                              {prod.formattedFormat}
                            </span>
                          </div>
                          <p className="mt-0.5 truncate text-xs font-semibold text-stone-900">
                            {prod.rawName}
                          </p>
                        </div>

                        <div className="flex items-center gap-3">
                          <div className="text-right font-mono text-xs">
                            <div className="font-bold text-stone-900">
                              {formatEuroEs(prod.price)}
                            </div>
                            <div className="text-[10px] text-stone-500">
                              {formatUnitPriceEs(prod.unitPrice, prod.unitType)}
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              handleAddItemPayload({
                                supermarketProductId: prod.id,
                              })
                            }
                            className="rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                          >
                            + Añadir
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Tab 3: Nota libre */}
            {addTab === 'label' && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!freeLabel.trim()) {
                    setError('Escribe el texto del ítem.');
                    return;
                  }
                  void handleAddItemPayload({ customLabel: freeLabel.trim() });
                }}
                className="mt-4 flex flex-wrap items-end gap-3 border-t border-stone-100 pt-4"
              >
                <div className="min-w-[240px] flex-1">
                  <label className="block text-[10px] font-semibold uppercase tracking-wider text-stone-500">
                    Etiqueta del ítem libre
                  </label>
                  <input
                    type="text"
                    maxLength={160}
                    value={freeLabel}
                    onChange={(e) => setFreeLabel(e.target.value)}
                    placeholder="Ej. Pan de masa madre, pilas AA..."
                    className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-lg bg-stone-900 px-4 py-2 text-sm font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
                >
                  + Añadir nota
                </button>
              </form>
            )}
          </section>
          )}

          {/* Barra rápida para crear secciones / subsecciones */}
          {detail.canEdit && (
          <section className="rounded-2xl border border-stone-200 bg-stone-50/70 p-4">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleCreateSection(
                  newSectionName,
                  newSectionParentId || null,
                );
              }}
              className="flex flex-wrap items-end gap-3"
            >
              <div className="min-w-[200px] flex-1">
                <label
                  htmlFor="new-section-name"
                  className="block text-[10px] font-semibold uppercase tracking-wider text-stone-500"
                >
                  Nueva sección o subsección
                </label>
                <input
                  id="new-section-name"
                  type="text"
                  maxLength={100}
                  value={newSectionName}
                  onChange={(e) => setNewSectionName(e.target.value)}
                  placeholder="Ej. Frescos, Lácteos, Desayunos..."
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm text-stone-900 outline-none focus:border-stone-900"
                />
              </div>

              <div className="w-56">
                <label
                  htmlFor="new-section-parent"
                  className="block text-[10px] font-semibold uppercase tracking-wider text-stone-500">
                  Anidar dentro de
                </label>
                <select
                  id="new-section-parent"
                  value={newSectionParentId}
                  onChange={(e) => setNewSectionParentId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-sm text-stone-900"
                >
                  <option value="">Sección raíz (nivel superior)</option>
                  {sectionOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="submit"
                disabled={busy}
                className="rounded-lg border border-stone-300 bg-white px-4 py-1.5 text-sm font-semibold text-stone-800 hover:bg-stone-100 disabled:opacity-50"
              >
                + Crear sección
              </button>
            </form>
          </section>
          )}

          {/* Árbol de secciones anidadas */}
          <div className="space-y-4">
            {detail.sectionTree.map((node, index) =>
              renderPlanningSectionNode(node, detail.sectionTree, index),
            )}

            {/* Ítems sin sección */}
            {(detail.unsectionedItems.length > 0 ||
              detail.sectionTree.length === 0) && (
              <section className="rounded-2xl border border-stone-200 bg-white p-4">
                <div className="flex items-center justify-between border-b border-stone-100 pb-2.5">
                  <h3 className="font-serif text-base font-bold text-stone-900">
                    {detail.sectionTree.length > 0
                      ? 'Sin sección asignada'
                      : 'Ítems de la lista'}
                  </h3>
                  <span className="font-mono text-xs text-stone-500">
                    {detail.unsectionedItems.length} ítem(s)
                  </span>
                </div>

                {detail.unsectionedItems.length === 0 ? (
                  <p className="mt-3 text-xs text-stone-500">
                    Esta lista aún no tiene ítems. Usa el panel superior para
                    añadir grupos de sustitutos, productos concretos o notas.
                  </p>
                ) : (
                  <div className="mt-3 space-y-2.5">
                    {detail.unsectionedItems.map((item) => (
                      <PlanningItemRow
                        key={item.id}
                        item={item}
                        sectionOptions={sectionOptions}
                        supermarkets={detail.availableSupermarkets}
                        collaborators={detail.collaborators}
                        currentUserId={detail.currentUserId}
                        canEdit={detail.canEdit}
                        busy={busy}
                        onToggleChecked={handleToggleChecked}
                        onPatchItem={handlePatchItem}
                        onDeleteItem={handleDeleteItem}
                      />
                    ))}
                  </div>
                )}
              </section>
            )}
          </div>
        </div>
      ) : (
        /* =================================================================== */
        /* MODO SUPERMERCADO                                                   */
        /* =================================================================== */
        <div className="mt-6 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50/70 px-4 py-3">
            <div className="text-xs text-emerald-950">
              <strong>Modo Supermercado activo:</strong> pulsa cualquier fila
              para tachar al instante lo que metas en el carro.
            </div>

            <div className="inline-flex rounded-lg border border-emerald-200 bg-white p-0.5 text-xs font-semibold">
              <button
                type="button"
                onClick={() => setSupermarketGrouping('store')}
                className={`rounded-md px-3 py-1 transition ${
                  supermarketGrouping === 'store'
                    ? 'bg-emerald-700 text-white'
                    : 'text-stone-700 hover:text-stone-950'
                }`}
              >
                Por supermercado
              </button>
              <button
                type="button"
                onClick={() => setSupermarketGrouping('aisle')}
                className={`rounded-md px-3 py-1 transition ${
                  supermarketGrouping === 'aisle'
                    ? 'bg-emerald-700 text-white'
                    : 'text-stone-700 hover:text-stone-950'
                }`}
              >
                Por pasillo / sección
              </button>
            </div>
          </div>

          {detail.totals.pendingItemsCount === 0 ? (
            <div className="rounded-2xl border border-emerald-200 bg-white p-8 text-center">
              <p className="font-serif text-xl font-bold text-emerald-900">
                ¡Compra completada!
              </p>
              <p className="mt-1 text-sm text-stone-600">
                No quedan ítems pendientes en esta lista.
              </p>
              {detail.checkedItems.length > 0 && detail.canEdit && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleResetChecked}
                  className="mt-4 rounded-lg bg-stone-900 px-4 py-2 text-xs font-semibold text-white hover:bg-stone-800"
                >
                  Desmarcar completados para reutilizar lista
                </button>
              )}
            </div>
          ) : supermarketGrouping === 'store' ? (
            <div className="space-y-6">
              {detail.supermarketGroups.map((group) => (
                <section key={group.key} className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 pb-2">
                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded-full px-3 py-1 text-xs font-bold ${
                          group.supermarket
                            ? MARKET_BADGES[
                                group.supermarket.slug.toLowerCase()
                              ] ?? 'bg-stone-100 text-stone-800'
                            : 'bg-stone-100 text-stone-700'
                        }`}
                      >
                        {group.label}
                      </span>
                      <span className="font-mono text-xs text-stone-500">
                        {group.pendingCount} pendiente(s)
                      </span>
                    </div>
                    <span className="font-mono text-sm font-bold text-stone-900">
                      {formatEuroEs(group.estimatedSubtotal)}
                    </span>
                  </div>

                  <div className="space-y-2.5">
                    {group.items.map((item) => (
                      <SupermarketChecklistRow
                        key={item.id}
                        item={item}
                        collaborators={detail.collaborators}
                        canEdit={detail.canEdit}
                        onToggleChecked={handleToggleChecked}
                      />
                    ))}
                  </div>
                </section>
              ))}
            </div>
          ) : (
            <div className="space-y-6">
              {renderSupermarketAisleSections(detail.sectionTree)}

              {detail.unsectionedItems.filter((i) => !i.isChecked).length >
                0 && (
                <div className="space-y-2.5">
                  <div className="border-b border-stone-200 pb-1.5">
                    <h3 className="font-serif text-base font-bold text-stone-700">
                      Sin sección asignada
                    </h3>
                  </div>
                  {detail.unsectionedItems
                    .filter((i) => !i.isChecked)
                    .map((item) => (
                      <SupermarketChecklistRow
                        key={item.id}
                        item={item}
                        collaborators={detail.collaborators}
                        canEdit={detail.canEdit}
                        onToggleChecked={handleToggleChecked}
                      />
                    ))}
                </div>
              )}
            </div>
          )}

          {/* Cajón plegable de completados */}
          {detail.checkedItems.length > 0 && (
            <section className="rounded-2xl border border-stone-200 bg-stone-50 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setShowCheckedDrawer((prev) => !prev)}
                  className="text-sm font-bold text-stone-700 hover:text-stone-950"
                >
                  {showCheckedDrawer ? '▾' : '▸'} Completados (
                  {detail.checkedItems.length})
                </button>
                {detail.canEdit && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleResetChecked}
                    className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-100 disabled:opacity-50"
                  >
                    Desmarcar todos
                  </button>
                )}
              </div>

              {showCheckedDrawer && (
                <div className="mt-3 space-y-2">
                  {detail.checkedItems.map((item) => (
                    <SupermarketChecklistRow
                      key={item.id}
                      item={item}
                      collaborators={detail.collaborators}
                      canEdit={detail.canEdit}
                      onToggleChecked={handleToggleChecked}
                    />
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
      )}
    </div>
  );
}
