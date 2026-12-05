import { NextResponse } from 'next/server';
import { createSupabaseServerClient, getOptionalUser } from '@/lib/auth';
import {
  inviteShoppingListMember,
  isValidUuid,
  ListCollaborationError,
  listShoppingListCollaborators,
  removeShoppingListMember,
  updateShoppingListMemberRole,
} from '@/lib/list-collaboration-service';
import { isSupabaseConfigured, type ShoppingListRole } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

type RouteContext = {
  params: Promise<{ id: string }>;
};

function mapErrorResponse(error: unknown, fallbackMessage: string) {
  if (error instanceof ListCollaborationError) {
    return NextResponse.json(
      { error: error.message },
      { status: error.statusCode, headers: NO_STORE_HEADERS },
    );
  }
  const message = error instanceof Error ? error.message : fallbackMessage;
  return NextResponse.json(
    { error: message },
    { status: 500, headers: NO_STORE_HEADERS },
  );
}

export async function GET(_request: Request, context: RouteContext) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: 'Supabase no está configurado en el servidor.' },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const user = await getOptionalUser();
  if (!user) {
    return NextResponse.json(
      {
        error: 'Inicia sesión para consultar los miembros de esta lista.',
        loginUrl: '/login?next=/listas',
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const { id } = await context.params;
  if (!isValidUuid(id)) {
    return NextResponse.json(
      { error: 'Identificador de lista inválido.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const supabase = await createSupabaseServerClient();
    const result = await listShoppingListCollaborators(
      { userId: user.id, listId: id },
      { supabase, currentUserEmail: user.email ?? null },
    );

    return NextResponse.json(
      {
        collaborators: result.collaborators,
        currentUserRole: result.currentUserRole,
        canEdit: result.canEdit,
        isOwner: result.isOwner,
      },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (error: unknown) {
    return mapErrorResponse(error, 'Error consultando los miembros de la lista.');
  }
}

type InviteMemberBody = {
  email?: string;
  userId?: string;
  role?: ShoppingListRole | string;
};

export async function POST(request: Request, context: RouteContext) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: 'Supabase no está configurado en el servidor.' },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const user = await getOptionalUser();
  if (!user) {
    return NextResponse.json(
      {
        error: 'Inicia sesión para invitar miembros a esta lista.',
        loginUrl: '/login?next=/listas',
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const { id } = await context.params;
  if (!isValidUuid(id)) {
    return NextResponse.json(
      { error: 'Identificador de lista inválido.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  let body: InviteMemberBody;
  try {
    body = (await request.json()) as InviteMemberBody;
  } catch {
    return NextResponse.json(
      { error: 'Cuerpo JSON inválido.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const supabase = await createSupabaseServerClient();
    const result = await inviteShoppingListMember(
      {
        actorUserId: user.id,
        listId: id,
        email: body.email,
        targetUserId: body.userId,
        role: body.role,
      },
      { supabase, currentUserEmail: user.email ?? null },
    );

    return NextResponse.json(
      {
        member: result.member,
        collaborators: result.collaborators,
      },
      { status: 201, headers: NO_STORE_HEADERS },
    );
  } catch (error: unknown) {
    return mapErrorResponse(error, 'Error invitando al miembro a la lista.');
  }
}

type PatchMemberBody = {
  userId?: string;
  role?: ShoppingListRole | string;
};

export async function PATCH(request: Request, context: RouteContext) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: 'Supabase no está configurado en el servidor.' },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const user = await getOptionalUser();
  if (!user) {
    return NextResponse.json(
      {
        error: 'Inicia sesión para modificar permisos de la lista.',
        loginUrl: '/login?next=/listas',
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const { id } = await context.params;
  if (!isValidUuid(id)) {
    return NextResponse.json(
      { error: 'Identificador de lista inválido.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  let body: PatchMemberBody;
  try {
    body = (await request.json()) as PatchMemberBody;
  } catch {
    return NextResponse.json(
      { error: 'Cuerpo JSON inválido.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  if (!body.userId) {
    return NextResponse.json(
      { error: 'Indica userId para actualizar el rol del miembro.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const supabase = await createSupabaseServerClient();
    const result = await updateShoppingListMemberRole(
      {
        actorUserId: user.id,
        listId: id,
        targetUserId: body.userId,
        role: body.role ?? 'editor',
      },
      { supabase, currentUserEmail: user.email ?? null },
    );

    return NextResponse.json(
      { collaborators: result.collaborators },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (error: unknown) {
    return mapErrorResponse(error, 'Error actualizando el rol del miembro.');
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: 'Supabase no está configurado en el servidor.' },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const user = await getOptionalUser();
  if (!user) {
    return NextResponse.json(
      {
        error: 'Inicia sesión para gestionar los miembros de la lista.',
        loginUrl: '/login?next=/listas',
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const { id } = await context.params;
  if (!isValidUuid(id)) {
    return NextResponse.json(
      { error: 'Identificador de lista inválido.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const { searchParams } = new URL(request.url);
  const targetUserId = searchParams.get('userId') ?? undefined;

  try {
    const supabase = await createSupabaseServerClient();
    const removal = await removeShoppingListMember(
      {
        actorUserId: user.id,
        listId: id,
        targetUserId,
      },
      { supabase, currentUserEmail: user.email ?? null },
    );

    if (removal.leftList) {
      return NextResponse.json(
        { deleted: true, leftList: true, removedUserId: removal.removedUserId },
        { status: 200, headers: NO_STORE_HEADERS },
      );
    }

    const refreshed = await listShoppingListCollaborators(
      { userId: user.id, listId: id },
      { supabase, currentUserEmail: user.email ?? null },
    );

    return NextResponse.json(
      {
        deleted: true,
        leftList: false,
        removedUserId: removal.removedUserId,
        collaborators: refreshed.collaborators,
      },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (error: unknown) {
    return mapErrorResponse(error, 'Error eliminando al miembro de la lista.');
  }
}
