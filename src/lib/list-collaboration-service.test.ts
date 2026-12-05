import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ShoppingList,
  ShoppingListMember,
  TypedSupabaseClient,
} from '@/lib/supabase';
import {
  canRoleEditList,
  computeCollaboratorInitials,
  computeHouseholdExpenseBreakdown,
  computeListItemsExpenseBreakdown,
  computeOptimizerAllocationsExpenseBreakdown,
  formatCollaboratorDisplayName,
  inviteShoppingListMember,
  isValidCollaboratorEmail,
  ListCollaborationError,
  listShoppingListCollaborators,
  removeShoppingListMember,
  resolveEffectiveListRole,
  updateShoppingListMemberRole,
  validateInvitableRole,
  type ShoppingListCollaborator,
} from '@/lib/list-collaboration-service';

vi.mock('@/lib/auth', () => ({
  getOptionalUser: vi.fn(),
  createSupabaseServerClient: vi.fn(),
}));

import {
  DELETE as membersDelete,
  GET as membersGet,
  PATCH as membersPatch,
  POST as membersPost,
} from '@/app/api/lists/[id]/members/route';
import { createSupabaseServerClient, getOptionalUser } from '@/lib/auth';

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const EDITOR_ID = '22222222-2222-4222-8222-222222222222';
const VIEWER_ID = '33333333-3333-4333-8333-333333333333';
const FORMER_ID = '44444444-4444-4444-8444-444444444444';
const LIST_ID = '55555555-5555-4555-8555-555555555555';

function makeCollab(
  overrides: Partial<ShoppingListCollaborator> & {
    userId: string;
    displayName: string;
  },
): ShoppingListCollaborator {
  return {
    memberRecordId: null,
    role: 'editor',
    isOwner: false,
    isCurrentUser: false,
    email: null,
    initials: computeCollaboratorInitials(overrides.displayName),
    joinedAt: '2026-12-05T10:00:00.000Z',
    ...overrides,
  };
}

function makeListRow(overrides: Partial<ShoppingList> = {}): ShoppingList {
  return {
    id: LIST_ID,
    user_id: OWNER_ID,
    name: 'Compra semanal hogar',
    list_mode: 'general',
    supermarket_id: null,
    custom_category_id: null,
    is_archived: false,
    created_at: '2026-12-05T09:00:00.000Z',
    updated_at: '2026-12-05T09:00:00.000Z',
    ...overrides,
  };
}

describe('Roles, validadores y formato de colaboradores', () => {
  it('resuelve roles efectivos y permisos de edición (owner/editor vs viewer)', () => {
    const memberRows: Array<{ user_id: string; role: 'owner' | 'editor' | 'viewer' }> = [
      { user_id: EDITOR_ID, role: 'editor' },
      { user_id: VIEWER_ID, role: 'viewer' },
    ];

    expect(
      resolveEffectiveListRole({
        listOwnerId: OWNER_ID,
        currentUserId: OWNER_ID,
        memberRows,
      }),
    ).toBe('owner');
    expect(
      resolveEffectiveListRole({
        listOwnerId: OWNER_ID,
        currentUserId: EDITOR_ID,
        memberRows,
      }),
    ).toBe('editor');
    expect(
      resolveEffectiveListRole({
        listOwnerId: OWNER_ID,
        currentUserId: VIEWER_ID,
        memberRows,
      }),
    ).toBe('viewer');
    expect(
      resolveEffectiveListRole({
        listOwnerId: OWNER_ID,
        currentUserId: FORMER_ID,
        memberRows,
      }),
    ).toBeNull();

    expect(canRoleEditList('owner')).toBe(true);
    expect(canRoleEditList('editor')).toBe(true);
    expect(canRoleEditList('viewer')).toBe(false);
    expect(canRoleEditList(null)).toBe(false);
  });

  it('valida correos, roles invitables e iniciales de colaboradores', () => {
    expect(isValidCollaboratorEmail('ana@hogar.es')).toBe(true);
    expect(isValidCollaboratorEmail('  CARLOS.RUIZ@example.com  ')).toBe(true);
    expect(isValidCollaboratorEmail('sin-arroba')).toBe(false);
    expect(isValidCollaboratorEmail('a@b')).toBe(false);

    expect(validateInvitableRole('editor')).toBe('editor');
    expect(validateInvitableRole('VIEWER')).toBe('viewer');
    expect(() => validateInvitableRole('owner')).toThrow(ListCollaborationError);
    expect(() => validateInvitableRole('admin')).toThrow(ListCollaborationError);

    expect(computeCollaboratorInitials('Isabel Reina')).toBe('IR');
    expect(computeCollaboratorInitials('carlos.ruiz')).toBe('CR');
    expect(computeCollaboratorInitials('Ana')).toBe('AN');

    expect(
      formatCollaboratorDisplayName({
        userId: EDITOR_ID,
        email: 'carlos@ejemplo.es',
      }),
    ).toBe('carlos');
    expect(
      formatCollaboratorDisplayName({
        userId: OWNER_ID,
        isOwner: true,
      }),
    ).toBe('Propietario');
  });
});

describe('computeHouseholdExpenseBreakdown (División Común vs Personal)', () => {
  const ownerCollab = makeCollab({
    userId: OWNER_ID,
    displayName: 'Isabel',
    email: 'isabel@hogar.es',
    role: 'owner',
    isOwner: true,
    isCurrentUser: true,
  });
  const editorCollab = makeCollab({
    userId: EDITOR_ID,
    displayName: 'Carlos',
    email: 'carlos@hogar.es',
    role: 'editor',
  });
  const viewerCollab = makeCollab({
    userId: VIEWER_ID,
    displayName: 'Lucía',
    email: 'lucia@hogar.es',
    role: 'viewer',
  });

  it('reparte gastos comunes entre 2 miembros, atribuye personales por miembro e ignora tachados/sin precio', () => {
    const breakdown = computeListItemsExpenseBreakdown(
      [
        {
          userId: OWNER_ID,
          expenseScope: 'shared',
          assignedToUserId: null,
          estimatedLineTotal: 20.0,
          isChecked: false,
        },
        {
          userId: EDITOR_ID,
          expenseScope: 'shared',
          assignedToUserId: null,
          estimatedLineTotal: 10.0,
          isChecked: false,
        },
        {
          userId: OWNER_ID,
          expenseScope: 'personal',
          assignedToUserId: OWNER_ID,
          estimatedLineTotal: 4.5,
          isChecked: false,
        },
        // Sin assignedToUserId explícito -> fallback al creador (EDITOR_ID)
        {
          userId: EDITOR_ID,
          expenseScope: 'personal',
          assignedToUserId: null,
          estimatedLineTotal: 7.25,
          isChecked: false,
        },
        // Ítem ya tachado -> debe ignorarse
        {
          userId: OWNER_ID,
          expenseScope: 'shared',
          assignedToUserId: null,
          estimatedLineTotal: 50.0,
          isChecked: true,
        },
        // Nota libre sin precio -> debe ignorarse
        {
          userId: EDITOR_ID,
          expenseScope: 'personal',
          assignedToUserId: EDITOR_ID,
          estimatedLineTotal: null,
          isChecked: false,
        },
      ],
      [ownerCollab, editorCollab],
    );

    expect(breakdown.sharedTotal).toBe(30);
    expect(breakdown.personalTotal).toBe(11.75);
    expect(breakdown.totalAmount).toBe(41.75);
    expect(breakdown.sharedItemsCount).toBe(2);
    expect(breakdown.personalItemsCount).toBe(2);
    expect(breakdown.participantCount).toBe(2);
    expect(breakdown.sharedSharePerMember).toBe(15);

    expect(breakdown.byMember).toHaveLength(2);
    expect(breakdown.byMember[0]).toMatchObject({
      userId: OWNER_ID,
      sharedQuota: 15,
      personalItemsCount: 1,
      personalTotal: 4.5,
      totalWithSharedQuota: 19.5,
    });
    expect(breakdown.byMember[1]).toMatchObject({
      userId: EDITOR_ID,
      sharedQuota: 15,
      personalItemsCount: 1,
      personalTotal: 7.25,
      totalWithSharedQuota: 22.25,
    });
  });

  it('conserva íntegro personalTotal si un antiguo miembro dejó ítems personales y soporta 3 miembros en optimizador', () => {
    const breakdown = computeOptimizerAllocationsExpenseBreakdown(
      [
        {
          expenseScope: 'shared',
          assignedToUserId: OWNER_ID,
          effectiveLineTotal: 27.0,
        },
        {
          expenseScope: 'personal',
          assignedToUserId: VIEWER_ID,
          effectiveLineTotal: 3.6,
        },
        {
          expenseScope: 'personal',
          assignedToUserId: FORMER_ID,
          effectiveLineTotal: 5.4,
        },
      ],
      [ownerCollab, editorCollab, viewerCollab],
    );

    expect(breakdown.participantCount).toBe(3);
    expect(breakdown.sharedTotal).toBe(27);
    expect(breakdown.sharedSharePerMember).toBe(9);
    expect(breakdown.personalTotal).toBe(9);
    expect(breakdown.totalAmount).toBe(36);

    const sumPersonal = breakdown.byMember.reduce(
      (acc, m) => acc + m.personalTotal,
      0,
    );
    expect(Math.round(sumPersonal * 100) / 100).toBe(breakdown.personalTotal);

    const former = breakdown.byMember.find((m) => m.userId === FORMER_ID);
    expect(former).toMatchObject({
      role: 'former_member',
      isActiveParticipant: false,
      sharedQuota: 0,
      personalTotal: 5.4,
      totalWithSharedQuota: 5.4,
    });
  });

  it('funciona con una sola persona (lista individual) sin dividir por cero', () => {
    const breakdown = computeHouseholdExpenseBreakdown({
      lines: [
        {
          expenseScope: 'shared',
          assignedToUserId: null,
          fallbackUserId: OWNER_ID,
          amount: 12.34,
        },
      ],
      collaborators: [ownerCollab],
    });

    expect(breakdown.participantCount).toBe(1);
    expect(breakdown.sharedSharePerMember).toBe(12.34);
    expect(breakdown.byMember[0].totalWithSharedQuota).toBe(12.34);
  });
});

describe('Operaciones CRUD colaborativas bajo RLS y Route Handler /api/lists/[id]/members', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key';
  });

  it('invita a un miembro por email vía RPC admin, rechaza duplicados (409) y bloquea no propietarios (403)', async () => {
    const membersStore: ShoppingListMember[] = [];

    const supabaseMock = {
      from: vi.fn((table: string) => {
        if (table === 'shopping_lists') {
          return {
            select: vi.fn(() => ({
              eq: vi.fn(() => ({
                maybeSingle: vi.fn().mockResolvedValue({
                  data: makeListRow(),
                  error: null,
                }),
              })),
            })),
            update: vi.fn(() => ({
              eq: vi.fn().mockResolvedValue({ error: null }),
            })),
          };
        }

        if (table === 'shopping_list_members') {
          return {
            select: vi.fn(() => ({
              eq: vi.fn((col1: string, val1: string) => {
                if (col1 === 'shopping_list_id') {
                  return {
                    eq: vi.fn((_col2: string, uid: string) => ({
                      maybeSingle: vi.fn().mockResolvedValue({
                        data:
                          membersStore.find((m) => m.user_id === uid) ?? null,
                        error: null,
                      }),
                    })),
                    order: vi.fn().mockResolvedValue({
                      data: [...membersStore],
                      error: null,
                    }),
                  };
                }
                return {
                  order: vi.fn().mockResolvedValue({
                    data: membersStore.filter((m) => m.user_id === val1),
                    error: null,
                  }),
                };
              }),
            })),
            insert: vi.fn((payload: { shopping_list_id: string; user_id: string; role: 'editor' | 'viewer' }) => {
              const row: ShoppingListMember = {
                id: `mem-${membersStore.length + 1}`,
                shopping_list_id: payload.shopping_list_id,
                user_id: payload.user_id,
                role: payload.role,
                created_at: '2026-12-05T11:00:00.000Z',
              };
              membersStore.push(row);
              return {
                select: vi.fn(() => ({
                  single: vi.fn().mockResolvedValue({ data: row, error: null }),
                })),
              };
            }),
          };
        }

        throw new Error(`Unexpected table: ${table}`);
      }),
    } as unknown as TypedSupabaseClient;

    const adminMock = {
      rpc: vi.fn((fn: string, args: Record<string, unknown>) => {
        if (fn === 'resolve_auth_user_by_email') {
          if (args.target_email === 'carlos@hogar.es') {
            return Promise.resolve({
              data: [
                {
                  user_id: EDITOR_ID,
                  email: 'carlos@hogar.es',
                  display_name: 'Carlos',
                },
              ],
              error: null,
            });
          }
          return Promise.resolve({ data: [], error: null });
        }
        if (fn === 'resolve_auth_users_brief') {
          return Promise.resolve({
            data: [
              {
                user_id: OWNER_ID,
                email: 'isabel@hogar.es',
                display_name: 'Isabel',
              },
              {
                user_id: EDITOR_ID,
                email: 'carlos@hogar.es',
                display_name: 'Carlos',
              },
            ],
            error: null,
          });
        }
        return Promise.resolve({ data: [], error: null });
      }),
    } as unknown as TypedSupabaseClient;

    // 1. Invitación correcta por email
    const invited = await inviteShoppingListMember(
      {
        actorUserId: OWNER_ID,
        listId: LIST_ID,
        email: 'Carlos@Hogar.es',
        role: 'editor',
      },
      { supabase: supabaseMock, adminSupabase: adminMock },
    );

    expect(invited.member).toMatchObject({
      userId: EDITOR_ID,
      role: 'editor',
      displayName: 'Carlos',
      email: 'carlos@hogar.es',
    });
    expect(invited.collaborators).toHaveLength(2);

    // 2. Duplicado -> 409
    await expect(
      inviteShoppingListMember(
        {
          actorUserId: OWNER_ID,
          listId: LIST_ID,
          email: 'carlos@hogar.es',
          role: 'viewer',
        },
        { supabase: supabaseMock, adminSupabase: adminMock },
      ),
    ).rejects.toMatchObject({ statusCode: 409 });

    // 3. Email inexistente -> 404
    await expect(
      inviteShoppingListMember(
        {
          actorUserId: OWNER_ID,
          listId: LIST_ID,
          email: 'nadie@hogar.es',
          role: 'viewer',
        },
        { supabase: supabaseMock, adminSupabase: adminMock },
      ),
    ).rejects.toMatchObject({ statusCode: 404 });

    // 4. Un editor no puede invitar -> 403
    await expect(
      inviteShoppingListMember(
        {
          actorUserId: EDITOR_ID,
          listId: LIST_ID,
          targetUserId: VIEWER_ID,
          role: 'viewer',
        },
        { supabase: supabaseMock, adminSupabase: adminMock },
      ),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('permite cambiar rol (editor <-> viewer), salir voluntariamente y bloquea expulsar al propietario', async () => {
    const membersStore: ShoppingListMember[] = [
      {
        id: 'mem-1',
        shopping_list_id: LIST_ID,
        user_id: EDITOR_ID,
        role: 'editor',
        created_at: '2026-12-05T10:00:00.000Z',
      },
    ];

    const supabaseMock = {
      from: vi.fn((table: string) => {
        if (table === 'shopping_lists') {
          return {
            select: vi.fn(() => ({
              eq: vi.fn(() => ({
                maybeSingle: vi.fn().mockResolvedValue({
                  data: makeListRow(),
                  error: null,
                }),
              })),
            })),
            update: vi.fn(() => ({
              eq: vi.fn().mockResolvedValue({ error: null }),
            })),
          };
        }

        if (table === 'shopping_list_members') {
          return {
            select: vi.fn(() => ({
              eq: vi.fn(() => ({
                order: vi.fn().mockResolvedValue({
                  data: [...membersStore],
                  error: null,
                }),
              })),
            })),
            update: vi.fn((patch: { role: 'editor' | 'viewer' }) => ({
              eq: vi.fn(() => ({
                eq: vi.fn((_col: string, uid: string) => ({
                  select: vi.fn(() => ({
                    maybeSingle: vi.fn().mockImplementation(async () => {
                      const target = membersStore.find((m) => m.user_id === uid);
                      if (!target) {
                        return { data: null, error: null };
                      }
                      target.role = patch.role;
                      return { data: target, error: null };
                    }),
                  })),
                })),
              })),
            })),
            delete: vi.fn(() => ({
              eq: vi.fn(() => ({
                eq: vi.fn((_col: string, uid: string) => ({
                  select: vi.fn().mockImplementation(async () => {
                    const idx = membersStore.findIndex((m) => m.user_id === uid);
                    if (idx === -1) {
                      return { data: [], error: null };
                    }
                    const [removed] = membersStore.splice(idx, 1);
                    return { data: [{ id: removed.id }], error: null };
                  }),
                })),
              })),
            })),
          };
        }

        throw new Error(`Unexpected table: ${table}`);
      }),
    } as unknown as TypedSupabaseClient;

    // Cambiar editor -> viewer
    const updated = await updateShoppingListMemberRole(
      {
        actorUserId: OWNER_ID,
        listId: LIST_ID,
        targetUserId: EDITOR_ID,
        role: 'viewer',
      },
      { supabase: supabaseMock, adminSupabase: null },
    );
    expect(
      updated.collaborators.find((c) => c.userId === EDITOR_ID)?.role,
    ).toBe('viewer');

    // No se puede expulsar al propietario -> 400
    await expect(
      removeShoppingListMember(
        {
          actorUserId: OWNER_ID,
          listId: LIST_ID,
          targetUserId: OWNER_ID,
        },
        { supabase: supabaseMock, adminSupabase: null },
      ),
    ).rejects.toMatchObject({ statusCode: 400 });

    // Un miembro puede salir voluntariamente de la lista
    const left = await removeShoppingListMember(
      {
        actorUserId: EDITOR_ID,
        listId: LIST_ID,
      },
      { supabase: supabaseMock, adminSupabase: null },
    );
    expect(left).toEqual({ removedUserId: EDITOR_ID, leftList: true });

    const remaining = await listShoppingListCollaborators(
      { userId: OWNER_ID, listId: LIST_ID },
      { supabase: supabaseMock, adminSupabase: null },
    );
    expect(remaining.collaborators).toHaveLength(1);
    expect(remaining.isOwner).toBe(true);
  });

  it('Route Handler /api/lists/[id]/members devuelve 401 sin sesión y 200 con Cache-Control: no-store autenticado', async () => {
    vi.mocked(getOptionalUser).mockResolvedValue(null);

    const unauthGet = await membersGet(
      new Request(`http://localhost/api/lists/${LIST_ID}/members`),
      { params: Promise.resolve({ id: LIST_ID }) },
    );
    expect(unauthGet.status).toBe(401);
    expect(unauthGet.headers.get('Cache-Control')).toBe('no-store');
    expect(await unauthGet.json()).toMatchObject({
      loginUrl: '/login?next=/listas',
    });

    const unauthPost = await membersPost(
      new Request(`http://localhost/api/lists/${LIST_ID}/members`, {
        method: 'POST',
        body: JSON.stringify({ email: 'carlos@hogar.es', role: 'editor' }),
      }),
      { params: Promise.resolve({ id: LIST_ID }) },
    );
    expect(unauthPost.status).toBe(401);

    const unauthPatch = await membersPatch(
      new Request(`http://localhost/api/lists/${LIST_ID}/members`, {
        method: 'PATCH',
        body: JSON.stringify({ userId: EDITOR_ID, role: 'viewer' }),
      }),
      { params: Promise.resolve({ id: LIST_ID }) },
    );
    expect(unauthPatch.status).toBe(401);

    const unauthDelete = await membersDelete(
      new Request(
        `http://localhost/api/lists/${LIST_ID}/members?userId=${EDITOR_ID}`,
        { method: 'DELETE' },
      ),
      { params: Promise.resolve({ id: LIST_ID }) },
    );
    expect(unauthDelete.status).toBe(401);

    // Autenticado: GET devuelve colaboradores y Cache-Control: no-store
    vi.mocked(getOptionalUser).mockResolvedValue({
      id: OWNER_ID,
      email: 'isabel@hogar.es',
    } as never);

    const supabaseStub = {
      from: vi.fn((table: string) => {
        if (table === 'shopping_lists') {
          return {
            select: vi.fn(() => ({
              eq: vi.fn(() => ({
                maybeSingle: vi.fn().mockResolvedValue({
                  data: makeListRow(),
                  error: null,
                }),
              })),
            })),
          };
        }
        if (table === 'shopping_list_members') {
          return {
            select: vi.fn(() => ({
              eq: vi.fn(() => ({
                order: vi.fn().mockResolvedValue({ data: [], error: null }),
              })),
            })),
          };
        }
        throw new Error(`Unexpected table: ${table}`);
      }),
    } as unknown as TypedSupabaseClient;

    vi.mocked(createSupabaseServerClient).mockResolvedValue(
      supabaseStub as never,
    );

    const okGet = await membersGet(
      new Request(`http://localhost/api/lists/${LIST_ID}/members`),
      { params: Promise.resolve({ id: LIST_ID }) },
    );
    expect(okGet.status).toBe(200);
    expect(okGet.headers.get('Cache-Control')).toBe('no-store');
    const json = (await okGet.json()) as {
      collaborators: ShoppingListCollaborator[];
      currentUserRole: string;
      canEdit: boolean;
      isOwner: boolean;
    };
    expect(json.currentUserRole).toBe('owner');
    expect(json.canEdit).toBe(true);
    expect(json.isOwner).toBe(true);
    expect(json.collaborators).toHaveLength(1);
  });
});
