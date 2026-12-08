import Link from 'next/link';
import { getOptionalUser } from '@/lib/auth';

export default async function AppNavbar() {
  const user = await getOptionalUser();

  return (
    <nav
      aria-label="Navegación principal"
      className="sticky top-0 z-30 border-b border-stone-200 bg-white/95 backdrop-blur-xs"
    >
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3 sm:px-6 lg:px-8">
        <div className="flex min-w-0 items-center gap-4 sm:gap-6">
          <Link
            href="/"
            className="flex shrink-0 items-center gap-2 text-sm font-semibold tracking-tight text-stone-900"
          >
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-stone-900 font-serif text-xs font-bold text-stone-50">
              S
            </span>
            <span className="font-serif text-base">Super</span>
            <span className="hidden rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-emerald-800 ring-1 ring-emerald-600/20 sm:inline-flex">
              ES
            </span>
          </Link>

          <div className="flex items-center gap-1 overflow-x-auto sm:gap-2">
            <Link
              href="/"
              className="shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-stone-700 transition hover:bg-stone-100 hover:text-stone-950 sm:px-3 sm:text-sm"
            >
              Comparador
            </Link>
            <Link
              href="/ofertas"
              className="shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-stone-700 transition hover:bg-stone-100 hover:text-stone-950 sm:px-3 sm:text-sm"
            >
              Radar y Ofertas
            </Link>
            <Link
              href="/escaner"
              className="shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-stone-700 transition hover:bg-stone-100 hover:text-stone-950 sm:px-3 sm:text-sm"
            >
              Escáner
            </Link>
            <Link
              href="/tickets"
              className="shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-stone-700 transition hover:bg-stone-100 hover:text-stone-950 sm:px-3 sm:text-sm"
            >
              Tickets
            </Link>
            <Link
              href="/grupos"
              className="shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-stone-700 transition hover:bg-stone-100 hover:text-stone-950 sm:px-3 sm:text-sm"
            >
              Grupos
            </Link>
            <Link
              href="/listas"
              className="shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-stone-700 transition hover:bg-stone-100 hover:text-stone-950 sm:px-3 sm:text-sm"
            >
              Listas
            </Link>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {user ? (
            <>
              <Link
                href="/login"
                className="hidden max-w-[190px] truncate rounded-full bg-stone-100 px-3 py-1 font-mono text-[11px] font-medium text-stone-700 hover:bg-stone-200 sm:inline-flex"
                title={user.email ?? 'Cuenta activa'}
              >
                {user.email}
              </Link>
              <form action="/auth/signout" method="post">
                <button
                  type="submit"
                  className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 transition hover:bg-stone-50"
                >
                  Salir
                </button>
              </form>
            </>
          ) : (
            <Link
              href="/login"
              className="rounded-lg bg-stone-900 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-stone-800"
            >
              Entrar
            </Link>
          )}
        </div>
      </div>
    </nav>
  );
}
