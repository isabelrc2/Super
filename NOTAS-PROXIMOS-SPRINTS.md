# Notas y Recordatorios para Próximos Sprints

Pendientes identificados al cierre del Sprint 1 que deben tenerse en cuenta en sprints posteriores.

## Antes del Sprint 3 — Ingesta Mercadona (`workers/sync-mercadona.ts`)
*(Primer sprint que escribe en la base de datos)*
- [ ] **Crear `.env.local`:** Copiar `.env.example` a `.env.local` y rellenar `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` y `SUPABASE_SERVICE_ROLE_KEY`.
- [ ] **Aplicar esquema SQL en Supabase:** Ejecutar `supabase/schema.sql` en el SQL Editor del proyecto de Supabase y verificar que existen las 4 tablas (`supermarkets`, `store_zones`, `supermarket_products`, `price_records`) y las 3 filas iniciales en `supermarkets` (`mercadona`, `carrefour`, `dia`).
- [ ] **Activar RLS en Supabase:** `supabase/schema.sql` no activa Row Level Security; con la anon key pública cualquiera podría escribir o borrar datos. Añadir `ALTER TABLE ... ENABLE ROW LEVEL SECURITY` en las 4 tablas y políticas de solo `SELECT` para `anon`; los workers escriben con la service role key (que ignora RLS).
- [ ] **Workers sin fallback a anon key:** `getSupabaseAdminClient()` en `src/lib/supabase.ts` recurre en silencio a la anon key si falta `SUPABASE_SERVICE_ROLE_KEY`; para los workers debe fallar explícitamente.
- [ ] **Cargar variables en CLI:** `tsx` no carga `.env.local` automáticamente; usar `tsx --env-file=.env.local workers/...` o `dotenv`.
- [ ] **Duplicados en `price_records`:** No tiene restricción `UNIQUE`; cada ejecución inserta filas nuevas. Decidir si es historial deseado o evitar duplicados (productos y zonas sí admiten upsert por sus `UNIQUE`).
- [ ] **Incoherencia del plan:** El Sprint 3 indica "2 categorías" pero el flag de ejemplo es `--limit-categories=3`; usar `--limit-categories=2` para la prueba.
- [ ] **Validar respuesta real de Mercadona:** Confirmar valores de `price_instructions.reference_format` (`normalizeUnitType` solo acepta `kg`/`l`/`ud`) y dónde llega el `warehouse` tras el `PUT` de código postal.

## Sprint 4 — Adaptador Agregador (`workers/sync-aggregator.ts`)
- [ ] **Variables del agregador:** Rellenar `AGGREGATOR_API_BASE_URL` y `AGGREGATOR_API_KEY` en `.env.local` cuando se conecte la API real (mientras tanto se probará el pipeline con `workers/mock-aggregator-sample.json`).
- [ ] **Packs con `uds`:** `PACK_REGEX` en `workers/normalizer.ts` acepta `ud` pero no `uds` (`"pack 4 x 2 uds"` → `2` en vez de `8`); ampliarlo y añadir test.

## Sprint 5 — Frontend y API (`/api/search` y `/`)
- [ ] **Renderizado dinámico:** Actualmente `src/app/page.tsx` se prerenderiza estática en build, dejando fijo el badge `isSupabaseConfigured()` al valor del momento de compilación. La interfaz final y `/api/search` deben ser dinámicas (Route Handler + `export const dynamic = 'force-dynamic'` o fetch en cliente) para mostrar precios y estado de frescura reales.

## Mejoras menores del normalizador (backlog)
- [ ] **Separador de miles:** `extractQuantityAndUnit` interpreta el punto como decimal (`"1.000 g"` → `0,001 kg`).
- [ ] **Falso positivo de marca `"dia"`:** `normalizeSearchText` elimina la palabra suelta `dia` aunque no sea marca (`"menú del día"` → `"menu del"`).

## Resuelto en Sprint 2
- Añadido `vitest` como `devDependency`, configuración en `vitest.config.mts` y scripts `"test": "vitest run"` y `"test:watch": "vitest"` en `package.json`.
- Implementado `workers/normalizer.ts` (`extractQuantityAndUnit`, `normalizeSearchText`, `resolveUnitPrice`, `normalizeUnitType`, `WHITE_LABEL_BRANDS`) y suite de 34 tests unitarios en `workers/normalizer.test.ts`.
- Validados `npm test` (34/34), `npm run typecheck` y `npm run build` con `workers/` incluido en el chequeo de tipos.

## Resuelto en Sprint 1
- Configurado `outputFileTracingRoot` en `next.config.ts` para evitar el aviso de múltiples `package-lock.json`.
- Renombrado `# PLAN.md` a `PLAN.md`.
- Inicializado repositorio Git en la raíz del proyecto (respetando `.gitignore` para `node_modules`, `.next`, `.env*.local` y `*.tsbuildinfo`).
