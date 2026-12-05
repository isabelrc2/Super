import Link from 'next/link';
import LoginForm from '@/components/LoginForm';
import {
  createSupabaseServerClient,
  getOptionalUser,
  sanitizeNextPath,
} from '@/lib/auth';
import { isSupabaseConfigured } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

type SearchParams = Promise<{
  next?: string | string[];
  error?: string | string[];
}>;

function pickFirst(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const resolved = await searchParams;
  const nextPath = sanitizeNextPath(pickFirst(resolved.next), '/ofertas');
  const initialError = pickFirst(resolved.error) ?? null;

  const supabaseConfigured = isSupabaseConfigured();
  const user = await getOptionalUser();

  let defaultPostalCode = '28010';
  if (user && supabaseConfigured) {
    try {
      const supabase = await createSupabaseServerClient();
      const { data } = await supabase
        .from('user_profiles')
        .select('default_postal_code')
        .eq('user_id', user.id)
        .maybeSingle();
      if (data?.default_postal_code) {
        defaultPostalCode = data.default_postal_code;
      }
    } catch {
      // Usar CP por defecto si aún no se cargó el perfil.
    }
  }

  return (
    <main className="mx-auto max-w-4xl px-4 py-10 sm:px-6 lg:px-8">
      <div className="grid gap-8 lg:grid-cols-[1.05fr_1fr] lg:items-start">
        <section className="space-y-4">
          <span className="inline-flex items-center rounded-full bg-emerald-50 px-3 py-1 text-[11px] font-semibold uppercase tracking-widest text-emerald-800 ring-1 ring-emerald-600/20">
            Autenticación progresiva
          </span>
          <h1 className="font-serif text-3xl font-semibold tracking-tight text-stone-900">
            Tu radar personal de precios y compra inteligente
          </h1>
          <p className="text-sm leading-relaxed text-stone-600">
            El comparador principal y las pestañas públicas de{' '}
            <strong className="font-semibold text-stone-800">
              Mercado general
            </strong>{' '}
            y{' '}
            <strong className="font-semibold text-stone-800">
              Alertas de reduflación
            </strong>{' '}
            funcionan siempre sin registro. Inicia sesión solo cuando quieras
            guardar tus alertas, grupos de sustitutos o listas colaborativas.
          </p>

          <ul className="space-y-2.5 rounded-2xl border border-stone-200 bg-white p-4 text-xs text-stone-600">
            <li className="flex items-start gap-2">
              <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-600" />
              <span>
                <strong className="text-stone-900">Tus bajadas hoy:</strong>{' '}
                seguimiento personalizado de productos y objetivos de precio
                unitario.
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-600" />
              <span>
                <strong className="text-stone-900">Perfil automático:</strong>{' '}
                tu código postal y preferencias de cesta se inicializan al crear
                tu cuenta con aislamiento RLS.
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-600" />
              <span>
                <strong className="text-stone-900">
                  Sin bloqueos al navegar:
                </strong>{' '}
                puedes volver al{' '}
                <Link
                  href="/"
                  className="font-semibold text-stone-900 underline decoration-stone-300 underline-offset-2"
                >
                  comparador
                </Link>{' '}
                o al{' '}
                <Link
                  href="/ofertas"
                  className="font-semibold text-stone-900 underline decoration-stone-300 underline-offset-2"
                >
                  radar de ofertas
                </Link>{' '}
                en cualquier momento.
              </span>
            </li>
          </ul>
        </section>

        <section>
          {!supabaseConfigured ? (
            <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900">
              Configura{' '}
              <code className="font-mono text-xs">
                NEXT_PUBLIC_SUPABASE_URL
              </code>{' '}
              y{' '}
              <code className="font-mono text-xs">
                NEXT_PUBLIC_SUPABASE_ANON_KEY
              </code>{' '}
              para activar Supabase Auth.
            </div>
          ) : user ? (
            <div className="rounded-2xl border border-emerald-200 bg-white p-6 shadow-xs">
              <p className="text-xs font-semibold uppercase tracking-wider text-emerald-700">
                Sesión activa
              </p>
              <p className="mt-2 font-mono text-sm font-medium text-stone-900">
                {user.email}
              </p>
              <p className="mt-1 text-xs text-stone-500">
                Código postal de perfil:{' '}
                <span className="font-mono font-semibold text-stone-800">
                  {defaultPostalCode}
                </span>
              </p>
              <div className="mt-5 flex flex-wrap gap-2">
                <Link
                  href={nextPath}
                  className="rounded-xl bg-stone-900 px-4 py-2 text-xs font-semibold text-white transition hover:bg-stone-800"
                >
                  Ir a mi radar de ofertas
                </Link>
                <form action="/auth/signout" method="post">
                  <button
                    type="submit"
                    className="rounded-xl border border-stone-300 bg-white px-4 py-2 text-xs font-semibold text-stone-700 transition hover:bg-stone-50"
                  >
                    Cerrar sesión
                  </button>
                </form>
              </div>
            </div>
          ) : (
            <LoginForm nextPath={nextPath} initialError={initialError} />
          )}
        </section>
      </div>
    </main>
  );
}
