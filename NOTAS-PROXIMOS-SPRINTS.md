# Notas y Recordatorios para Próximos Sprints

Seguimiento vivo de decisiones técnicas, pendientes y aprendizajes entre sprints (actualizado al cierre del Sprint 4).

## Pendiente externo (cuando se conecte un agregador real)
- [ ] **Variables del agregador:** Rellenar `AGGREGATOR_API_BASE_URL` y `AGGREGATOR_API_KEY` en `.env.local` cuando se conecte la API real del agregador (hasta entonces el flujo validado usa `npm run sync:aggregator:mock`).

## Sprint 5 — Frontend y API (`/api/search` y `/`)
- [ ] **Renderizado dinámico:** Actualmente `src/app/page.tsx` se prerenderiza estática en build, dejando fijo el badge `isSupabaseConfigured()` al valor del momento de compilación. La interfaz final y `/api/search` deben ser dinámicas (Route Handler + `export const dynamic = 'force-dynamic'` o fetch en cliente) para mostrar precios y estado de frescura reales.
- [ ] **Formateo humano de la columna Formato:** En Mercadona `raw_name` no incluye el peso/volumen (`"Orégano Hacendado"`, `"Azafrán molido Hacendado"`), sino que reside en `net_quantity` + `unit_type` (`0.025 kg`, `0.0004 kg`). Formatear `< 1 kg` en gramos (`25 g`, `0,4 g`) y `< 1 l` en `ml`/`cl` en la tabla comparativa.
- [ ] **Búsqueda por EAN vs texto:** El listado `/api/categories/{id}/` de Mercadona no expone `ean` (`ean_barcode` es `NULL` en los 85 productos; Carrefour/Dia sí traerán EAN vía agregador). `/api/search` debe soportar búsqueda exacta por `ean_barcode` cuando la consulta sea numérica (8–14 dígitos) y búsqueda textual sobre `normalized_search_text` para cruzar los 3 supermercados.
- [ ] **Último precio por producto/zona y barra de frescura:** Aprovechar `idx_price_latest (supermarket_product_id, store_zone_id, recorded_at DESC)` para devolver únicamente el último `price_record` por producto/zona ordenado por `unit_price ASC NULLS LAST` y `idx_price_zone_recorded (store_zone_id, recorded_at DESC)` para calcular `MAX(recorded_at)` por supermercado.
- [ ] **Diferenciar `recorded_at` vs `source_updated_at` (frescura vs antigüedad del dato):** La barra superior de frescura por supermercado usa `MAX(recorded_at)`, mientras que la columna *Fuente y antigüedad del dato* de cada fila muestra `supermarkets.data_source` + `source_updated_at ?? recorded_at`, destacando visualmente cuando supere 7 días (validable con `crf-pimienta-50g` ya cargado en BD).
- [ ] **Normalizar el término `q` en `/api/search`:** Pasar la consulta de texto por `normalizeSearchText(q)` antes de consultar `normalized_search_text` para que tildes o marcas blancas escritas por el usuario (`"Orégano"`, `"Aceite Hacendado"`) crucen los 3 supermercados.

## Mejoras menores / Backlog
- [ ] **Separador de miles:** `extractQuantityAndUnit` interpreta el punto como decimal (`"1.000 g"` → `0,001 kg`).
- [ ] **Falso positivo de marca `"dia"`:** `normalizeSearchText` elimina la palabra suelta `dia` aunque no sea marca (`"menú del día"` → `"menu del"`).
- [ ] **Mapeo CP → `warehouse` en Mercadona sin sesión:** `PUT /api/customers/postal-code/` devuelve HTTP 401 sin cookies autenticadas y cae al fallback `mad1`; si se ingesta fuera de Madrid en el futuro, añadir flag `--warehouse=` o mapa de prefijos provinciales de CP (`08`→`bcn1`, `46`→`vlc1`, etc.).
- [ ] **Formatos no estándar de Mercadona en droguería/hogar:** Al ampliar a las 152 categorías completas, revisar `reference_format` como `lv` (lavados) o `m` (metros), que hoy quedan como no reconocidos (`unit_type: null` si tampoco hay peso/volumen) para no mezclarlos con `€/kg|L|ud`.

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
