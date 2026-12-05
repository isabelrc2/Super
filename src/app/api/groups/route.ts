import { NextResponse } from 'next/server';
import { createSupabaseServerClient, getOptionalUser } from '@/lib/auth';
import {
  createCustomCategory,
  CustomCategoryServiceError,
  listUserCustomCategories,
  listUserExclusions,
  upsertCategoryItem,
  type CustomCategoryInput,
} from '@/lib/custom-categories-service';
import { DEFAULT_POSTAL_CODE, isValidPostalCode } from '@/lib/search-service';
import { isSupabaseConfigured } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

function mapErrorResponse(error: unknown, fallbackMessage: string) {
  if (error instanceof CustomCategoryServiceError) {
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

export async function GET(request: Request) {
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
        error: 'Inicia sesión para consultar tus grupos de sustitutos.',
        loginUrl: '/login?next=/grupos',
      },
      { status: 401, headers: NO_STORE_HEADERS },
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
    const [groups, exclusions] = await Promise.all([
      listUserCustomCategories(user.id, { postalCode: rawCp }, { supabase }),
      listUserExclusions(user.id, { supabase }),
    ]);

    return NextResponse.json(
      { postalCode: rawCp, groups, exclusions },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (error: unknown) {
    return mapErrorResponse(error, 'Error cargando los grupos de sustitutos.');
  }
}

type CreateGroupPayload = CustomCategoryInput & {
  initialProduct?: {
    productId: string;
    qualityTier?: 1 | 2 | 3;
    maxAcceptableUnitPrice?: number | string | null;
    notes?: string | null;
  };
};

export async function POST(request: Request) {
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
        error: 'Inicia sesión para crear grupos de sustitutos.',
        loginUrl: '/login?next=/',
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  let body: CreateGroupPayload;
  try {
    body = (await request.json()) as CreateGroupPayload;
  } catch {
    return NextResponse.json(
      { error: 'Cuerpo JSON inválido.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const supabase = await createSupabaseServerClient();
    const category = await createCustomCategory(user.id, body, { supabase });

    let initialItem = null;
    if (body.initialProduct?.productId) {
      initialItem = await upsertCategoryItem(
        user.id,
        category.id,
        body.initialProduct,
        { supabase },
      );
    }

    return NextResponse.json(
      { group: category, initialItem },
      { status: 201, headers: NO_STORE_HEADERS },
    );
  } catch (error: unknown) {
    return mapErrorResponse(error, 'Error creando el grupo de sustitutos.');
  }
}
