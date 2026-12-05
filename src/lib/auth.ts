import { createServerClient } from '@supabase/ssr';
import type { User } from '@supabase/supabase-js';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { NextResponse, type NextRequest } from 'next/server';
import {
  createSupabaseBrowserClient,
  sanitizeNextPath,
} from '@/lib/auth-client';
import { isSupabaseConfigured } from '@/lib/supabase';
import type { Database } from '@/types/database';

export { createSupabaseBrowserClient, sanitizeNextPath };

function getPublicSupabaseEnv(): { url: string; anonKey: string } {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL;
  const anonKey =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? process.env.SUPABASE_ANON_KEY;

  if (!url || !anonKey) {
    throw new Error(
      'Missing Supabase configuration: set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY.',
    );
  }

  return { url, anonKey };
}

/**
 * Crea un cliente Supabase para Server Components y Route Handlers (Next.js 15 async `cookies()`).
 */
export async function createSupabaseServerClient() {
  const { url, anonKey } = getPublicSupabaseEnv();
  const cookieStore = await cookies();

  return createServerClient<Database>(url, anonKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // En Server Components de solo lectura `cookies().set` puede lanzar; el middleware refresca la sesión.
        }
      },
    },
  });
}

/**
 * Devuelve el usuario autenticado actual o `null` sin lanzar error.
 * Clave para la autenticación progresiva en rutas públicas (`/`, `/ofertas`, `/escaner`).
 */
export async function getOptionalUser(): Promise<User | null> {
  if (!isSupabaseConfigured()) {
    return null;
  }

  try {
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.auth.getUser();
    if (error) {
      return null;
    }
    return data.user ?? null;
  } catch {
    return null;
  }
}

/**
 * Exige usuario autenticado para rutas privadas (p. ej. `/grupos`, `/listas`)
 * redirigiendo a `/login?next=...` en caso contrario.
 */
export async function requireUser(redirectPath = '/'): Promise<User> {
  const user = await getOptionalUser();
  if (!user) {
    const safeNext = sanitizeNextPath(redirectPath, '/');
    redirect(`/login?next=${encodeURIComponent(safeNext)}`);
  }
  return user;
}

/**
 * Refresca las cookies de sesión de Supabase Auth en Next.js Middleware
 * sin bloquear el acceso a rutas públicas.
 */
export async function updateSupabaseSession(
  request: NextRequest,
): Promise<NextResponse> {
  let response = NextResponse.next({
    request: {
      headers: request.headers,
    },
  });

  if (!isSupabaseConfigured()) {
    return response;
  }

  try {
    const { url, anonKey } = getPublicSupabaseEnv();
    const supabase = createServerClient<Database>(url, anonKey, {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          for (const { name, value } of cookiesToSet) {
            request.cookies.set(name, value);
          }
          response = NextResponse.next({
            request: {
              headers: request.headers,
            },
          });
          for (const { name, value, options } of cookiesToSet) {
            response.cookies.set(name, value, options);
          }
        },
      },
    });

    await supabase.auth.getUser();
  } catch {
    // Nunca interrumpir la navegación pública si falla el refresco de sesión.
  }

  return response;
}
