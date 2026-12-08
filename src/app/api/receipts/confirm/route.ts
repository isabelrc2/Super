import { NextResponse } from 'next/server';
import { createSupabaseServerClient, getOptionalUser } from '@/lib/auth';
import {
  confirmReceiptUpload,
  deleteUserReceiptUpload,
  ReceiptServiceError,
  type ConfirmedReceiptLineInput,
} from '@/lib/receipt-ocr-service';
import {
  isSupabaseAdminConfigured,
  isSupabaseConfigured,
  type ReceiptSourceType,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

type ConfirmReceiptBody = {
  supermarketSlug?: string;
  postalCode?: string;
  purchaseDate?: string;
  sourceType?: ReceiptSourceType | string;
  itemsDetected?: number;
  lines?: ConfirmedReceiptLineInput[];
};

export async function POST(request: Request) {
  if (!isSupabaseConfigured() || !isSupabaseAdminConfigured()) {
    return NextResponse.json(
      { error: 'Supabase no está configurado completamente en el servidor.' },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const user = await getOptionalUser();
  if (!user) {
    return NextResponse.json(
      {
        error: 'Inicia sesión para confirmar y guardar los precios del ticket.',
        loginUrl: '/login?next=/tickets',
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  let body: ConfirmReceiptBody;
  try {
    body = (await request.json()) as ConfirmReceiptBody;
  } catch {
    return NextResponse.json(
      { error: 'Cuerpo JSON inválido.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const userSupabase = await createSupabaseServerClient();
    const result = await confirmReceiptUpload(
      {
        userId: user.id,
        supermarketSlug: body.supermarketSlug ?? '',
        postalCode: body.postalCode,
        purchaseDate: body.purchaseDate,
        sourceType: body.sourceType,
        itemsDetected: body.itemsDetected,
        lines: Array.isArray(body.lines) ? body.lines : [],
      },
      { userSupabase },
    );

    return NextResponse.json(result, {
      status: 200,
      headers: NO_STORE_HEADERS,
    });
  } catch (error: unknown) {
    if (error instanceof ReceiptServiceError) {
      return NextResponse.json(
        {
          error: error.message,
          code: error.code,
          ...(error.details ? { details: error.details } : {}),
        },
        { status: error.statusCode, headers: NO_STORE_HEADERS },
      );
    }

    const message =
      error instanceof Error
        ? error.message
        : 'Error inesperado guardando los precios del ticket.';
    return NextResponse.json(
      { error: message },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}

export async function DELETE(request: Request) {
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
        error: 'Inicia sesión para eliminar un ticket de tu historial.',
        loginUrl: '/login?next=/tickets',
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const { searchParams } = new URL(request.url);
  const id = searchParams.get('id')?.trim() ?? '';

  try {
    const userSupabase = await createSupabaseServerClient();
    await deleteUserReceiptUpload(id, { supabase: userSupabase });
    return NextResponse.json(
      { deleted: true, id },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (error: unknown) {
    if (error instanceof ReceiptServiceError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.statusCode, headers: NO_STORE_HEADERS },
      );
    }
    const message =
      error instanceof Error
        ? error.message
        : 'Error inesperado eliminando el ticket.';
    return NextResponse.json(
      { error: message },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}
