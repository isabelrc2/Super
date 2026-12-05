# Notas y Recordatorios para Próximos Sprints

Seguimiento vivo de decisiones técnicas, pendientes y aprendizajes entre sprints (Fase 1 MVP y Fase 2 — Oleada 1 completadas; `PLAN-FASE3.md` unificado listo para iniciar el Sprint 12).

## Hoja de ruta unificada de Fase 3 (`PLAN-FASE3.md`)
- Creado `PLAN-FASE3.md` unificando la capa de producto (Sprints 12–18: migración `005`, Auth progresiva, `/ofertas` + reduflación, `/grupos`, `/listas`, optimizador de cesta, listas colaborativas, `/escaner` EAN y nutrición Open Food Facts) con la arquitectura y expansión de supermercados con e-commerce completo del informe técnico (Sprints 19–21: BM Supermercados sobre `tol-connector.ts`, Oleada 2 Alcampo/Ahorramas y Oleada 3 Carrefour/ECI refactorizando `sync-aggregator.ts` a `workers/lib/ingest.ts`).
- El SQL de la migración `005` en `PLAN-FASE3.md` queda adaptado al esquema real de Supabase (`public.supermarket_products(id)`, `supermarket_product_id`, partición por `(supermarket_product_id, store_zone_id)` en `mv_product_price_trends`, RPC `refresh_product_price_trends()` para `service_role` y `get_product_price_trends()` para lectura segura con `0` alertas en advisors).
- La extracción híbrida de Lidl y Aldi (`informe_fase_3_extracci_n_h_brida_lidl_y_aldi.md`) queda fuera de `PLAN-FASE3.md` y pospuesta para Fase 4 tras completar la Fase 3.

## Convenciones de esquema para Fase 2 (Sprints 7–11)
- La tabla de catálogo creada en Fase 1 es `public.supermarket_products` (equivalente a `products` en la redacción abreviada de `PLAN-FASE2.md`), con clave única `(supermarket_id, external_sku)`, columna de EAN `ean_barcode` (indexada en `idx_products_ean`) y columna `brand` (añadida en `002_sync_runs_and_ean.sql`).
- Los conectores nuevos (`sync-dia.ts`, `sync-consum.ts`) deben emitir `RawSupermarketProduct[]` (`workers/lib/types.ts`) y persistir exclusivamente a través de `ingestProducts()` (`workers/lib/ingest.ts`), respetando la ventana diferencial de 24 h, el circuit breaker y el registro en `sync_runs`.
- Los scripts CLI deben aceptar `--cp=28010` (y mantener `--postal-code=28010` por compatibilidad).

## Resuelto en Sprint 11 (Fase 2 — Cierre de Oleada 1)
- Creado workflow nocturno `.github/workflows/sync-prices.yml`: trigger `cron: '0 3 * * *'` (04:00 CET / 05:00 CEST) + `workflow_dispatch` (`postal_code` default `28010`, `limit_categories` opcional), `concurrency` para evitar solapes, Node 22, validación de GitHub Secrets (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`), ejecución secuencial con `continue-on-error: true` por cadena (`sync:mercadona`, `sync:dia`, `sync:consum`), `npm run sync:match` y paso de auditoría (`audit:normalizer` + resumen en `$GITHUB_STEP_SUMMARY` que falla solo si fallan las 3 cadenas o el matching).
- Creado endpoint `GET /api/health?cp=28010` (`src/app/api/health/route.ts`, `dynamic = 'force-dynamic'`, `Cache-Control: no-store`) y actualizada la capa de frescura en `src/lib/search-service.ts` (`resolveFreshnessFromSyncRuns`, `fetchSupermarketFreshness`) para priorizar el último `sync_runs` con `status = 'ok'` por supermercado y `postal_code` (con fallback a `price_records` únicamente cuando no existe `sync_run` `ok`, p. ej. mocks de Carrefour).
- Actualizada la barra de frescura en `src/components/PriceComparator.tsx` para reflejar las fechas reales de `sync_runs`, el volumen sincronizado (`productsSynced`) y aviso visual si el último intento tuvo incidencias (`lastSyncStatus === 'error'`).
- Añadidos tests unitarios en `src/lib/search-service.test.ts` (**`109/109` tests en verde**, `npm run typecheck` OK y `npm run build` OK) y validado en vivo `GET /api/health?cp=28010` (HTTP `200`, `status: "ok"`).
- Configurados los 3 Secrets en GitHub Actions y verificada la ejecución manual `workflow_dispatch` (`postal_code=28010`, `limit_categories=2`) — Run [`47462490909`](https://github.com/isabelrc2/Super/actions/runs/47462490909) en verde (2m 13s): **Mercadona (`85`), Dia (`11`) y Consum (`522`) respondieron `ok` desde el runner de GitHub sin bloqueos de IP**, con `0` inserciones duplicadas en `price_records` (ventana diferencial 24 h verificada), `sync:match` y `audit:normalizer` en verde.
- **Criterio de salida para abrir Oleada 2 (Carrefour / Alcampo):**
  - [x] Más del 90 % del catálogo activo con `unit_price` válido (`99,09 %`).
  - [x] Productos básicos de la cesta cruzados entre Mercadona, Dia y Consum (`596` grupos en 2+ supermercados, `44` en 3+).
  - [ ] Monitorizar GitHub Actions durante al menos **7 días consecutivos** sin bloqueos ni incidencias en el cron nocturno antes de abrir la Oleada 2.
- **Parche de auditoría post-Sprint 11:**
  - Conectado `recordFailedSyncRun()` en `workers/sync-mercadona.ts`, `workers/sync-dia.ts` y `workers/lib/tol-connector.ts` ante fallos fatales previos a la ingesta (ej. HTTP 403/5xx al cargar el menú), con 3 tests unitarios adicionales.
  - Actualizado `fetchSupermarketFreshness` / `resolveFreshnessFromSyncRuns` (`src/lib/search-service.ts`) para consultar el total exacto de productos activos por supermercado (`count: 'exact', head: true`) y preservar el recuento real del catálogo en `/` y `/api/health` incluso tras ejecuciones parciales con `--limit-categories`.
  - Ajustado `.github/workflows/sync-prices.yml`: cron desplazado a `'17 3 * * *'` (fuera del pico `:00` de GitHub Actions) y actualización de `actions/checkout@v7` y `actions/setup-node@v7` (`node24`, eliminando avisos de deprecación de Node 20).
  - Sincronizado el snapshot consolidado `supabase/schema.sql` con la FK explícita `canonical_product_id REFERENCES canonical_products(id)` y las funciones RPC `find_canonical_trgm_matches` / `bulk_assign_canonical_products` (`113/113` tests en verde).

## Resuelto en Sprint 10 (Fase 2)
- Creada migración `supabase/migrations/004_canonical_products.sql` (y sincronizado `supabase/schema.sql`), aplicada en Supabase como `canonical_products_and_trgm`: extensión `pg_trgm` en esquema `extensions`, tabla `canonical_products` con RLS de solo `SELECT` e índice GIN trigram (`idx_canonical_trgm`), columna FK `supermarket_products.canonical_product_id` indexada y RPCs restringidos a `service_role` (`find_canonical_trgm_matches` y `bulk_assign_canonical_products`, `get_advisors` security: 0 alertas).
- Creado motor de emparejamiento en cascada de 3 niveles `workers/match-products.ts` (`"sync:match"` en `package.json`) y tests `workers/match-products.test.ts`:
  - Nivel 1 (EAN exacto en marcas de fabricante / EAN compartido): `7.506` productos.
  - Nivel 2 (clave canónica determinista de marca blanca): `6.594` productos (eliminando sub-marcas de Dia/Consum/Mercadona/Carrefour y ruido de envase, preservando `sin`, `zero`, `uht`, `eco`).
  - Nivel 3 (`pg_trgm > 0.85` acotado a misma unidad base): `579` huérfanos enlazados (`194` Mercadona, `380` Dia, `5` Consum).
  - Ejecución en vivo sobre `19.388` productos (39s): **`19.212` asignados**, **`596` grupos comparativos en 2+ supermercados** y **`44` grupos en 3+ supermercados** (Mercadona + Dia + Consum).
- Actualizados `src/lib/search-service.ts` (`groupSearchItemsByCanonical`, consulta equilibrada por supermercado y carga de ofertas hermanas por `canonical_product_id`), `src/lib/search-service.test.ts`, `src/app/page.tsx` y `src/components/PriceComparator.tsx` (tarjetas agrupadas con disponibilidad por cadena, filtro `2+ súper` y badge de ahorro frente al más caro).
- Verificación en vivo de `GET /api/search?q=leche&cp=28010`: HTTP `200`, `28` grupos multi-supermercado (incluyendo `Leche entera`, `Leche semidesnatada`, `Leche desnatada` y `Dolce Gusto` cruzando Mercadona + Dia + Consum ordenados por `€/L` ascendente); **`106/106` tests en verde**, `npm run typecheck` OK y `npm run build` OK.

## Resuelto en Sprint 9 (Fase 2)
- Creada migración `supabase/migrations/003_add_consum.sql` (y sincronizado `supabase/schema.sql`), aplicada en Supabase como `add_consum` para registrar `consum` (`direct_internal_api`).
- Actualizados `src/types/database.ts`, `src/lib/search-service.ts` y `src/components/PriceComparator.tsx` (badge ámbar para Consum y rejilla de frescura de 4 columnas) + añadida marca blanca `consum` y soporte para prefijo `1 ` (`1 Kg`, `1 L`, `1 U`, `1 Dc`, `1 Docena`) en `src/lib/normalizer.ts` y `workers/lib/ingest.ts`.
- Creado motor genérico TOL reutilizable `workers/lib/tol-connector.ts` (listo para añadir BM Supermercados con solo configurar URL y `X-TOL-ZONE`), *fixture* real `workers/fixtures/consum-sample.json`, conector `workers/sync-consum.ts` (`"sync:consum"` en `package.json`, prioridad `OFFER_PRICE` sobre `PRICE`, exclusión de `1486` Bazar y `99999` Ahora más barato, *jitter* `300–500 ms`, *backoff* 3x) y tests `workers/sync-consum.test.ts` (**`98/98` tests en verde**, `npm run typecheck` OK y `npm run build` OK).
- Ingesta completa de Consum (`npm run sync:consum -- --cp=28010`, `87` subcategorías en 1m 52s): **`9.319` productos únicos reales** con `status = 'ok'` en `sync_runs` y **`9.249` códigos EAN limpios (`99,25 %`)**.
- Auditoría global a 3 bandas (`npm run audit:normalizer`): **`19.212 / 19.388` (`99,09 %`)** con `unit_price` y unidad base válidos (`consum: 98,61 %`, `dia: 99,22 %`, `mercadona: 99,95 %`, `carrefour: 100 %`).

## Resuelto en Sprint 8 (Fase 2)
- Guardados *fixtures* reales de Dia en `workers/fixtures/dia-categories.json` (`/api/v1/common-aggregator/menu-data`) y `workers/fixtures/dia-products.json` (`/api/v1/plp-back/reduced/...`, descartando `plp-insight/initial_analytics` porque omitía precio de referencia/imagen y eliminaba comas decimales).
- Ampliados `src/lib/normalizer.ts` (`normalizeUnitType`) y `workers/lib/ingest.ts` (`resolveReferencePricing`) para normalizar los `measure_unit` reales de Dia (`KILO`, `LITRO`, `UNIDAD`, `DOCENA`, `100 GR.`, `100 ML.`) manteniendo `LAVADO`/`METRO` fuera de `€/kg|L|ud`.
- Creado conector directo `workers/sync-dia.ts` (script `"sync:dia"` en `package.json`): exclusión de `L124` (Navidad), `L128` (Novedades) y `L150` (Ofertas), filtrado de nodos autorreferenciales `"Todo ..."` (`child.id === parent.id`, `247` hojas `L2xxx`), paginación `page=1..total_pages`, *jitter* `400–700 ms`, *backoff* exponencial (máx. 3 intentos), deduplicación por `externalId`, control de tasa de error `> 10 %` y persistencia exclusiva vía `workers/lib/ingest.ts`.
- Creada suite `workers/sync-dia.test.ts` contra *fixtures* locales sin red (`91/91` tests totales en verde).
- Creado `workers/cleanup-mocks.ts` (script `"cleanup:mocks"`): eliminadas las `7` filas mock antiguas de Dia en Supabase sin tocar Carrefour (`7`) ni Mercadona (`4.433`) y actualizado `supermarkets.data_source` de `dia` a `direct_internal_api` (también en `supabase/schema.sql`).
- Validación real acotada (`npm run sync:dia -- --limit-categories=2 --cp=28010`): `11` productos reales ingestados con `status = 'ok'` en `sync_runs` y `0` inserciones duplicadas en re-ejecución inmediata.
- Ingesta completa de Dia (`npm run sync:dia -- --cp=28010`, `247` subcategorías en 5m 05s): **`5.629` productos únicos reales** (`5.618` nuevos `price_records`, `11` omitidos sin cambios, `status = 'ok'` en `sync_runs`).
- Auditoría global tras Mercadona + Dia (`npm run audit:normalizer`): **`10.023 / 10.069` (`99,54 %`)** con `unit_price` y unidad base válidos (`dia: 5.585/5.629 = 99,22 %`, `mercadona: 4.431/4.433 = 99,95 %`, `carrefour: 7/7 = 100 %`; los únicos `46` sin unidad base son estrictamente formatos `LAVADO`/`METRO`).

## Resuelto en Sprint 7 (Fase 2)
- Creado helper compartido `workers/lib/http.ts` (`fetchWithRetry` con máximo 3 intentos y *backoff* exponencial ante HTTP `429`/`5xx` y errores de red) reutilizable en los conectores de los Sprints 8–9.
- Actualizado `workers/sync-mercadona.ts` con *jitter* de `300–600 ms` entre categorías, reintentos con *backoff* exponencial (máx. 3), control de tasa de fallo de categorías (`> 10 %` marca `sync_runs.status = 'error'` parcial con resumen) y log explícito de `reference_format` no estándar; cubierto con nuevos tests en `workers/sync-mercadona.test.ts`.
- Creado `workers/audit-normalizer.ts` (paginado completo >1.000 filas sobre `supermarket_products` y `price_records`) y script `"audit:normalizer"` en `package.json`.
- Ejecutada ingesta completa de Mercadona (152 categorías hoja, CP `28010`): **`4.433` productos únicos** en Supabase (`4.447` totales sumando mocks de Carrefour/Dia) con `status = 'ok'` en `sync_runs` y `0` duplicados en re-ejecución inmediata (`omitidos_sin_cambios=4433`).
- Auditoría del catálogo real (`npm run audit:normalizer`): **`4.445 / 4.447` (`99,96 %`)** con `unit_price` y unidad base válidos (`mercadona: 4.431/4.433 = 99,95 %`).
- Revisión de formatos no estándar y casos límite: añadido soporte para `dz` (docena) y `100 ud` en `workers/lib/ingest.ts`, packs mixtos aditivos, packs con unidad intermedia (`6 uds x 125 g`), abreviaturas/unidades contables (`pastillas`, `sobres`, `toallitas`, `kilos`, `litros`, etc.) y granel en `src/lib/normalizer.ts` con cobertura en `workers/normalizer.test.ts` y `workers/lib/ingest.test.ts` (**`83/83` tests en verde**, `npm run typecheck` OK y `npm run build` OK).
- Confirmado tratamiento seguro de droguería/hogar: los `22` productos con `reference_format = 'lv'` resuelven por peso/volumen real sin mezclar `€/lv`, y los `2` productos exclusivamente en metros (`m`: papel de aluminio `49000` y film transparente `60294`) quedan intencionadamente con `unit_type = null` / `unit_price = null`.

## Resuelto en Sprint 6 (Fase 2)
- Creada migración versionada `supabase/migrations/002_sync_runs_and_ean.sql` (y sincronizado `supabase/schema.sql`), aplicada en Supabase (`gjjdbqttkslohcrobqok`) como `sync_runs_and_ean`: asegura `ean_barcode` + índice `idx_products_ean`, añade `brand TEXT` en `supermarket_products` y crea `sync_runs` con índice `idx_sync_runs_lookup` y RLS de solo `SELECT` para `anon`/`authenticated` (`get_advisors` security: 0 alertas).
- Actualizados tipos de base de datos en `src/types/database.ts` y `src/lib/supabase.ts` (`SyncRun`, `SyncRunInsert`, `SyncRunUpdate`, `SyncRunStatus` y `brand` en `supermarket_products`).
- Creados `workers/lib/types.ts` (`RawSupermarketProduct`, `NormalizedIngestProduct`, `IngestOptions`, `IngestResult`) y `workers/lib/ingest.ts` (`ingestProducts`, `normalizeRawProduct`, `resolveReferencePricing`, `recordFailedSyncRun`) con normalización compartida vía `src/lib/normalizer.ts`, escritura diferencial en `price_records` con ventana de 24 h (protegida frente a desfase de reloj y límite de filas) y *circuit breaker* cuando llegan 0 productos válidos.
- Refactorizado `workers/sync-mercadona.ts` (`toRawMercadonaProduct`, `fetchMercadonaProducts`, soporte `--cp=` y `--warehouse=`, mapa provincial de fallback CP → `warehouse`, delegación total de persistencia a `ingestProducts`) y actualizados tests en `workers/sync-mercadona.test.ts` + nueva suite `workers/lib/ingest.test.ts`.
- Resueltos los 3 puntos pendientes de Sprints 2–3 del backlog (`Separador de miles` `"1.000 g"`/`"1.500 ml"`/`"1.000 ud"` y falso positivo de marca `"dia"` en `"Menú del día"` / `"Crema de día"` en `src/lib/normalizer.ts`, más `--warehouse=` y mapa provincial CP → `warehouse` en `workers/sync-mercadona.ts`).
- Validación en vivo: ejecuciones consecutivas de `npm run sync:mercadona -- --limit-categories=2` registraron filas `ok` en `sync_runs` (`85` productos upserted, `82` con `brand` poblado) e insertaron `0` filas nuevas en `price_records` en la re-ejecución inmediata; suite completa de tests, `npm run typecheck` y `npm run build` en verde.

## Pendiente externo (cuando se conecte un agregador real)
- [ ] **Variables del agregador:** Rellenar `AGGREGATOR_API_BASE_URL` y `AGGREGATOR_API_KEY` en `.env.local` cuando se conecte la API real del agregador (hasta entonces el flujo validado usa `npm run sync:aggregator:mock`).

## Mejoras menores / Backlog (post-Fase 1)
- [x] **Separador de miles:** Resuelto en Sprint 6 — `extractQuantityAndUnit` interpreta `[1-9]\d{0,2}(?:\.\d{3})+` como separador de miles en `g`/`gr`/`ml`/`ud` (`"1.000 g"` → `1 kg`, `"1.500 ml"` → `1,5 L`, `"1.000 ud"` → `1000 ud`) sin afectar decimales (`"0.025 kg"`, `"0,4 g"`).
- [x] **Falso positivo de marca `"dia"`:** Resuelto en Sprint 6 — `normalizeSearchText` conserva `"día"` con tilde y las locuciones temporales (`"del dia"`, `"de dia"`, `"al dia"`, `"cada dia"`) mientras sigue eliminando la marca blanca `"Dia"`.
- [x] **Mapeo CP → `warehouse` en Mercadona sin sesión:** Resuelto en Sprint 6 — añadido flag `--warehouse=` y mapa provincial de fallback `PROVINCE_WAREHOUSE_MAP` (`08`→`bcn1`, `46`→`vlc1`, `41`→`svq1`, etc.) ante HTTP 401.
- [x] **Formatos no estándar de Mercadona en droguería/hogar *(Sprint 7)*:** Resuelto y auditado en las 152 categorías completas — `dz` (1 producto) ahora convierte a `ud`; los `22` productos con `lv` (lavados) resuelven su peso/volumen real (`L`/`kg`/`ud`) sin mezclar `€/lv`; únicamente `2` productos con `m` (metros: papel de aluminio y film transparente) quedan con `unit_type: null` / `unit_price: null` de forma intencionada (`99,95 %` de cobertura válida en Mercadona).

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
