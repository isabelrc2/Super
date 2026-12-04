# PLAN-FASE2.md — Backend de Ingesta Real (Oleada 1: APIs Directas)

## Objetivo
Sustituir los datos de prueba por catálogos reales de supermercados con API JSON directa (Mercadona completo, Dia y opcionalmente Consum), añadir emparejamiento entre productos equivalentes (`canonical_products`) y automatizar la sincronización diaria sin costes de infraestructura.

## Reglas obligatorias para el agente (`agy`)
1. **Un sprint por sesión:** Ejecuta únicamente el sprint solicitado. Al terminar, corre todos los tests y `npm run build` antes de darlo por cerrado.
2. **Cero regresiones:** No rompas ninguno de los 68 tests existentes de los Sprints 1–5.
3. **Código postal por defecto:** `28010` (configurable vía argumento CLI `--cp=28010`).
4. **Seguridad y secretos:** Nunca escribas claves ni tokens en código, logs o commits. Lee siempre desde `.env.local` o variables de entorno.
5. **Protección del plan gratuito de Supabase:** Inserta registros históricos en `price_records` solo cuando cambie el precio o hayan pasado más de 24 horas desde el último registro del mismo producto.
6. **Migraciones versionadas:** Todo cambio de esquema debe quedar guardado en `supabase/migrations/` y aplicarse en Supabase antes de probar el código que dependa de él.

---

## Sprint 6 — Capa común de ingesta, EAN y tabla de auditoría (`sync_runs`)

### Objetivo
Desacoplar la escritura en Supabase de cada conector individual para que todos los supermercados compartan el mismo contrato, escritura diferencial de precios y registro de ejecuciones.

### Archivos a crear / modificar
- **Crear:** `supabase/migrations/002_sync_runs_and_ean.sql`
  - Añadir columna `ean TEXT` (con índice) a `products` si no existe.
  - Crear tabla `sync_runs` (`id`, `supermarket_slug`, `postal_code`, `started_at`, `finished_at`, `status` [`running`|`ok`|`error`], `products_fetched`, `products_upserted`, `prices_inserted`, `error_message`).
- **Crear:** `workers/lib/types.ts`
  - Definir `RawSupermarketProduct` (`supermarketSlug`, `externalId`, `ean`, `name`, `brand`, `price`, `referencePrice`, `packSizeText`, `categoryPath`, `imageUrl`, `postalCode`) e `IngestResult`.
- **Crear:** `workers/lib/ingest.ts`
  - Pipeline compartido: normalización con `src/lib/normalizer.ts`, *upsert* en `products` por `(supermarket_id, external_id)`, inserción diferencial en `price_records` (solo si el precio varió o la última muestra tiene más de 24 h) y registro en `sync_runs`.
  - Incluir *circuit breaker*: si `products.length === 0`, abortar sin borrar datos previos y marcar `sync_runs.status = 'error'`.
- **Crear:** `workers/lib/ingest.test.ts`
  - Tests unitarios para escritura diferencial (no duplica si el precio no cambia en menos de 24 h; sí inserta si cambia el precio o pasan más de 24 h) y *circuit breaker*.
- **Modificar:** `workers/sync-mercadona.ts` y `workers/sync-mercadona.test.ts`
  - Refactorizar para devolver `RawSupermarketProduct[]` y delegar la persistencia a `workers/lib/ingest.ts`.
- **Modificar:** `package.json`
  - Añadir script `"sync:mercadona": "tsx workers/sync-mercadona.ts"`.

### Criterios de aceptación
- [x] Migración `002_sync_runs_and_ean.sql` aplicada en Supabase.
- [x] Todos los tests anteriores (68) + nuevos tests de `ingest.test.ts` en verde.
- [x] Ejecutar `npm run sync:mercadona -- --limit-categories=2` crea una fila `ok` en `sync_runs`.
- [x] Re-ejecutar inmediatamente el mismo comando inserta `0` filas nuevas en `price_records`.
- [x] `npm run build` en verde.

---

## Sprint 7 — Escalado completo de Mercadona (152 categorías) y auditoría del normalizador

### Objetivo
Ingestar el catálogo completo de Mercadona de forma respetuosa (*rate limiting*) y depurar el normalizador con casos límite reales.

### Archivos a crear / modificar
- **Modificar:** `workers/sync-mercadona.ts`
  - Añadir pausa aleatoria (*jitter*) de 300–600 ms entre peticiones de categoría.
  - Añadir reintento con *backoff* exponencial (máx. 3 intentos) ante respuestas HTTP `429` o `5xx`.
  - Añadir control de tasa de error: si más del 10 % de las categorías fallan, marcar el run como `error` parcial y registrar el resumen.
- **Crear:** `workers/audit-normalizer.ts`
  - Script que consulta Supabase y muestra por consola: total de productos, porcentaje con `unit_price` válido y lista de los 30 primeros productos con unidad desconocida o `unit_price` nulo.
- **Modificar:** `src/lib/normalizer.ts` y `workers/normalizer.test.ts`
  - Corregir los patrones reales detectados por `audit-normalizer.ts` (packs mixtos, formatos a granel, abreviaturas) y añadir sus tests unitarios.
- **Modificar:** `package.json`
  - Añadir script `"audit:normalizer": "tsx workers/audit-normalizer.ts"`.

### Criterios de aceptación
- [ ] Ejecución completa de `npm run sync:mercadona` (CP `28010`, sin `--limit-categories`) finaliza con estado `ok` en `sync_runs` y más de 3.500 productos en Supabase.
- [ ] `npm run audit:normalizer` confirma más del 90 % del catálogo con `unit_price` y unidad base válidos.
- [ ] Todos los nuevos casos límite quedan cubiertos en `workers/normalizer.test.ts`.
- [ ] Suite completa de tests y `npm run build` en verde.

---

## Sprint 8 — Conector directo de Dia (`workers/sync-dia.ts`)

### Prerrequisito manual antes de iniciar el sprint
Capturar desde DevTools en `dia.es` (CP `28010`, pestaña Network -> Fetch/XHR) dos respuestas JSON reales y guardarlas en:
- `workers/fixtures/dia-categories.json`
- `workers/fixtures/dia-products.json`

### Objetivo
Construir el conector real contra la API JSON interna de Dia, reemplazar los datos mock de Dia en Supabase y dejarlo integrado en el pipeline común.

### Archivos a crear / modificar
- **Crear:** `workers/sync-dia.ts`
  - Cliente HTTP con cabeceras válidas (`User-Agent`, `Accept`, cabeceras de sesión/CP `28010`), *jitter* de 400–700 ms y *backoff* exponencial.
  - Mapeo del JSON de Dia a `RawSupermarketProduct` (extrayendo `ean` si aparece en el payload o URL de imagen).
  - Soporte para flag `--limit-categories=N` para pruebas rápidas.
  - Persistencia vía `workers/lib/ingest.ts`.
- **Crear:** `workers/sync-dia.test.ts`
  - Tests unitarios usando los *fixtures* reales de `workers/fixtures/` (parsing de categorías, precios, EAN y formatos).
- **Crear:** `workers/cleanup-mocks.ts` (o comando puntual)
  - Limpiar los productos mock antiguos de Dia en Supabase antes de la ingesta real (sin tocar los datos mock de Carrefour todavía).
- **Modificar:** `package.json`
  - Añadir script `"sync:dia": "tsx workers/sync-dia.ts"`.

### Criterios de aceptación
- [ ] `workers/sync-dia.test.ts` en verde contra *fixtures* reales.
- [ ] `npm run sync:dia -- --limit-categories=3` ingesta productos reales de Dia en Supabase y registra `ok` en `sync_runs`.
- [ ] No quedan filas mock antiguas de Dia en la tabla `products`.
- [ ] Suite completa de tests y `npm run build` en verde.

---

## Sprint 9 — Conector directo de Consum *(Opcional / Recomendado)*

### Objetivo
Añadir un tercer supermercado real con API REST limpia y códigos EAN consistentes para validar comparaciones a 3 bandas antes de abordar supermercados con protección anti-bot.

### Archivos a crear / modificar
- **Crear:** `supabase/migrations/003_add_consum.sql`
  - Insertar `consum` en la tabla `supermarkets` (idempotente con `ON CONFLICT DO NOTHING`).
- **Crear:** `workers/fixtures/consum-sample.json`
- **Crear:** `workers/sync-consum.ts` y `workers/sync-consum.test.ts`
  - Conector contra la API REST de Consum con *jitter*, *backoff*, soporte `--limit-categories=N` y persistencia vía `workers/lib/ingest.ts`.
- **Modificar:** `package.json`
  - Añadir script `"sync:consum": "tsx workers/sync-consum.ts"`.

### Criterios de aceptación
- [ ] Migración `003_add_consum.sql` aplicada en Supabase.
- [ ] Tests de `sync-consum.test.ts` en verde.
- [ ] Ingesta real de Consum completada con registro `ok` en `sync_runs` y códigos `ean` poblados.

---

## Sprint 10 — Motor de emparejamiento (`canonical_products`) y cruce en `/api/search`

### Objetivo
Agrupar productos equivalentes entre distintos supermercados para mostrar comparativas reales ordenadas por precio unitario mínimo.

### Archivos a crear / modificar
- **Crear:** `supabase/migrations/004_canonical_products.sql`
  - Habilitar extensión `pg_trgm`.
  - Crear tabla `canonical_products` (`id`, `canonical_key` UNIQUE, `canonical_name`, `brand`, `category`, `base_unit`, `ean`, `created_at`).
  - Añadir columna `canonical_product_id` (FK a `canonical_products.id`) e índice en `products`.
- **Crear:** `workers/match-products.ts` y `workers/match-products.test.ts`
  - Emparejamiento en 3 niveles en cascada:
    1. **EAN exacto:** vincula productos con el mismo `ean` válido (marcas de fabricante).
    2. **Clave canónica determinista:** genera `canonical_key` a partir del normalizador (`categoria + producto_base + atributo_clave + unidad_base`) para marcas blancas (ej. `leche_entera_uht_l`).
    3. **Similitud difusa (`pg_trgm`):** enlaza huérfanos contra canónicos de la misma unidad base solo si la similitud supera `0.85`.
- **Modificar:** `src/lib/search-service.ts`, `src/lib/search-service.test.ts` y `src/app/api/search/route.ts`
  - Agrupar resultados por `canonical_product_id`, calcular el mejor precio unitario del grupo y ordenar las ofertas internas de menor a mayor `unit_price`.
- **Modificar:** `src/components/PriceComparator.tsx`
  - Renderizar tarjetas agrupadas mostrando los supermercados donde está disponible cada producto y destacando el ahorro frente al más caro.
- **Modificar:** `package.json`
  - Añadir script `"sync:match": "tsx workers/match-products.ts"`.

### Criterios de aceptación
- [ ] Migración `004_canonical_products.sql` aplicada en Supabase.
- [ ] `workers/match-products.test.ts` valida los 3 niveles (EAN, marca blanca y umbral de similitud).
- [ ] Ejecutar `npm run sync:match` enlaza productos reales entre Mercadona y Dia (y Consum si se ejecutó el Sprint 9).
- [ ] `GET /api/search?q=leche` devuelve grupos comparativos con ofertas de al menos 2 supermercados ordenadas por €/L.
- [ ] Suite completa de tests y `npm run build` en verde.

---

## Sprint 11 — Automatización nocturna (GitHub Actions) y observabilidad

### Objetivo
Mantener los precios actualizados automáticamente cada madrugada sin intervención manual y con alertas ante fallos.

### Archivos a crear / modificar
- **Crear:** `.github/workflows/sync-prices.yml`
  - Trigger diario `cron: '0 3 * * *'` (04:00 CET / 05:00 CEST) + `workflow_dispatch` para lanzarlo a mano desde GitHub.
  - Ejecución secuencial con `continue-on-error` por supermercado (si falla Dia, Mercadona sigue actualizándose) seguida de `npm run sync:match`.
  - Uso de GitHub Secrets (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`).
- **Modificar:** `src/app/api/search/route.ts` (o crear `src/app/api/health/route.ts`)
  - Exponer la fecha del último `sync_run` con estado `ok` por supermercado para alimentar la barra de frescura con datos reales.

### Criterios de aceptación
- [ ] Workflow `.github/workflows/sync-prices.yml` validado y subido a `origin/master`.
- [ ] Ejecución manual vía `workflow_dispatch` en GitHub Actions termina en verde usando los Secrets configurados.
- [ ] La barra de frescura en `/` refleja las fechas reales de `sync_runs`.

---

## Criterio de salida para abrir la Oleada 2 (Carrefour / Alcampo)
Pasar a conectores con agregador externo solo cuando:
1. GitHub Actions lleve al menos 7 días ejecutándose sin bloqueos.
2. Más del 90 % del catálogo activo tenga precio unitario válido.
3. Los productos básicos de la cesta se crucen correctamente entre Mercadona y Dia.