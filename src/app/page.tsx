import { isSupabaseConfigured } from '@/lib/supabase';

const SUPERMARKETS = [
  { name: 'Mercadona', source: 'API Interna Directa' },
  { name: 'Carrefour', source: 'Agregador Externo' },
  { name: 'Dia', source: 'Agregador Externo' },
] as const;

export default function HomePage() {
  const supabaseReady = isSupabaseConfigured();

  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center px-6 py-16">
      <div className="rounded-2xl border border-zinc-200 bg-white p-8 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="inline-flex items-center rounded-full bg-zinc-100 px-3 py-1 text-xs font-medium text-zinc-700">
            Fase 1 · Sprint 1
          </span>
          <span
            className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-medium ${
              supabaseReady
                ? 'bg-emerald-50 text-emerald-700'
                : 'bg-amber-50 text-amber-800'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                supabaseReady ? 'bg-emerald-500' : 'bg-amber-500'
              }`}
            />
            {supabaseReady
              ? 'Supabase configurado'
              : 'Supabase pendiente de .env.local'}
          </span>
        </div>

        <h1 className="mt-6 text-2xl font-semibold tracking-tight text-zinc-900">
          Auditoría y Comparador de Precios (ES)
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-zinc-600">
          Base del MVP inicializada con Next.js App Router, TypeScript, Tailwind
          CSS, esquema PostgreSQL en Supabase y cliente tipado para comparar por
          código postal y precio unitario (€/kg, €/L, €/ud).
        </p>

        <section className="mt-8 grid gap-3 sm:grid-cols-3">
          {SUPERMARKETS.map((market) => (
            <div
              key={market.name}
              className="rounded-xl border border-zinc-200 bg-zinc-50 p-4"
            >
              <p className="text-sm font-semibold text-zinc-900">
                {market.name}
              </p>
              <p className="mt-1 text-xs text-zinc-500">{market.source}</p>
            </div>
          ))}
        </section>
      </div>
    </main>
  );
}
