import BarcodeScanner from '@/components/BarcodeScanner';
import { getOptionalUser } from '@/lib/auth';
import {
  isValidEanCode,
  lookupProductByEan,
  normalizeEanCode,
  type EanLookupResult,
} from '@/lib/ean-scanner-service';
import { DEFAULT_POSTAL_CODE, isValidPostalCode } from '@/lib/search-service';
import { isSupabaseConfigured } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

type PageSearchParams = Promise<{
  cp?: string | string[];
  ean?: string | string[];
}>;

function pickFirst(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function ScannerPage({
  searchParams,
}: {
  searchParams: PageSearchParams;
}) {
  const resolved = await searchParams;
  const rawCp = pickFirst(resolved.cp)?.trim();
  const rawEan = pickFirst(resolved.ean)?.trim() ?? '';

  const postalCode =
    rawCp && isValidPostalCode(rawCp) ? rawCp : DEFAULT_POSTAL_CODE;
  const normalizedEan = rawEan ? normalizeEanCode(rawEan) : '';

  const supabaseConfigured = isSupabaseConfigured();
  const user = await getOptionalUser();

  let initialResult: EanLookupResult | null = null;
  let initialError: string | null = null;

  if (normalizedEan) {
    if (!isValidEanCode(normalizedEan)) {
      initialError =
        'Código EAN inválido en la URL. Introduce entre 8 y 14 dígitos numéricos.';
    } else if (supabaseConfigured) {
      try {
        initialResult = await lookupProductByEan({
          ean: normalizedEan,
          postalCode,
        });
      } catch (error: unknown) {
        initialError =
          error instanceof Error
            ? error.message
            : 'No se pudo consultar el código de barras en Supabase.';
      }
    }
  }

  return (
    <main className="min-h-screen">
      <BarcodeScanner
        initialPostalCode={postalCode}
        initialEan={normalizedEan}
        initialResult={initialResult}
        initialError={initialError}
        supabaseConfigured={supabaseConfigured}
        isAuthenticated={Boolean(user)}
      />
    </main>
  );
}
