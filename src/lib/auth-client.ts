import { createBrowserClient } from '@supabase/ssr';
import type { Database } from '@/types/database';

function getPublicSupabaseConfig(): { url: string; anonKey: string } {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!url || !anonKey) {
    throw new Error(
      'Falta configurar NEXT_PUBLIC_SUPABASE_URL y NEXT_PUBLIC_SUPABASE_ANON_KEY.',
    );
  }

  return { url, anonKey };
}

/**
 * Crea un cliente Supabase para Client Components utilizando `@supabase/ssr`.
 */
export function createSupabaseBrowserClient() {
  const { url, anonKey } = getPublicSupabaseConfig();
  return createBrowserClient<Database>(url, anonKey);
}

/**
 * Valida que una ruta de redirección tras login sea interna y segura (evita open-redirect).
 */
export function sanitizeNextPath(
  nextParam: string | null | undefined,
  fallback = '/ofertas',
): string {
  if (!nextParam) {
    return fallback;
  }
  const trimmed = nextParam.trim();
  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.startsWith('/\\') ||
    /[\r\n]/.test(trimmed)
  ) {
    return fallback;
  }
  return trimmed;
}
