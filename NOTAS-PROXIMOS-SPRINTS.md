# Notas y Recordatorios para Próximos Sprints

Pendientes identificados al cierre del Sprint 1 que deben tenerse en cuenta en sprints posteriores.

## Sprint 4 — Adaptador Agregador (`workers/sync-aggregator.ts`)
- [ ] **Variables del agregador:** Rellenar `AGGREGATOR_API_BASE_URL` y `AGGREGATOR_API_KEY` en `.env.local` cuando se conecte la API real (mientras tanto se probará el pipeline con `workers/mock-aggregator-sample.json`).
- [ ] **Packs con `uds`:** `PACK_REGEX` en `workers/normalizer.ts` acepta `ud` pero no `uds` (`"pack 4 x 2 uds"` → `2` en vez de `8`); ampliarlo y añadir test.

## Sprint 5 — Frontend y API (`/api/search` y `/`)
- [ ] **Renderizado dinámico:** Actualmente `src/app/page.tsx` se prerenderiza estática en build, dejando fijo el badge `isSupabaseConfigured()` al valor del momento de compilación. La interfaz final y `/api/search` deben ser dinámicas (Route Handler + `export const dynamic = 'force-dynamic'` o fetch en cliente) para mostrar precios y estado de frescura reales.

## Mejoras menores del normalizador (backlog)
- [ ] **Separador de miles:** `extractQuantityAndUnit` interpreta el punto como decimal (`"1.000 g"` → `0,001 kg`).
- [ ] **Falso positivo de marca `"dia"`:** `normalizeSearchText` elimina la palabra suelta `dia` aunque no sea marca (`"menú del día"` → `"menu del"`).

## Resuelto en Sprint 3
- Aplicada migración `init_schema_and_rls` en Supabase (`gjjdbqttkslohcrobqok`) con las 4 tablas, índices, 3 supermercados iniciales y RLS activado con políticas de solo `SELECT` para `anon` y `authenticated` (`get_advisors` security: 0 alertas).
- Configurado `.env.local` (ignorado por Git) y verificadas conexiones `anon` y `service_role` con `workers/verify-supabase.ts`.
- Endurecido `getSupabaseAdminClient()` en `src/lib/supabase.ts` para exigir explícitamente `SUPABASE_SERVICE_ROLE_KEY`.
- Implementado `workers/sync-mercadona.ts` (`--postal-code`, `--limit-categories`, `--dry-run`, `--force-prices`, pausas `1000-2000ms`, normalización de `reference_format` `L`/`kg`/`ud`/`100 g`/`100 ml`/`dc`, respaldo de `net_quantity` con `unit_size`/`size_format` y deduplicación reciente de `price_records`).
- Pobladas 2 categorías reales de Mercadona en Supabase (`Aceite, vinagre y sal` y `Especias`): `1` `store_zone` (`28010`/`mad1`), `85` `supermarket_products` y `85` `price_records`.
- Añadidos tests unitarios en `workers/sync-mercadona.test.ts` (49/49 tests en verde junto con `normalizer.test.ts`), `npm run typecheck` y `npm run build` OK.

## Resuelto en Sprint 2
- Añadido `vitest` como `devDependency`, configuración en `vitest.config.mts` y scripts `"test": "vitest run"` y `"test:watch": "vitest"` en `package.json`.
- Implementado `workers/normalizer.ts` (`extractQuantityAndUnit`, `normalizeSearchText`, `resolveUnitPrice`, `normalizeUnitType`, `WHITE_LABEL_BRANDS`) y suite de 34 tests unitarios en `workers/normalizer.test.ts`.
- Validados `npm test` (34/34), `npm run typecheck` y `npm run build` con `workers/` incluido en el chequeo de tipos.

## Resuelto en Sprint 1
- Configurado `outputFileTracingRoot` en `next.config.ts` para evitar el aviso de múltiples `package-lock.json`.
- Renombrado `# PLAN.md` a `PLAN.md`.
- Inicializado repositorio Git en la raíz del proyecto (respetando `.gitignore` para `node_modules`, `.next`, `.env*.local` y `*.tsbuildinfo`).
