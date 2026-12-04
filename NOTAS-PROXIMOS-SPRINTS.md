# Notas y Recordatorios para Próximos Sprints

Seguimiento vivo de decisiones técnicas, pendientes y aprendizajes entre sprints (Fase 1 MVP completada — cierre del Sprint 5).

## Pendiente externo (cuando se conecte un agregador real)
- [ ] **Variables del agregador:** Rellenar `AGGREGATOR_API_BASE_URL` y `AGGREGATOR_API_KEY` en `.env.local` cuando se conecte la API real del agregador (hasta entonces el flujo validado usa `npm run sync:aggregator:mock`).

## Mejoras menores / Backlog (post-Fase 1)
- [ ] **Separador de miles:** `extractQuantityAndUnit` interpreta el punto como decimal (`"1.000 g"` → `0,001 kg`).
- [ ] **Falso positivo de marca `"dia"`:** `normalizeSearchText` elimina la palabra suelta `dia` aunque no sea marca (`"menú del día"` → `"menu del"`).
- [ ] **Mapeo CP → `warehouse` en Mercadona sin sesión:** `PUT /api/customers/postal-code/` devuelve HTTP 401 sin cookies autenticadas y cae al fallback `mad1`; si se ingesta fuera de Madrid en el futuro, añadir flag `--warehouse=` o mapa de prefijos provinciales de CP (`08`→`bcn1`, `46`→`vlc1`, etc.).
- [ ] **Formatos no estándar de Mercadona en droguería/hogar:** Al ampliar a las 152 categorías completas, revisar `reference_format` como `lv` (lavados) o `m` (metros), que hoy quedan como no reconocidos (`unit_type: null` si tampoco hay peso/volumen) para no mezclarlos con `€/kg|L|ud`.

## Resuelto en Sprint 5
- Extraído el normalizador compartido a `src/lib/normalizer.ts` (reexportado desde `workers/normalizer.ts` sin romper imports ni tests existentes).
- Implementado `src/lib/search-service.ts` y `GET /api/search?q=&cp=` (`src/app/api/search/route.ts`, `dynamic = 'force-dynamic'`, `Cache-Control: no-store`, usando `getSupabaseClient()` bajo RLS):
  - Validación de CP de 5 dígitos (`400` si inválido), detección automática EAN (8–14 dígitos) vs búsqueda textual normalizada con `normalizeSearchText(q)` y fallback por marca blanca.
  - Selección del último `price_record` por `(supermarket_product_id, store_zone_id)` ordenado por `unit_price ASC NULLS LAST`, formateo humano de cantidad (`25 g`, `0,4 g`, `330 ml`, `1 L`, `8 ud`), frescura de ingesta (`MAX(recorded_at)`) y detección de antigüedad `> 7 días` usando `source_updated_at ?? recorded_at`.
- Construida la interfaz principal en `src/app/page.tsx` (`dynamic = 'force-dynamic'`) + `src/components/PriceComparator.tsx` + `src/app/globals.css`: input de Código Postal (default `28010`), barra de estado de frescura para Mercadona/Carrefour/Dia, buscador instantáneo con debounce y chips rápidos, y tabla comparativa con badge de supermercado, foto, nombre, link externo de verificación, formato, precio envase, precio unitario destacado y fuente/antigüedad con alerta `> 7 días`.
- Ampliado `vitest.config.mts` a `src/**/*.test.ts`, añadidos tests en `src/lib/search-service.test.ts` (`68/68` tests en verde), `npm run typecheck` OK, `npm run build` OK (`ƒ /` y `ƒ /api/search` dinámicas) y verificación en vivo de `/api/search` contra Supabase.

## Resuelto en Sprint 4
- Ampliado `PACK_REGEX` en `workers/normalizer.ts` para aceptar `uds`, `unidades`, `rollos` y `capsulas` en packs (con tests en `workers/normalizer.test.ts`).
- Creado `workers/mock-aggregator-sample.json` con 15 productos realistas de Carrefour y Dia en CP `28010` (13 frescos alineados con las categorías ya cargadas de Mercadona + packs, 1 desactualizado > 7 días y 1 con `price: null`).
- Implementado `workers/sync-aggregator.ts` (`ExternalProductPayload`, modo `--mock` / API real con `AGGREGATOR_API_BASE_URL` y `AGGREGATOR_API_KEY`, auditoría en consola de recibidos / descartados por `price == null` / desactualizados > 7 días, `--discard-stale`, `--dry-run`, `--force-prices` y deduplicación reciente de 15 min en `price_records`) y scripts `sync:aggregator` / `sync:aggregator:mock` en `package.json`.
- Ingestados los datos mock en Supabase (`gjjdbqttkslohcrobqok`): `carrefour` (`7` productos), `dia` (`7` productos) y `mercadona` (`85` productos) → **`99` productos y `99` `price_records`** en `3` zonas `28010`, verificando cruce real de los 3 supermercados ordenados por `unit_price ASC`.
- Añadidos tests unitarios en `workers/sync-aggregator.test.ts` (`58/58` tests en verde), `npm run typecheck` y `npm run build` OK.
- Añadido índice `idx_price_zone_recorded (store_zone_id, recorded_at DESC)` en `supabase/schema.sql` y migración `add_price_zone_recorded_index` en Supabase (resuelve el advisor `unindexed_foreign_keys` sobre `price_records.store_zone_id` y acelera la barra de frescura del Sprint 5).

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
