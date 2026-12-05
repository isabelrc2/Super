import { NextResponse } from 'next/server';
import { createSupabaseServerClient, getOptionalUser } from '@/lib/auth';
import {
  applyBasketOptimizationAssignment,
  fetchListOptimizationData,
  isValidUuid,
  updateUserOptimizerPreferences,
  type ItemSupermarketAssignment,
  type OptimizerPreferences,
  type OptimizerPreferencesInput,
} from '@/lib/basket-optimizer';
import { DEFAULT_POSTAL_CODE, isValidPostalCode } from '@/lib/search-service';
import { ShoppingListServiceError } from '@/lib/shopping-lists-service';
import { isSupabaseConfigured } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

type RouteContext = {
  params: Promise<{ id: string }>;
};

function mapErrorResponse(error: unknown, fallbackMessage: string) {
  if (error instanceof ShoppingListServiceError) {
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

function parseQueryOverrides(
  searchParams: URLSearchParams,
): Partial<OptimizerPreferences> {
  const overrides: Partial<OptimizerPreferences> = {};

  const preferFavorites = searchParams.get('preferFavorites');
  if (preferFavorites === 'true' || preferFavorites === 'false') {
    overrides.preferFavoritesBias = preferFavorites === 'true';
  }

  const rawMinSplit = searchParams.get('minSplitSavings');
  if (rawMinSplit !== null && rawMinSplit.trim() !== '') {
    const parsed = Number(rawMinSplit);
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 500) {
      overrides.minSplitSavingsEur = parsed;
    }
  }

  const rawMaxStores = searchParams.get('maxStores');
  if (rawMaxStores !== null && rawMaxStores.trim() !== '') {
    const parsed = Number(rawMaxStores);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 5) {
      overrides.maxStoresPerTrip = parsed;
    }
  }

  const rawCards = searchParams.get('cards');
  if (rawCards !== null) {
    overrides.loyaltyCards = rawCards
      .split(',')
      .map((c) => c.trim().toLowerCase())
      .filter(Boolean);
  }

  const rawPreferredStores = searchParams.get('preferredStores');
  if (rawPreferredStores !== null) {
    overrides.preferredSupermarketIds = rawPreferredStores
      .split(',')
      .map((id) => id.trim())
      .filter((id) => isValidUuid(id));
  }

  return overrides;
}

export async function GET(request: Request, context: RouteContext) {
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
        error: 'Inicia sesión para optimizar tu cesta.',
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
  const rawCp = (searchParams.get('cp') ?? DEFAULT_POSTAL_CODE).trim();
  if (!isValidPostalCode(rawCp)) {
    return NextResponse.json(
      {
        error:
          'Código postal inválido. Introduce exactamente 5 dígitos numéricos (ej. 28010).',
      },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const supabase = await createSupabaseServerClient();
    const overrides = parseQueryOverrides(searchParams);
    const data = await fetchListOptimizationData(
      {
        userId: user.id,
        listId: id,
        postalCode: rawCp,
        currentUserEmail: user.email ?? null,
        overrides,
      },
      { supabase },
    );

    if (!data) {
      return NextResponse.json(
        { error: 'Lista de compra no encontrada.' },
        { status: 404, headers: NO_STORE_HEADERS },
      );
    }

    return NextResponse.json(data, {
      status: 200,
      headers: NO_STORE_HEADERS,
    });
  } catch (error: unknown) {
    return mapErrorResponse(error, 'Error calculando la cesta óptima.');
  }
}

type OptimizePostBody =
  | {
      action: 'save_preferences';
      postalCode?: string;
      preferFavoritesBias?: boolean;
      loyaltyCards?: string[];
      minSplitSavingsEur?: number | string;
      maxStoresPerTrip?: number | string;
      preferredSupermarketIds?: string[];
    }
  | {
      action: 'apply_assignment';
      postalCode?: string;
      preferFavoritesBias?: boolean;
      assignments?: ItemSupermarketAssignment[];
    }
  | {
      action: 'lock_item';
      postalCode?: string;
      preferFavoritesBias?: boolean;
      itemId?: string;
      supermarketId?: string | null;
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
        error: 'Inicia sesión para guardar cambios en la optimización.',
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

  let body: OptimizePostBody;
  try {
    body = (await request.json()) as OptimizePostBody;
  } catch {
    return NextResponse.json(
      { error: 'Cuerpo JSON inválido.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const postalCode =
    body.postalCode && isValidPostalCode(body.postalCode)
      ? body.postalCode.trim()
      : DEFAULT_POSTAL_CODE;

  try {
    const supabase = await createSupabaseServerClient();

    if (body.action === 'save_preferences') {
      const prefsInput: OptimizerPreferencesInput = {
        loyaltyCards: body.loyaltyCards,
        minSplitSavingsEur: body.minSplitSavingsEur,
        maxStoresPerTrip: body.maxStoresPerTrip,
        preferredSupermarketIds: body.preferredSupermarketIds,
      };
      await updateUserOptimizerPreferences(user.id, prefsInput, { supabase });

      const data = await fetchListOptimizationData(
        {
          userId: user.id,
          listId: id,
          postalCode,
          currentUserEmail: user.email ?? null,
          overrides:
            body.preferFavoritesBias !== undefined
              ? { preferFavoritesBias: body.preferFavoritesBias }
              : undefined,
        },
        { supabase },
      );

      return NextResponse.json(
        { ok: true, data },
        { status: 200, headers: NO_STORE_HEADERS },
      );
    }

    if (body.action === 'apply_assignment') {
      const result = await applyBasketOptimizationAssignment(
        user.id,
        id,
        body.assignments ?? [],
        { supabase },
      );

      const data = await fetchListOptimizationData(
        {
          userId: user.id,
          listId: id,
          postalCode,
          currentUserEmail: user.email ?? null,
          overrides:
            body.preferFavoritesBias !== undefined
              ? { preferFavoritesBias: body.preferFavoritesBias }
              : undefined,
        },
        { supabase },
      );

      return NextResponse.json(
        { ok: true, updatedCount: result.updatedCount, data },
        { status: 200, headers: NO_STORE_HEADERS },
      );
    }

    if (body.action === 'lock_item') {
      if (!body.itemId) {
        return NextResponse.json(
          { error: 'Indica itemId para fijar o liberar el supermercado.' },
          { status: 400, headers: NO_STORE_HEADERS },
        );
      }
      const result = await applyBasketOptimizationAssignment(
        user.id,
        id,
        [
          {
            itemId: body.itemId,
            supermarketId: body.supermarketId ?? null,
          },
        ],
        { supabase },
      );

      const data = await fetchListOptimizationData(
        {
          userId: user.id,
          listId: id,
          postalCode,
          currentUserEmail: user.email ?? null,
          overrides:
            body.preferFavoritesBias !== undefined
              ? { preferFavoritesBias: body.preferFavoritesBias }
              : undefined,
        },
        { supabase },
      );

      return NextResponse.json(
        { ok: true, updatedCount: result.updatedCount, data },
        { status: 200, headers: NO_STORE_HEADERS },
      );
    }

    return NextResponse.json(
      { error: 'Acción de optimización no reconocida.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  } catch (error: unknown) {
    return mapErrorResponse(error, 'Error aplicando los cambios de optimización.');
  }
}
