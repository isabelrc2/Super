import { NextResponse } from 'next/server';
import { getOptionalUser } from '@/lib/auth';
import {
  MAX_RECEIPT_FILE_BYTES,
  parseAndMatchReceipt,
  ReceiptServiceError,
} from '@/lib/receipt-ocr-service';
import {
  isSupabaseAdminConfigured,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'text/plain',
]);

type ParseJsonBody = {
  rawText?: string;
  fileBase64?: string;
  mimeType?: string;
  fileName?: string;
  supermarketSlug?: string | null;
  postalCode?: string | null;
  purchaseDate?: string | null;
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
        error: 'Inicia sesión para analizar y subir tus tickets.',
        loginUrl: '/login?next=/tickets',
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const contentType = request.headers.get('content-type')?.toLowerCase() ?? '';

  try {
    let rawText: string | null = null;
    let fileBytes: Uint8Array | null = null;
    let mimeType: string | null = null;
    let fileName: string | null = null;
    let supermarketSlug: string | null = null;
    let postalCode: string | null = null;
    let purchaseDate: string | null = null;

    if (contentType.includes('multipart/form-data')) {
      const formData = await request.formData();
      const fileEntry = formData.get('file');
      rawText =
        typeof formData.get('rawText') === 'string'
          ? (formData.get('rawText') as string)
          : null;
      supermarketSlug =
        typeof formData.get('supermarketSlug') === 'string'
          ? (formData.get('supermarketSlug') as string)
          : null;
      postalCode =
        typeof formData.get('postalCode') === 'string'
          ? (formData.get('postalCode') as string)
          : null;
      purchaseDate =
        typeof formData.get('purchaseDate') === 'string'
          ? (formData.get('purchaseDate') as string)
          : null;

      if (fileEntry instanceof File && fileEntry.size > 0) {
        if (fileEntry.size > MAX_RECEIPT_FILE_BYTES) {
          return NextResponse.json(
            { error: 'El archivo supera el tamaño máximo permitido (6 MB).' },
            { status: 413, headers: NO_STORE_HEADERS },
          );
        }
        const normalizedMime = fileEntry.type.trim().toLowerCase();
        if (normalizedMime && !ALLOWED_MIME_TYPES.has(normalizedMime)) {
          return NextResponse.json(
            {
              error:
                'Formato no soportado. Sube un ticket en PDF, JPG, PNG, WEBP o TXT.',
            },
            { status: 400, headers: NO_STORE_HEADERS },
          );
        }
        const arrayBuf = await fileEntry.arrayBuffer();
        fileBytes = new Uint8Array(arrayBuf);
        mimeType = normalizedMime || null;
        fileName = fileEntry.name || null;
      }
    } else {
      let body: ParseJsonBody;
      try {
        body = (await request.json()) as ParseJsonBody;
      } catch {
        return NextResponse.json(
          { error: 'Cuerpo JSON inválido.' },
          { status: 400, headers: NO_STORE_HEADERS },
        );
      }

      rawText = body.rawText ?? null;
      mimeType = body.mimeType?.trim().toLowerCase() ?? null;
      fileName = body.fileName ?? null;
      supermarketSlug = body.supermarketSlug ?? null;
      postalCode = body.postalCode ?? null;
      purchaseDate = body.purchaseDate ?? null;

      if (body.fileBase64) {
        const cleanB64 = body.fileBase64.replace(/^data:[^;]+;base64,/, '');
        const decoded = Buffer.from(cleanB64, 'base64');
        if (decoded.byteLength > MAX_RECEIPT_FILE_BYTES) {
          return NextResponse.json(
            { error: 'El archivo supera el tamaño máximo permitido (6 MB).' },
            { status: 413, headers: NO_STORE_HEADERS },
          );
        }
        fileBytes = Uint8Array.from(decoded);
      }
    }

    const parsed = await parseAndMatchReceipt({
      rawText,
      fileBytes,
      mimeType,
      fileName,
      supermarketSlug,
      postalCode,
      purchaseDate,
    });

    return NextResponse.json(parsed, {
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
        : 'Error inesperado analizando el ticket.';
    return NextResponse.json(
      { error: message },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}
