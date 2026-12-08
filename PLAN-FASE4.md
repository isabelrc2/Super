# PLAN-FASE4.md — Cobertura Total a Coste 0 €: Open Prices, Apify Free Tier Semanal, Extracción Híbrida Lidl/Aldi y OCR de Tickets

> **Prerrequisito cumplido:** Fases 1, 2 y 3 (Sprints 1–21) completadas, auditadas y verificadas en producción (`224/224` tests en verde, `0` alertas en Supabase security advisor y `0` filas mock en base de datos).
> **Propósito:** Incorporar datos reales, vigentes y trazables para **Carrefour, Alcampo, El Corte Inglés / Hipercor, Lidl y Aldi** manteniendo un **coste operativo estricto de 0,00 €/mes** (sin tarjetas de crédito requeridas y sin evadir jamás bloqueos WAF o CAPTCHAs), combinando:
> 1. **Opción 1 — API abierta y gratuita de Open Prices (`prices.openfoodfacts.org`)** cruzada automáticamente por código **EAN**.
> 2. **Opción 4 — Modo Apify Free Tier semanal con tope estricto de cuota (`$5 USD/mes` gratis sin tarjeta)** integrado en `workers/sync-aggregator.ts`.
> 3. **Opción 2 — Extracción híbrida de Lidl y Aldi (catálogo web + ofertas semanales con `valid_until`) + OCR gratuito de tickets físicos/PDF + registro de precio en 1 toque desde `/escaner`**.

---

## 1. Punto de Partida Verificado (Cierre de Fase 3 · Commit `4b0dea6`)

- **Catálogo real activo en Supabase (`gjjdbqttkslohcrobqok`):**
  - **5 supermercados con API interna directa diaria (`direct_internal_api`):** `Consum` (`9.325`), `BM Supermercados` (`7.466`), `Ahorramas` (`6.726`), `Dia` (`5.699`) y `Mercadona` (`4.440`) → **`33.656` productos reales** (`0` filas mock) y **`79.750` registros históricos en `price_records`**.
  - **3 supermercados de Oleada 3 registrados (`third_party_aggregator`):** `Carrefour` (`carrefour`), `Alcampo` (`alcampo`) y `El Corte Inglés` (`eci`), conectados al contrato único `workers/lib/ingest.ts` a través de `workers/sync-aggregator.ts`.
- **Calidad de normalización y cruce canónico:** `99,03 %` (`33.331 / 33.656`) con unidad base (`kg` | `l` | `ud`) y `unit_price` válidos; `14.050` productos cruzados por EAN exacto (Nivel 1), `8.769` por marca blanca (Nivel 2) y `10.512` por `pg_trgm > 0.85` (Nivel 3), formando **`3.131` grupos comparativos en 2+ supermercados** y **`456` en 3+ supermercados**.
- **Capa de producto operativa:** Auth progresiva (`@supabase/ssr`), radar `/ofertas` (bajadas, reduflación y acopio), grupos de sustitutos `/grupos`, listas colaborativas con división de gastos `/listas`, optimizador de cesta con promos/tarjetas club/peso `/listas/[id]/optimizar`, escáner EAN `/escaner` (`< 500 ms`) y nutrición asíncrona Open Food Facts (`product_nutrition`).

---

## 2. Reglas de Oro y Límites Éticos/Técnicos de Fase 4

1. **Coste estricto 0,00 €/mes (cero riesgo de facturación):**
   - Ninguna integración de Fase 4 exige introducir tarjeta bancaria.
   - Open Prices (`prices.openfoodfacts.org`) es 100 % abierto y gratuito.
   - El plan gratuito de **Apify** otorga **$5 USD mensuales sin tarjeta de crédito** (si el saldo gratuito se agota, Apify pausa la ejecución hasta el mes siguiente sin generar cargos).
   - El OCR de tickets funciona con parser determinista de PDFs/texto digital y, opcionalmente, con el nivel gratuito sin coste de Gemini Flash (`GEMINI_API_KEY`).
2. **Prohibición absoluta de evasión anti-bot o resolución de CAPTCHAs:**
   - Ningún worker, script, test o navegador de `Super` intentará jamás resolver, esquivar o puentear retos Cloudflare Turnstile, Akamai Bot Manager, AWS WAF Challenge o cualquier CAPTCHA.
   - Si una página pública de `aldi.es` o `lidl.es` activase en el futuro un reto anti-bot o CAPTCHA, el conector directo se detiene limpiamente (`recordFailedSyncRun()`) y esa cadena se alimenta mediante Open Prices, tickets digitales y/o el conector autorizado de agregador.
3. **Contrato único obligatorio (`RawSupermarketProduct` → `workers/lib/ingest.ts`):**
   - Tanto `sync-open-prices.ts`, como `sync-aggregator.ts` (`--provider=apify`), `sync-aldi.ts`, `sync-lidl.ts`, el registro desde `/escaner` y la confirmación de `/tickets` persisten **exclusivamente** a través de `ingestProducts()`, respetando la ventana diferencial de 24 h, el *circuit breaker* y `sync_runs`.
4. **Transparencia total del origen del precio (`data_origin`) y caducidad (`valid_until`):**
   - Todo registro en `price_records` lleva etiquetado su origen (`ecommerce_api`, `aggregator_apify`, `open_prices`, `web_catalog`, `weekly_offer`, `receipt_ocr`, `aisle_scanner`).
   - Las ofertas temporales de folleto/campaña semanal (`weekly_offer`) incluyen siempre `valid_until` para desaparecer automáticamente del buscador en cuanto expiran (`valid_until IS NULL OR valid_until >= NOW()`).
   - Los precios exclusivos de fidelización (*Lidl Plus*, *El Club Carrefour*, *Club Alcampo*, *Club Dia*, *Mundo Consum*, *Cuenta BM*) se guardan en `loyalty_price` sin falsear el `price` general accesible a cualquier comprador.
5. **Calidad y seguridad:**
   - Tests 100 % deterministas sin red (`workers/fixtures/*`), `0` alertas en `get_advisors` (`security` y `performance`), RLS con `(select auth.uid())` y políticas separadas por operación.
   - Ningún sprint se cierra ni se sube a `origin/master` sin pasar `npm test`, `npm run typecheck` y `npm run build` en verde.

---

## 3. Arquitectura de Cobertura Gratuita en 3 Canales (10 Supermercados)

| Supermercado | `slug` | `data_source` | Canal principal (0 €) | Canal complementario (0 €) |
| :--- | :--- | :--- | :--- | :--- |
| **Mercadona** | `mercadona` | `direct_internal_api` | API directa diaria (`4.440` prod.) | — |
| **Dia** | `dia` | `direct_internal_api` | API directa diaria (`5.699` prod.) | — |
| **BM Supermercados** | `bm` | `direct_internal_api` | API TOL diaria (`7.466` prod. + EAN) | — |
| **Ahorramas** | `ahorramas` | `direct_internal_api` | Conector SFCC diario (`6.726` prod.) | — |
| **Consum** | `consum` | `direct_internal_api` | API TOL diaria (`9.325` prod. + EAN) | — |
| **Carrefour** | `carrefour` | `third_party_aggregator` | Open Prices diario por EAN (Opción 1) | Apify Free Tier semanal (Opción 4) + Tickets/Escáner (Opción 2) |
| **Alcampo** | `alcampo` | `third_party_aggregator` | Open Prices diario por EAN (Opción 1) | Apify Free Tier semanal (Opción 4) + Tickets/Escáner (Opción 2) |
| **El Corte Inglés / Hipercor** | `eci` | `third_party_aggregator` | Open Prices diario por EAN (Opción 1) | Apify Free Tier semanal (Opción 4) + Tickets/Escáner (Opción 2) |
| **Aldi** | `aldi` | `hybrid_web_and_receipts` | Catálogo web + ofertas `aldi.es` (Opción 2) | Open Prices por EAN + Tickets/Escáner |
| **Lidl** | `lidl` | `hybrid_web_and_receipts` | Ofertas semanales `lidl.es` + *Lidl Plus* (Opción 2) | Open Prices por EAN + Tickets digitales *Lidl Plus*/Escáner |

---

### 3.1 Canal 1 (Opción 1): Worker Automático de Open Prices (`workers/sync-open-prices.ts`)

- **Fuente oficial:** `https://prices.openfoodfacts.org/api/v1/prices` y `https://prices.openfoodfacts.org/api/v1/locations` (Open Food Facts, API pública sin clave).
- **Funcionamiento:**
  1. Descarga ubicaciones OSM en España (`location__osm_address_country_code=ES`) y tiendas `ONLINE` `.es` cuyo nombre/dominio coincida con `Carrefour` (incluyendo *Carrefour Market* / *Carrefour Express*), `Alcampo`, `El Corte Inglés` / `Hipercor` / `Supercor`, `Lidl` o `Aldi`, priorizando tiendas de la Comunidad de Madrid / CP `28010` y aceptando precios recientes en España (`<= 90 días` por defecto, ajustable con `--max-age-days=<N>`).
  2. Filtra precios en `currency=EUR` con `product_code` (EAN-8 / EAN-13 válido) y cruza contra los `> 14.000` EANs de `canonical_products` y `supermarket_products` (enriqueciendo nombre/formato/marca desde nuestro propio catálogo canónico cuando Open Prices solo devuelve el EAN y el precio).
  3. Respeta *rate limiting* con `User-Agent: SuperComparadorES/1.0`, *jitter* de `1.000–1.500 ms` entre páginas y `fetchWithRetry`.
  4. Persiste vía `ingestProducts()` con `dataOrigin: 'open_prices'`.

---

### 3.2 Canal 2 (Opción 4): Modo Apify Free Tier Semanal en `workers/sync-aggregator.ts`

- **Cómo se garantiza coste 0,00 €/mes:**
  1. **Separación del cron diario:** Se retira o condiciona la ejecución diaria para que Apify corra **únicamente 1 vez por semana** en un workflow propio `.github/workflows/sync-wave3-weekly.yml` (`cron: '23 4 * * 0'`, domingos 05:23 CET, más `workflow_dispatch` manual).
  2. **Tope estricto de ítems (`--max-items=400` por supermercado por defecto en modo `apify`):** Limita el volumen procesado y permite acotar los *Actor Tasks* de Apify a las categorías esenciales de la cesta (leche y lácteos, aceite, huevos, arroz, pasta, legumbres, conservas, café, panadería y limpieza básica), consumiendo ~`$0.80–$1.20 USD/mes` sobre los `$5.00 USD/mes` gratuitos.
- **Adaptador nativo `--provider=apify` en `workers/sync-aggregator.ts`:**
  - Lee variables opcionales en `.env.local` / GitHub Secrets:
    - `APIFY_API_TOKEN`: token gratuito de Apify.
    - `APIFY_CARREFOUR_SOURCE`, `APIFY_ECI_SOURCE`, `APIFY_ALCAMPO_SOURCE`: acepta tanto un `datasetId` (`dataset:Wkzb...`, lectura directa `GET https://api.apify.com/v2/datasets/{id}/items?clean=true&format=json&limit={maxItems}`) como un `actorTaskId` (`task:usuario~mi-tarea-carrefour`, ejecución acotada `POST https://api.apify.com/v2/actor-tasks/{id}/run-sync-get-dataset-items?clean=true&format=json&limit={maxItems}`).
  - Normalizador flexible `mapApifyItemToExternalPayload(raw, defaultSlug)` que reconoce las claves habituales de los actores de supermercados en Apify (`title` / `name` / `productName`, `price` / `currentPrice` / `salesPrice`, `unitPrice` / `pricePerUnit`, `ean` / `gtin` / `barcode`, `sku` / `id` / `productId`, `brand`, `url` / `productUrl`, `image` / `imageUrl`, `category` / `breadcrumbs`) sin requerir servidor intermedio.
  - Si `APIFY_API_TOKEN` no está configurado, el workflow semanal termina limpiamente (`skipped`) sin errores.

#### Guía rápida (3 minutos, 0 € y sin tarjeta) para activar Apify cuando quieras
1. Crea una cuenta gratuita en `https://console.apify.com/sign-up` (plan **Free**, incluye `$5/mes` automáticos; **no** introduzcas tarjeta de crédito).
2. En Apify Console, configura hasta 3 *Saved Tasks* (o ejecuta manualmente un Actor de Carrefour / Alcampo / El Corte Inglés acotado a tus URLs de categorías básicas y `maxItems: 400`).
3. Ve a **Settings → Integrations** y copia tu **Personal API Token**.
4. Pega en `.env.local` (y en *GitHub → Settings → Secrets and variables → Actions*):
   - `APIFY_API_TOKEN=...`
   - `APIFY_CARREFOUR_SOURCE=task:...` (o `dataset:...`)
   - `APIFY_ALCAMPO_SOURCE=task:...` (o `dataset:...`)
   - `APIFY_ECI_SOURCE=task:...` (o `dataset:...`)

---

### 3.3 Canal 3 (Opción 2): Lidl y Aldi Híbridos + OCR de Tickets + Precio en 1 Toque (`/escaner` y `/tickets`)

1. **Aldi (`workers/sync-aldi.ts`):**
   - Extrae el surtido fijo estructurado de `aldi.es/productos/` (`dataOrigin: 'web_catalog'`) y las promociones activas de `aldi.es/ofertas` (`dataOrigin: 'weekly_offer'`) capturando obligatoriamente `validUntil` para que caduquen solas.
   - *Por qué no apps de delivery (Glovo/Uber Eats):* descartadas por aplicar recargos del `10–20 %` sobre el precio real de tienda física.
2. **Lidl (`workers/sync-lidl.ts`):**
   - Extrae campañas semanales de alimentación de `lidl.es` (`dataOrigin: 'weekly_offer'`), capturando marca propia (*Milbona*, *Realvalle*, *Baresa*, *Alesto*, *Chef Select*, *Cien*, *W5*, *Formil*), formato, PVP estándar, precio exclusivo **Lidl Plus** (`loyaltyPrice`) y fecha de fin de vigencia (`validUntil`).
   - Se programa lunes y jueves en GitHub Actions coincidiendo con las renovaciones de campaña de Lidl.
3. **Registro de precio en 1 toque desde `/escaner` ("En el pasillo"):**
   - Cuando un usuario autenticado escanea un EAN en `/escaner`, ve la comparativa actual y un botón rápido **"Registrar precio visto en tienda"**: elige el supermercado (`Carrefour`, `Alcampo`, `El Corte Inglés`, `Lidl`, `Aldi`, etc.) e introduce el PVP de la etiqueta ( más precio club opcional).
   - Validación anti-outliers en servidor: rechaza precios `<= 0` o desviaciones absurdas (`> 4x` o `< 0.2x` respecto a la mediana canónica del EAN salvo confirmación explícita) e ingesta vía `ingestProducts()` con `dataOrigin: 'aisle_scanner'`.
4. **Pipeline gratuito de Tickets físicos y digitales (`/tickets`):**
   - Permite subir:
     - **Tickets digitales PDF / texto** (*App Lidl Plus*, *Mi Carrefour*, *App Alcampo*, *El Corte Inglés*): extracción determinista instantánea en servidor sin gastar cuota de IA.
     - **Fotos de tickets físicos** (*Aldi*, *Lidl*, *Carrefour*, *Alcampo*, *ECI*): extracción multimodal estructurada JSON usando `GEMINI_API_KEY` (nivel gratuito de Google AI Studio, `gemini-2.5-flash`) cuando esté configurada.
   - **Diccionario determinista de abreviaturas de caja (`src/lib/receipt-abbreviations.ts`):** expande textos truncados reales (ej. `LECHE ENT MILBONA 1L` → `Leche entera Milbona 1 L`, `AOVE ALMAZARA 1L` → `Aceite de oliva virgen extra 1 L`) antes de cruzar con `src/lib/normalizer.ts` y sugerir el `canonical_product_id` más cercano.
   - **Revisión humana en 1 clic antes de guardar:** el usuario revisa la tabla de líneas detectadas, corrige si alguna línea no procede y pulsa *"Confirmar y actualizar precios"*, persistiendo en `receipt_uploads` + `ingestProducts()` (`dataOrigin: 'receipt_ocr'`).

---

## 4. Esquema SQL Blindado (`supabase/migrations/009_phase4_hybrid_sources_and_receipts.sql`)

```sql
-- ============================================================================
-- MIGRACIÓN 009: Fase 4 — Lidl, Aldi, Trazabilidad data_origin y Tickets RLS
-- ============================================================================

-- 1. Registrar Lidl y Aldi en public.supermarkets
INSERT INTO public.supermarkets (slug, name, data_source) VALUES
  ('lidl', 'Lidl', 'hybrid_web_and_receipts'),
  ('aldi', 'Aldi', 'hybrid_web_and_receipts')
ON CONFLICT (slug) DO NOTHING;

-- 2. Trazabilidad de origen del precio en price_records
ALTER TABLE public.price_records
  ADD COLUMN IF NOT EXISTS data_origin TEXT NOT NULL DEFAULT 'ecommerce_api'
    CHECK (data_origin IN (
      'ecommerce_api',
      'aggregator_apify',
      'open_prices',
      'web_catalog',
      'weekly_offer',
      'receipt_ocr',
      'aisle_scanner'
    ));

-- 3. Auditoría privada de tickets subidos por usuarios autenticados
CREATE TABLE IF NOT EXISTS public.receipt_uploads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  supermarket_id UUID NOT NULL REFERENCES public.supermarkets(id) ON DELETE CASCADE,
  postal_code VARCHAR(5) NOT NULL DEFAULT '28010',
  purchase_date DATE NOT NULL DEFAULT CURRENT_DATE,
  source_type TEXT NOT NULL CHECK (source_type IN ('digital_pdf', 'photo_ocr', 'manual_text')),
  items_detected INT NOT NULL DEFAULT 0 CHECK (items_detected >= 0),
  items_ingested INT NOT NULL DEFAULT 0 CHECK (items_ingested >= 0),
  parsed_payload JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_receipt_uploads_user ON public.receipt_uploads(user_id);
CREATE INDEX IF NOT EXISTS idx_receipt_uploads_supermarket ON public.receipt_uploads(supermarket_id);

ALTER TABLE public.receipt_uploads ENABLE ROW LEVEL SECURITY;

-- Políticas separadas por operación con (select auth.uid()) -> 0 warnings en advisors
CREATE POLICY "select_own_receipt_uploads" ON public.receipt_uploads
  FOR SELECT TO authenticated
  USING ((select auth.uid()) = user_id);

CREATE POLICY "insert_own_receipt_uploads" ON public.receipt_uploads
  FOR INSERT TO authenticated
  WITH CHECK ((select auth.uid()) = user_id);

CREATE POLICY "delete_own_receipt_uploads" ON public.receipt_uploads
  FOR DELETE TO authenticated
  USING ((select auth.uid()) = user_id);
```

*(Nota de implementación para Sprint 22: actualizar también `private.mv_product_price_trends` y `public.get_product_price_trends` manteniendo el esquema no expuesto `private` y permisos `SECURITY INVOKER` / `service_role` del Sprint 12 para exponer `data_origin` con `0` alertas en `get_advisors`).*

---

## 5. Hoja de Ruta por Sprints (Fase 4 — Sprints 22 a 24)

### Sprint 22 — Migración `009` (`lidl`, `aldi`, `data_origin`), Open Prices API (Opción 1) y Modo Apify Free Tier Semanal (Opción 4)
- **Crear:**
  - `supabase/migrations/009_phase4_hybrid_sources_and_receipts.sql` (y sincronizar `supabase/schema.sql`).
  - `workers/sync-open-prices.ts`, `workers/fixtures/open-prices-sample.json` y `workers/sync-open-prices.test.ts` (`"sync:open-prices"` en `package.json`).
  - `.github/workflows/sync-wave3-weekly.yml` (cron semanal domingos + `workflow_dispatch` con `max_items` default `400`, ejecutado solo si existe `APIFY_API_TOKEN`).
- **Modificar:**
  - `workers/lib/types.ts`, `workers/lib/ingest.ts` y `workers/lib/ingest.test.ts`: propagar `dataOrigin` a `price_records`.
  - `workers/sync-aggregator.ts` y `workers/sync-aggregator.test.ts`: añadir `--provider=generic|apify`, `--max-items=400`, lectura de `APIFY_API_TOKEN` + `APIFY_*_SOURCE` (`dataset:...` o `task:...`) y mapeo flexible de esquemas de actores Apify con `dataOrigin: 'aggregator_apify'`.
  - `src/types/database.ts`, `src/lib/normalizer.ts`, `workers/match-products.ts`, `src/lib/basket-optimizer.ts` (`lidl_plus`), `src/lib/search-service.ts` y componentes UI: añadir `lidl` (`blue`), `aldi` (`cyan`) e insignia discreta de origen del dato (`Tienda online`, `Open Prices`, `Oferta semanal`, `Ticket verificado`, etc.).
  - `.github/workflows/sync-prices.yml`: añadir paso nocturno `npm run sync:open-prices` (`continue-on-error: true`).
- **Criterios de aceptación (Sprint 22 completado):**
  - [x] Migración `009` aplicada en Supabase con `0` alertas en `get_advisors` (`security` y `performance`).
  - [x] `npm run sync:open-prices` ingesta precios reales en España desde `prices.openfoodfacts.org` (`68` productos: `carrefour: 46`, `lidl: 18`, `eci: 3`, `aldi: 1`; ventana diferencial 24 h verificada con `0` duplicados) y registra `status = 'ok'` en `sync_runs`.
  - [x] `sync-aggregator.ts --provider=apify --max-items=400` cubierto con tests deterministas sobre *fixtures* reales de Apify y workflow semanal `.github/workflows/sync-wave3-weekly.yml`.
  - [x] `npm test` (`235/235`), `npm run typecheck` y `npm run build` en verde.

---

### Sprint 23 — Conectores Híbridos Gratuitos de Aldi y Lidl (Catálogo Web, Ofertas Semanales y *Lidl Plus*)
- **Prerrequisito técnico:** Capturar *fixtures* reales sin WAF de `aldi.es` (`/productos` y `/ofertas`) y `lidl.es` (ofertas semanales de alimentación) en `workers/fixtures/aldi-*.{html,json}` y `workers/fixtures/lidl-*.{html,json}` (si alguna ruta presentara reto anti-bot/CAPTCHA, aplicar estrictamente la Regla de Oro n.º 2 sin intentar evadirlo).
- **Crear:**
  - `workers/sync-aldi.ts` + `workers/sync-aldi.test.ts` (`"sync:aldi"` en `package.json`, `dataOrigin: 'web_catalog'` y `'weekly_offer'` con `validUntil`).
  - `workers/sync-lidl.ts` + `workers/sync-lidl.test.ts` (`"sync:lidl"` en `package.json`, `dataOrigin: 'weekly_offer'`, extracción de `loyaltyPrice` para *Lidl Plus* y `validUntil` obligatorio).
- **Modificar:**
  - `src/lib/normalizer.ts` (`workers/normalizer.test.ts`) y `workers/match-products.ts` (`workers/match-products.test.ts`): afinar todas las marcas blancas de Lidl (*Milbona*, *Realvalle*, *Baresa*, *Alesto*, *Chef Select*, *Cien*, *W5*, *Formil*, *Combino*, *Solevita*, *Crownfield*, *Gelatelli*) y Aldi (*Milsani*, *GutBio*, *El Horno*, *La Cocina*, *Esselt*, *Tandil*, *Lacura*, *Moser Roth*).
  - `.github/workflows/sync-prices.yml`: ejecutar `sync:aldi` y `sync:lidl` (lunes y jueves o diario ligero con `continue-on-error: true`) antes de `sync:match` y `sync:trends`.
- **Criterios de aceptación (Sprint 23 completado):**
  - [x] Ofertas caducadas (`valid_until < NOW()`) nunca aparecen como vigentes en `/` ni en `/ofertas` (filtrado SQL + validación en tiempo real `isPriceRecordValid` en `selectLatestPriceRecords` y `mapTrendRowsToRadarItems`).
  - [x] Precios *Lidl Plus* se muestran como `loyalty_price` en `/` y `/ofertas` (manteniendo ordenación por PVP general) y se aplican en `/listas/[id]/optimizar` únicamente cuando el usuario activa la tarjeta `lidl_plus`.
  - [x] Ingesta verificada en `sync_runs` (`aldi`: `2.525` productos únicos — `2.815` catálogo fijo + `76` ofertas semanales; `lidl`: `101` ofertas semanales vigentes con `15` precios *Lidl Plus*; ventana diferencial 24 h verificada con `0` duplicados), cruce en `canonical_products` (**`3.901` grupos en 2+ supermercados**, **`851` en 3+ supermercados**, cobertura global `98,87 %`), `npm test` (`253/253`), `npm run typecheck` y `npm run build` en verde.

---

### Sprint 24 — OCR Gratuito de Tickets (`/tickets`) y Registro de Precio en 1 Toque desde `/escaner`
- **Crear:**
  - `src/lib/receipt-abbreviations.ts` + `src/lib/receipt-abbreviations.test.ts`: diccionario determinista de expansión de abreviaturas de tickets españoles (Lidl, Aldi, Carrefour, Alcampo, ECI) + parser de texto/PDF digital de *Lidl Plus* / *Mi Carrefour* / *Alcampo*.
  - `src/lib/receipt-ocr-service.ts` + `src/lib/receipt-ocr-service.test.ts`: extracción multimodal opcional vía Gemini Flash Free Tier (`GEMINI_API_KEY` si está presente) + fallback determinista de texto/PDF, validación anti-outliers (`0.2x..4x` mediana canónica) y persistencia vía `ingestProducts()` (`dataOrigin: 'receipt_ocr'`) + registro en `public.receipt_uploads`.
  - `src/app/api/products/ean/[ean]/report-price/route.ts`: endpoint autenticado (`@supabase/ssr` + validación anti-outliers) para guardar en 1 toque un precio visto en tienda desde `/escaner` (`dataOrigin: 'aisle_scanner'`).
  - `src/app/api/receipts/parse/route.ts`, `src/app/api/receipts/confirm/route.ts`, `src/app/tickets/page.tsx` y `src/components/ReceiptUploader.tsx` + enlace **Tickets** (`/tickets`) en `src/components/AppNavbar.tsx`.
- **Modificar:**
  - `src/components/BarcodeScanner.tsx`: añadir formulario rápido plegable *"¿Estás viendo otro precio en tienda? Regístralo en 1 toque"* con selector de los 10 supermercados y actualización inmediata de la comparativa.
- **Criterios de aceptación (Sprint 24 completado):**
  - [x] Subir un ticket digital PDF/texto o fixture de imagen extrae líneas, expande abreviaturas de caja (`src/lib/receipt-abbreviations.ts` con extractor PDF `/FlateDecode` + `ToUnicode` sin dependencias externas), sugiere emparejamiento en `canonical_products` (EAN → clave marca blanca → `pg_trgm`) y, tras confirmar, actualiza precios reales vía `ingestProducts()` con `data_origin = 'receipt_ocr'` respetando RLS en `public.receipt_uploads` (`0` alertas en Supabase security advisor).
  - [x] Registrar un precio en `/escaner` (`POST /api/products/ean/[ean]/report-price`) persiste vía `ingestProducts()` con `data_origin = 'aisle_scanner'`, rechaza outliers (`< 0.2x` / `> 4.0x` mediana canónica con `422 PRICE_OUTLIER` y confirmación explícita opcional) y refresca la comparativa del EAN al instante.
  - [x] Suite completa de tests (`271/271` en `23` suites), `npm run typecheck`, `npm run build` (`ƒ /tickets` `5.92 kB`, `ƒ /escaner` `9.09 kB`) y `npm run verify:supabase` en verde.
