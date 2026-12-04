# Notas y Recordatorios para Próximos Sprints

Pendientes identificados al cierre del Sprint 1 que deben tenerse en cuenta en sprints posteriores.

## Sprint 2 — Normalizador (`workers/normalizer.ts`)
- [ ] **Framework de tests:** Actualmente no hay runner de tests ni script `"test"` en `package.json`. Añadir `vitest` como `devDependency` y el script `"test": "vitest run"` (o usar `node --test` vía `tsx`) antes de escribir `workers/normalizer.test.ts` (10+ casos: packs, g, cl, ud).
- [ ] **Validación de tipos y build:** Comprobar que `npm run build` sigue pasando tras crear `workers/` (el `tsconfig.json` incluye `**/*.ts`, así que los archivos en `workers/` también se validan en tipos).

## Antes del Sprint 3 — Ingesta Mercadona (`workers/sync-mercadona.ts`)
*(Primer sprint que escribe en la base de datos)*
- [ ] **Crear `.env.local`:** Copiar `.env.example` a `.env.local` y rellenar `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` y `SUPABASE_SERVICE_ROLE_KEY`.
- [ ] **Aplicar esquema SQL en Supabase:** Ejecutar `supabase/schema.sql` en el SQL Editor del proyecto de Supabase y verificar que existen las 4 tablas (`supermarkets`, `store_zones`, `supermarket_products`, `price_records`) y las 3 filas iniciales en `supermarkets` (`mercadona`, `carrefour`, `dia`).

## Sprint 4 — Adaptador Agregador (`workers/sync-aggregator.ts`)
- [ ] **Variables del agregador:** Rellenar `AGGREGATOR_API_BASE_URL` y `AGGREGATOR_API_KEY` en `.env.local` cuando se conecte la API real (mientras tanto se probará el pipeline con `workers/mock-aggregator-sample.json`).

## Sprint 5 — Frontend y API (`/api/search` y `/`)
- [ ] **Renderizado dinámico:** Actualmente `src/app/page.tsx` se prerenderiza estática en build, dejando fijo el badge `isSupabaseConfigured()` al valor del momento de compilación. La interfaz final y `/api/search` deben ser dinámicas (Route Handler + `export const dynamic = 'force-dynamic'` o fetch en cliente) para mostrar precios y estado de frescura reales.

## Resuelto en Sprint 1
- Configurado `outputFileTracingRoot` en `next.config.ts` para evitar el aviso de múltiples `package-lock.json`.
- Renombrado `# PLAN.md` a `PLAN.md`.
- Inicializado repositorio Git en la raíz del proyecto (respetando `.gitignore` para `node_modules`, `.next`, `.env*.local` y `*.tsbuildinfo`).
