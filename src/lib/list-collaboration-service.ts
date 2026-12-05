import {
  isValidUuid,
  type ServiceDeps,
} from '@/lib/custom-categories-service';
import {
  getSupabaseAdminClient,
  isSupabaseAdminConfigured,
  type ExpenseScope,
  type ShoppingList,
  type ShoppingListMember,
  type ShoppingListMemberInsert,
  type ShoppingListRole,
  type TypedSupabaseClient,
} from '@/lib/supabase';

export { isValidUuid };

export class ListCollaborationError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'ListCollaborationError';
    this.statusCode = statusCode;
  }
}

export const COLLABORATOR_ROLE_META: Record<
  ShoppingListRole,
  {
    label: string;
    shortLabel: string;
    description: string;
    canEdit: boolean;
  }
> = {
  owner: {
    label: 'Propietario',
    shortLabel: 'Propietario',
    description:
      'Control total: editar la lista, gestionar miembros y eliminarla.',
    canEdit: true,
  },
  editor: {
    label: 'Editor',
    shortLabel: 'Editor',
    description:
      'Puede añadir, editar y tachar ítems, crear subsecciones y aplicar la optimización.',
    canEdit: true,
  },
  viewer: {
    label: 'Solo lectura',
    shortLabel: 'Solo lectura',
    description:
      'Puede consultar ítems, precios, reparto de gastos y simular cestas sin modificar datos.',
    canEdit: false,
  },
};

export type CollaborationServiceDeps = ServiceDeps & {
  adminSupabase?: TypedSupabaseClient | null;
  currentUserEmail?: string | null;
};

export type AuthUserBrief = {
  user_id: string;
  email: string;
  display_name: string;
};

export type ShoppingListCollaborator = {
  memberRecordId: string | null;
  userId: string;
  role: ShoppingListRole;
  isOwner: boolean;
  isCurrentUser: boolean;
  displayName: string;
  email: string | null;
  initials: string;
  joinedAt: string;
};

export type ExpenseBreakdownLineInput = {
  expenseScope: ExpenseScope;
  assignedToUserId: string | null;
  fallbackUserId: string;
  amount: number | null;
  isChecked?: boolean;
};

export type MemberExpenseSummary = {
  userId: string;
  displayName: string;
  email: string | null;
  initials: string;
  role: ShoppingListRole | 'former_member';
  isOwner: boolean;
  isCurrentUser: boolean;
  isActiveParticipant: boolean;
  personalItemsCount: number;
  personalTotal: number;
  sharedQuota: number;
  totalWithSharedQuota: number;
};

export type HouseholdExpenseBreakdown = {
  totalAmount: number;
  sharedTotal: number;
  personalTotal: number;
  sharedItemsCount: number;
  personalItemsCount: number;
  participantCount: number;
  sharedSharePerMember: number;
  byMember: MemberExpenseSummary[];
};

const VALID_INVITABLE_ROLES: ReadonlySet<string> = new Set([
  'editor',
  'viewer',
]);
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function isValidCollaboratorEmail(email: string): boolean {
  if (typeof email !== 'string') {
    return false;
  }
  const trimmed = email.trim().toLowerCase();
  return trimmed.length >= 5 && trimmed.length <= 254 && EMAIL_REGEX.test(trimmed);
}

export function validateInvitableRole(
  role: ShoppingListRole | string | undefined,
): 'editor' | 'viewer' {
  const normalized = (role ?? 'editor').trim().toLowerCase();
  if (!VALID_INVITABLE_ROLES.has(normalized)) {
    throw new ListCollaborationError(
      'El rol del colaborador debe ser editor o viewer (solo lectura).',
      400,
    );
  }
  return normalized as 'editor' | 'viewer';
}

export function resolveEffectiveListRole(params: {
  listOwnerId: string;
  currentUserId: string;
  memberRows: ReadonlyArray<{ user_id: string; role: ShoppingListRole }>;
}): ShoppingListRole | null {
  if (params.currentUserId === params.listOwnerId) {
    return 'owner';
  }
  const found = params.memberRows.find(
    (m) => m.user_id === params.currentUserId,
  );
  return found ? found.role : null;
}

export function canRoleEditList(role: ShoppingListRole | null): boolean {
  return role === 'owner' || role === 'editor';
}

export function formatCollaboratorDisplayName(params: {
  userId: string;
  displayName?: string | null;
  email?: string | null;
  isOwner?: boolean;
  isCurrentUser?: boolean;
}): string {
  const cleanName = params.displayName?.trim();
  if (cleanName) {
    return cleanName;
  }
  const cleanEmail = params.email?.trim();
  if (cleanEmail && cleanEmail.includes('@')) {
    const local = cleanEmail.split('@')[0]?.trim();
    if (local) {
      return local;
    }
  }
  if (params.isCurrentUser) {
    return 'Tú';
  }
  if (params.isOwner) {
    return 'Propietario';
  }
  return `Miembro #${params.userId.slice(0, 4)}`;
}

export function computeCollaboratorInitials(displayName: string): string {
  const cleaned = displayName.trim();
  if (!cleaned) {
    return '??';
  }
  const parts = cleaned
    .split(/[\s._-]+/)
    .map((p) => p.replace(/[^a-zA-Z0-9À-ÿ]/g, ''))
    .filter(Boolean);

  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  const single = parts[0] ?? cleaned;
  return single.slice(0, 2).toUpperCase();
}

/**
 * Calcula de forma determinista el reparto de gastos Común vs. Personal por miembro del hogar.
 * - Ignora líneas marcadas como completadas (`isChecked === true`) o sin importe (`amount === null`).
 * - Reparte `sharedTotal` equitativamente entre todos los participantes activos de la lista.
 * - Atribuye cada línea `personal` a `assignedToUserId ?? fallbackUserId`.
 * - Si un antiguo miembro dejó ítems personales pendientes, se incluye con `sharedQuota = 0`
 *   para garantizar siempre `sum(byMember.personalTotal) === personalTotal`.
 */
export function computeHouseholdExpenseBreakdown(params: {
  lines: ReadonlyArray<ExpenseBreakdownLineInput>;
  collaborators: ReadonlyArray<ShoppingListCollaborator>;
}): HouseholdExpenseBreakdown {
  const { lines, collaborators } = params;

  let sharedTotal = 0;
  let personalTotal = 0;
  let sharedItemsCount = 0;
  let personalItemsCount = 0;

  const personalTotalsByUser = new Map<string, number>();
  const personalCountByUser = new Map<string, number>();

  for (const line of lines) {
    if (line.isChecked) {
      continue;
    }
    if (
      line.amount === null ||
      !Number.isFinite(line.amount) ||
      line.amount < 0
    ) {
      continue;
    }

    if (line.expenseScope === 'personal') {
      personalTotal += line.amount;
      personalItemsCount += 1;
      const targetUserId = line.assignedToUserId ?? line.fallbackUserId;
      personalTotalsByUser.set(
        targetUserId,
        round2((personalTotalsByUser.get(targetUserId) ?? 0) + line.amount),
      );
      personalCountByUser.set(
        targetUserId,
        (personalCountByUser.get(targetUserId) ?? 0) + 1,
      );
    } else {
      sharedTotal += line.amount;
      sharedItemsCount += 1;
    }
  }

  const roundedShared = round2(sharedTotal);
  const roundedPersonal = round2(personalTotal);
  const totalAmount = round2(roundedShared + roundedPersonal);

  const participantCount = Math.max(1, collaborators.length);
  const sharedSharePerMember = round2(roundedShared / participantCount);

  const activeUserIds = new Set<string>();
  const byMember: MemberExpenseSummary[] = collaborators.map((collab) => {
    activeUserIds.add(collab.userId);
    const memberPersonal = round2(personalTotalsByUser.get(collab.userId) ?? 0);
    const memberPersonalCount = personalCountByUser.get(collab.userId) ?? 0;

    return {
      userId: collab.userId,
      displayName: collab.displayName,
      email: collab.email,
      initials: collab.initials,
      role: collab.role,
      isOwner: collab.isOwner,
      isCurrentUser: collab.isCurrentUser,
      isActiveParticipant: true,
      personalItemsCount: memberPersonalCount,
      personalTotal: memberPersonal,
      sharedQuota: sharedSharePerMember,
      totalWithSharedQuota: round2(sharedSharePerMember + memberPersonal),
    };
  });

  // Preservar ítems personales asignados a usuarios que ya no están en la lista
  const formerUserIds = Array.from(personalTotalsByUser.keys())
    .filter((uid) => !activeUserIds.has(uid))
    .sort((a, b) => a.localeCompare(b));

  for (const uid of formerUserIds) {
    const memberPersonal = round2(personalTotalsByUser.get(uid) ?? 0);
    const memberPersonalCount = personalCountByUser.get(uid) ?? 0;
    const label = `Antiguo miembro #${uid.slice(0, 4)}`;
    byMember.push({
      userId: uid,
      displayName: label,
      email: null,
      initials: 'EX',
      role: 'former_member',
      isOwner: false,
      isCurrentUser: false,
      isActiveParticipant: false,
      personalItemsCount: memberPersonalCount,
      personalTotal: memberPersonal,
      sharedQuota: 0,
      totalWithSharedQuota: memberPersonal,
    });
  }

  return {
    totalAmount,
    sharedTotal: roundedShared,
    personalTotal: roundedPersonal,
    sharedItemsCount,
    personalItemsCount,
    participantCount,
    sharedSharePerMember,
    byMember,
  };
}

export function computeListItemsExpenseBreakdown(
  items: ReadonlyArray<{
    userId: string;
    expenseScope: ExpenseScope;
    assignedToUserId: string | null;
    estimatedLineTotal: number | null;
    isChecked: boolean;
  }>,
  collaborators: ReadonlyArray<ShoppingListCollaborator>,
): HouseholdExpenseBreakdown {
  return computeHouseholdExpenseBreakdown({
    lines: items.map((item) => ({
      expenseScope: item.expenseScope,
      assignedToUserId: item.assignedToUserId,
      fallbackUserId: item.userId,
      amount: item.estimatedLineTotal,
      isChecked: item.isChecked,
    })),
    collaborators,
  });
}

export function computeOptimizerAllocationsExpenseBreakdown(
  allocations: ReadonlyArray<{
    expenseScope: ExpenseScope;
    assignedToUserId: string;
    effectiveLineTotal: number;
  }>,
  collaborators: ReadonlyArray<ShoppingListCollaborator>,
): HouseholdExpenseBreakdown {
  return computeHouseholdExpenseBreakdown({
    lines: allocations.map((alloc) => ({
      expenseScope: alloc.expenseScope,
      assignedToUserId: alloc.assignedToUserId,
      fallbackUserId: alloc.assignedToUserId,
      amount: alloc.effectiveLineTotal,
      isChecked: false,
    })),
    collaborators,
  });
}

function resolveOptionalAdminClient(
  deps: CollaborationServiceDeps,
): TypedSupabaseClient | null {
  if (deps.adminSupabase !== undefined) {
    return deps.adminSupabase;
  }
  if (!isSupabaseAdminConfigured()) {
    return null;
  }
  try {
    return getSupabaseAdminClient();
  } catch {
    return null;
  }
}

async function fetchAuthUsersBriefMap(
  userIds: string[],
  deps: CollaborationServiceDeps,
): Promise<Map<string, AuthUserBrief>> {
  const map = new Map<string, AuthUserBrief>();
  if (userIds.length === 0) {
    return map;
  }
  const admin = resolveOptionalAdminClient(deps);
  if (!admin) {
    return map;
  }

  try {
    const { data, error } = await admin.rpc('resolve_auth_users_brief', {
      target_user_ids: userIds,
    });
    if (error || !data) {
      return map;
    }
    for (const row of data as AuthUserBrief[]) {
      map.set(row.user_id, row);
    }
  } catch {
    // Graceful fallback a etiquetas sin email cuando no haya cliente admin.
  }

  return map;
}

export async function buildCollaboratorsFromRows(params: {
  list: Pick<ShoppingList, 'id' | 'user_id' | 'created_at'>;
  memberRows: ReadonlyArray<ShoppingListMember>;
  currentUserId: string;
  deps: CollaborationServiceDeps;
}): Promise<ShoppingListCollaborator[]> {
  const { list, memberRows, currentUserId, deps } = params;

  const nonOwnerMembers = [...memberRows]
    .filter((m) => m.user_id !== list.user_id)
    .sort((a, b) => a.created_at.localeCompare(b.created_at));

  const ownerRow = memberRows.find((m) => m.user_id === list.user_id) ?? null;

  const allUserIds = Array.from(
    new Set([list.user_id, ...nonOwnerMembers.map((m) => m.user_id)]),
  );

  const briefByUserId = await fetchAuthUsersBriefMap(allUserIds, deps);

  const buildEntry = (entry: {
    memberRecordId: string | null;
    userId: string;
    role: ShoppingListRole;
    isOwner: boolean;
    joinedAt: string;
  }): ShoppingListCollaborator => {
    const brief = briefByUserId.get(entry.userId);
    const isCurrentUser = entry.userId === currentUserId;
    const email =
      brief?.email ?? (isCurrentUser ? deps.currentUserEmail ?? null : null);
    const displayName = formatCollaboratorDisplayName({
      userId: entry.userId,
      displayName: brief?.display_name ?? null,
      email,
      isOwner: entry.isOwner,
      isCurrentUser,
    });

    return {
      memberRecordId: entry.memberRecordId,
      userId: entry.userId,
      role: entry.role,
      isOwner: entry.isOwner,
      isCurrentUser,
      displayName,
      email,
      initials: computeCollaboratorInitials(displayName),
      joinedAt: entry.joinedAt,
    };
  };

  const collaborators: ShoppingListCollaborator[] = [
    buildEntry({
      memberRecordId: ownerRow?.id ?? null,
      userId: list.user_id,
      role: 'owner',
      isOwner: true,
      joinedAt: list.created_at,
    }),
    ...nonOwnerMembers.map((m) =>
      buildEntry({
        memberRecordId: m.id,
        userId: m.user_id,
        role: m.role,
        isOwner: false,
        joinedAt: m.created_at,
      }),
    ),
  ];

  return collaborators;
}

async function fetchAccessibleListForCollaboration(
  listId: string,
  deps: CollaborationServiceDeps,
): Promise<ShoppingList> {
  if (!isValidUuid(listId)) {
    throw new ListCollaborationError('Identificador de lista inválido.', 400);
  }

  const { data, error } = await deps.supabase
    .from('shopping_lists')
    .select('*')
    .eq('id', listId)
    .maybeSingle();

  if (error) {
    throw new ListCollaborationError(
      `Error consultando la lista: ${error.message}`,
      500,
    );
  }
  if (!data) {
    throw new ListCollaborationError('Lista de compra no encontrada.', 404);
  }

  return data as ShoppingList;
}

async function touchListUpdatedAt(
  listId: string,
  deps: CollaborationServiceDeps,
): Promise<void> {
  try {
    await deps.supabase
      .from('shopping_lists')
      .update({ updated_at: (deps.now ?? new Date()).toISOString() })
      .eq('id', listId);
  } catch {
    // Best-effort timestamp touch.
  }
}

/**
 * Devuelve todos los colaboradores (propietario + miembros) y permisos efectivos
 * de una lista accesible bajo RLS (`private.can_access_list`).
 */
export async function listShoppingListCollaborators(
  params: { userId: string; listId: string },
  deps: CollaborationServiceDeps,
): Promise<{
  list: ShoppingList;
  collaborators: ShoppingListCollaborator[];
  currentUserRole: ShoppingListRole;
  canEdit: boolean;
  isOwner: boolean;
}> {
  const list = await fetchAccessibleListForCollaboration(params.listId, deps);

  const { data: memberData, error: membersErr } = await deps.supabase
    .from('shopping_list_members')
    .select('*')
    .eq('shopping_list_id', params.listId)
    .order('created_at', { ascending: true });

  if (membersErr) {
    throw new ListCollaborationError(
      `Error cargando miembros de la lista: ${membersErr.message}`,
      500,
    );
  }

  const memberRows = (memberData ?? []) as ShoppingListMember[];
  const collaborators = await buildCollaboratorsFromRows({
    list,
    memberRows,
    currentUserId: params.userId,
    deps,
  });

  const currentUserRole =
    resolveEffectiveListRole({
      listOwnerId: list.user_id,
      currentUserId: params.userId,
      memberRows,
    }) ?? 'viewer';

  return {
    list,
    collaborators,
    currentUserRole,
    canEdit: canRoleEditList(currentUserRole),
    isOwner: list.user_id === params.userId,
  };
}

/**
 * Invita a un usuario (por correo electrónico o UUID directo) como `editor` o `viewer`.
 * Solo permitido al propietario de la lista (verificado explícitamente y reforzado por RLS).
 */
export async function inviteShoppingListMember(
  params: {
    actorUserId: string;
    listId: string;
    email?: string;
    targetUserId?: string;
    role?: ShoppingListRole | string;
  },
  deps: CollaborationServiceDeps,
): Promise<{
  member: ShoppingListCollaborator;
  collaborators: ShoppingListCollaborator[];
}> {
  const role = validateInvitableRole(params.role);
  const list = await fetchAccessibleListForCollaboration(params.listId, deps);

  if (list.user_id !== params.actorUserId) {
    throw new ListCollaborationError(
      'Solo el propietario puede invitar miembros a la lista.',
      403,
    );
  }

  let resolvedTargetUserId: string | null = null;

  if (params.targetUserId && params.targetUserId.trim()) {
    const trimmedId = params.targetUserId.trim();
    if (!isValidUuid(trimmedId)) {
      throw new ListCollaborationError(
        'Identificador de usuario inválido.',
        400,
      );
    }
    resolvedTargetUserId = trimmedId;
  } else {
    const rawEmail = params.email?.trim().toLowerCase() ?? '';
    if (!isValidCollaboratorEmail(rawEmail)) {
      throw new ListCollaborationError(
        'Introduce un correo electrónico válido para invitar al miembro.',
        400,
      );
    }

    const admin = resolveOptionalAdminClient(deps);
    if (!admin) {
      throw new ListCollaborationError(
        'La invitación por correo requiere configurar SUPABASE_SERVICE_ROLE_KEY en el servidor.',
        503,
      );
    }

    const { data: foundUsers, error: lookupErr } = await admin.rpc(
      'resolve_auth_user_by_email',
      { target_email: rawEmail },
    );

    if (lookupErr) {
      throw new ListCollaborationError(
        `Error buscando la cuenta por correo: ${lookupErr.message}`,
        500,
      );
    }

    const match = (foundUsers as AuthUserBrief[] | null)?.[0] ?? null;
    if (!match) {
      throw new ListCollaborationError(
        'No existe ninguna cuenta registrada con ese correo. Pídele que inicie sesión primero en /login.',
        404,
      );
    }

    resolvedTargetUserId = match.user_id;
  }

  if (resolvedTargetUserId === list.user_id) {
    throw new ListCollaborationError(
      'Ya eres el propietario de esta lista.',
      400,
    );
  }

  const { data: existingMember, error: existingErr } = await deps.supabase
    .from('shopping_list_members')
    .select('id')
    .eq('shopping_list_id', params.listId)
    .eq('user_id', resolvedTargetUserId)
    .maybeSingle();

  if (existingErr) {
    throw new ListCollaborationError(
      `Error verificando la membresía actual: ${existingErr.message}`,
      500,
    );
  }

  if (existingMember) {
    throw new ListCollaborationError(
      'Esta persona ya forma parte de la lista.',
      409,
    );
  }

  const insertPayload: ShoppingListMemberInsert = {
    shopping_list_id: params.listId,
    user_id: resolvedTargetUserId,
    role,
  };

  const { error: insertErr } = await deps.supabase
    .from('shopping_list_members')
    .insert(insertPayload)
    .select('*')
    .single();

  if (insertErr) {
    const status =
      insertErr.code === '23505'
        ? 409
        : insertErr.code === '42501'
          ? 403
          : 500;
    throw new ListCollaborationError(
      status === 409
        ? 'Esta persona ya forma parte de la lista.'
        : `No se pudo añadir el miembro a la lista: ${insertErr.message}`,
      status,
    );
  }

  await touchListUpdatedAt(params.listId, deps);

  const refreshed = await listShoppingListCollaborators(
    { userId: params.actorUserId, listId: params.listId },
    deps,
  );
  const added = refreshed.collaborators.find(
    (c) => c.userId === resolvedTargetUserId,
  );

  if (!added) {
    throw new ListCollaborationError(
      'El miembro se añadió pero no se pudo recuperar su perfil.',
      500,
    );
  }

  return {
    member: added,
    collaborators: refreshed.collaborators,
  };
}

/**
 * Cambia el rol (`editor` ↔ `viewer`) de un colaborador existente.
 * Solo el propietario puede ejecutar esta acción.
 */
export async function updateShoppingListMemberRole(
  params: {
    actorUserId: string;
    listId: string;
    targetUserId: string;
    role: ShoppingListRole | string;
  },
  deps: CollaborationServiceDeps,
): Promise<{ collaborators: ShoppingListCollaborator[] }> {
  const role = validateInvitableRole(params.role);
  if (!isValidUuid(params.targetUserId)) {
    throw new ListCollaborationError(
      'Identificador de miembro inválido.',
      400,
    );
  }

  const list = await fetchAccessibleListForCollaboration(params.listId, deps);
  if (list.user_id !== params.actorUserId) {
    throw new ListCollaborationError(
      'Solo el propietario puede cambiar los roles de la lista.',
      403,
    );
  }

  if (params.targetUserId === list.user_id) {
    throw new ListCollaborationError(
      'No se puede cambiar el rol del propietario de la lista.',
      400,
    );
  }

  const { data, error } = await deps.supabase
    .from('shopping_list_members')
    .update({ role })
    .eq('shopping_list_id', params.listId)
    .eq('user_id', params.targetUserId)
    .select('*')
    .maybeSingle();

  if (error) {
    throw new ListCollaborationError(
      `No se pudo actualizar el rol del miembro: ${error.message}`,
      error.code === '42501' ? 403 : 500,
    );
  }
  if (!data) {
    throw new ListCollaborationError(
      'El miembro indicado no pertenece a esta lista.',
      404,
    );
  }

  await touchListUpdatedAt(params.listId, deps);

  const refreshed = await listShoppingListCollaborators(
    { userId: params.actorUserId, listId: params.listId },
    deps,
  );

  return { collaborators: refreshed.collaborators };
}

/**
 * Elimina a un colaborador de la lista (propietario expulsando a un miembro)
 * o permite a un miembro (`editor`/`viewer`) abandonar voluntariamente la lista.
 */
export async function removeShoppingListMember(
  params: {
    actorUserId: string;
    listId: string;
    targetUserId?: string;
  },
  deps: CollaborationServiceDeps,
): Promise<{ removedUserId: string; leftList: boolean }> {
  const effectiveTargetId = params.targetUserId?.trim() || params.actorUserId;
  if (!isValidUuid(effectiveTargetId)) {
    throw new ListCollaborationError(
      'Identificador de miembro inválido.',
      400,
    );
  }

  const list = await fetchAccessibleListForCollaboration(params.listId, deps);
  if (effectiveTargetId === list.user_id) {
    throw new ListCollaborationError(
      'El propietario no puede salir de su propia lista; elimínala o archívala si ya no la necesitas.',
      400,
    );
  }

  const isOwner = list.user_id === params.actorUserId;
  const isLeavingSelf = params.actorUserId === effectiveTargetId;

  if (!isOwner && !isLeavingSelf) {
    throw new ListCollaborationError(
      'Solo el propietario puede quitar a otros miembros de la lista.',
      403,
    );
  }

  const { data, error } = await deps.supabase
    .from('shopping_list_members')
    .delete()
    .eq('shopping_list_id', params.listId)
    .eq('user_id', effectiveTargetId)
    .select('id');

  if (error) {
    throw new ListCollaborationError(
      `No se pudo eliminar al miembro de la lista: ${error.message}`,
      error.code === '42501' ? 403 : 500,
    );
  }
  if (!data || data.length === 0) {
    throw new ListCollaborationError(
      'El miembro indicado no forma parte de esta lista.',
      404,
    );
  }

  if (isOwner) {
    await touchListUpdatedAt(params.listId, deps);
  }

  return {
    removedUserId: effectiveTargetId,
    leftList: isLeavingSelf,
  };
}
