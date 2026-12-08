# PLAN-FASE3.md — Producto Inteligente, Sustitutos, Radar, Cesta Óptima y Expansión de Supermercados

> **Prerrequisito cumplido:** Fase 1 (Sprints 1–5) y Fase 2 — Oleada 1 (Sprints 6–11) completadas y verificadas en producción.
> **Propósito:** Unificar en una única hoja de ruta ejecutable:
> 1. La evolución de `Super` hacia un **gestor personal y colaborativo de compra inteligente** (sustitutos subjetivos, radar de precios y reduflación, listas con subsecciones, optimizador de cesta con promos/tarjetas club/peso, escáner EAN y nutrición objetiva).
> 2. La **arquitectura de extracción, reglas de operación y expansión de supermercados con e-commerce completo en España / Madrid (`28010`)**: cierre de Oleada 1 con **BM Supermercados** (plataforma TOL) y apertura controlada de **Oleada 2** (Alcampo, Ahorramas) y **Oleada 3** (Carrefour, El Corte Inglés / Hipercor vía agregador).

---

## 1. Punto de Partida Verificado y Alcance

### Estado real al cierre de Fase 2 (commit `120082c`)
- **Catálogo real en Supabase (`gjjdbqttkslohcrobqok`):** `19.388` productos activos (`Consum: 9.319`, `Dia: 5.629`, `Mercadona: 4.433`, `Carrefour: 7` mocks), `19.388` filas en `price_records` con escritura diferencial de 24 h.
- **Normalización y emparejamiento:** `99,09 %` (`19.212 / 19.388`) con unidad base (`kg` | `l` | `ud`) y `unit_price` válidos; `17.947` canónicos en `canonical_products`, **`598` grupos comparables en 2+ supermercados** y **`43` en 3+ supermercados**; `9.249` códigos EAN limpios (`99,25 %` en Consum).
- **Automatización y observabilidad:** `113/113` tests en verde, `npm run typecheck` y `npm run build` OK, `0` alertas en el advisor de seguridad de Supabase (RLS de solo `SELECT` para `anon`/`authenticated` y RPCs restringidos a `service_role`), `GET /api/health?cp=28010` conectado a `sync_runs` y workflow nocturno `.github/workflows/sync-prices.yml` (`cron: '17 3 * * *'`, `actions/checkout@v7` y `actions/setup-node@v7`).

### Fuera de alcance en Fase 3 (pospuesto hasta completar `PLAN-FASE3.md`)
- **Lidl y Aldi:** No disponen en España de tienda online completa de alimentación diaria. Su estrategia híbrida (catálogo web parcial, folletos semanales y OCR de tickets en `informe_fase_3_extracci_n_h_brida_lidl_y_aldi.md`) queda **excluida de Fase 3** y pospuesta a una futura **Fase 4** una vez completado este plan.
- **Spar:** Excluido por estructura de franquicias regionales fragmentadas sin web ni API nacional unificada.

---

## 2. Reglas de Oro de Arquitectura y Seguridad (Obligatorias para `agy`)

### Reglas de ejecución y calidad
1. **Un único sprint por sesión:** Ejecutar estrictamente el sprint solicitado manteniendo el `100 %` de los tests de Fases 1 y 2 (`113+`) en verde.
2. **Validación obligatoria:** Ningún sprint se cierra ni se sube a `origin/master` sin pasar `npm test`, `npm run typecheck` y `npm run build` en verde.
3. **Migraciones versionadas:** Todo cambio de esquema se guarda en `supabase/migrations/`, se aplica en Supabase antes de probar código dependiente y se refleja en el snapshot consolidado `supabase/schema.sql`.
4. **Separación estricta de credenciales:**
   - **Token MCP de Supabase (`sbp_...`):** uso exclusivo del agente vía MCP para administrar el proyecto y aplicar migraciones; el código de `Super` jamás lo referencia.
   - **Claves de proyecto (`.env.local` y GitHub Secrets):** `NEXT_PUBLIC_SUPABASE_URL` y `NEXT_PUBLIC_SUPABASE_ANON_KEY` para lectura pública/Auth controlada por RLS; `SUPABASE_SERVICE_ROLE_KEY` exclusiva en servidor y `workers/` para ingesta. Prohibido hardcodear, imprimir en logs o commitear secretos.

### Reglas de extracción de datos (Contrato Único de Ingesta)
5. **Contrato único (`RawSupermarketProduct` → `workers/lib/ingest.ts`):** Ningún conector escribe directamente en `supermarket_products` ni en `price_records` saltándose `ingestProducts()`.
6. **Protección del catálogo y cuota de Supabase:**
   - Ventana diferencial de **24 h** en `price_records` (solo inserta si cambia el precio/unitario o caduca la ventana).
   - **Circuit breaker:** si un conector devuelve `0` productos válidos o falla en más del `10 %` de las categorías, nunca ejecutar `DELETE` ni `TRUNCATE`; se conservan intactos los precios vigentes y se marca `sync_runs.status = 'error'`.
   - **Fallos previos a la ingesta:** todo conector debe llamar a `recordFailedSyncRun()` si falla la descarga inicial del menú/categorías.
7. **Las 4 reglas críticas de higiene HTTP:**
   - **Código postal obligatorio:** por defecto `28010`, aceptando siempre `--cp=28010` y `--postal-code=28010`.
   - **Recorrido por árbol de categorías, nunca por buscador:** listar categorías, extraer hojas y paginar hasta cubrir el 100 % del surtido.
   - **Jitter y backoff:** cabeceras realistas (`User-Agent`, `Accept`, `Accept-Language: es-ES,es;q=0.9`), pausas aleatorias de `300–700 ms` entre peticiones y reintentos con *backoff* exponencial (máx. 3 intentos ante HTTP `429` o `5xx`).
   - **Tests 100 % deterministas sin red:** toda la suite `*.test.ts` se ejecuta contra capturas reales guardadas en `workers/fixtures/` y mocks locales.

### Blindaje de rendimiento, RLS y Auth en Supabase (Capa de Producto)
8. **Cero llamadas síncronas a Open Food Facts:** Nunca consultar Open Food Facts desde `/api/search` ni dentro de `sync-*.ts`. El enriquecimiento ocurre exclusivamente en el worker nocturno desacoplado `workers/enrich-nutrition.ts`, consultando únicamente EANs nuevos ausentes en `product_nutrition`.
9. **RLS sin recursividad en listas colaborativas:** Todas las políticas de `shopping_lists`, `shopping_list_members`, `shopping_list_sections` y `shopping_list_items` delegan en la función `SECURITY DEFINER` `public.can_access_list(UUID)` apoyada en el índice compuesto `shopping_list_members(shopping_list_id, user_id)`.
10. **Vista materializada particionada por zona y refresco vía RPC:** `public.mv_product_price_trends` particiona por **`(supermarket_product_id, store_zone_id)`** (evitando mezclar precios de distintos códigos postales) y se refresca al finalizar `.github/workflows/sync-prices.yml` invocando `supabase.rpc('refresh_product_price_trends')` (`SECURITY DEFINER`, concedido únicamente a `service_role`). Se revoca el acceso PostgREST directo a la vista materializada y se lee a través de la vista/RPC segura para mantener `0` alertas en el advisor de seguridad de Supabase.
11. **Autenticación progresiva (`@supabase/ssr`):** `/`, `/ofertas` (pestañas públicas de mercado general y reduflación) y `/escaner` funcionan **sin registro obligatorio**. Las funciones personales y colaborativas (`/grupos`, `/listas`, *watchlists*, `user_profiles`) usan Supabase Auth con creación automática de perfil mediante trigger sobre `auth.users`.
12. **Herencia de EAN vía `canonical_products`:** Dado que Mercadona y el listado PLP de Dia no incluyen EAN pero Consum aporta `9.249` EANs limpios vinculados en `canonical_products`, el escáner `/escaner` y la nutrición `product_nutrition` cruzan tanto por `supermarket_products.ean_barcode` como por `canonical_products.ean`.

---

## 3. Trazabilidad Funcional y Mapa de Pantallas (UX)

### Trazabilidad completa de requisitos
| Requisito funcional | Pieza en Supabase (esquema real) | Pieza en Next.js / Workers / UX |
| :--- | :--- | :--- |
| Catalogar por marca, supermercado, tipo estándar o categoría propia | `supermarket_products` + `canonical_products` + `custom_categories` | `/` y `/grupos` |
| Sustitutos subjetivos + niveles de calidad + exclusiones | `custom_categories` + `custom_category_items` (`quality_tier`, `max_acceptable_unit_price`) + `user_product_exclusions` | `/grupos/[id]` + botón *"No mostrar"* |
| Comparativa visual de productos similares | `mv_product_price_trends` + vista `v_product_price_trends` | Barras horizontales proporcionales (`€/kg`, `€/L`, `€/ud`) |
| Seguimiento de precios, bajadas y **detector de reduflación** | `price_records` (`base_quantity`) + `mv_product_price_trends` (`is_shrinkflation`) + `price_watchlists` | `/ofertas`, insignias de variación, alertas de reduflación y *sparklines* 30/90 días |
| **Tamaño máximo de envase** y **peso estimado de la cesta** | `custom_categories.max_pack_size` + `supermarket_products.net_quantity` | Filtro en `src/lib/basket-optimizer.ts` + indicador de kg totales |
| **Promociones ("3x2", "2ª al 50 %")** y **tarjetas de club** | `user_profiles.loyalty_cards` + `price_records` (`promo_type`, `promo_min_units`, `loyalty_price`, `valid_until`) | Selector de tarjetas + cálculo de precio efectivo en `basket-optimizer.ts` |
| **Listas colaborativas**, subsecciones y **división de gastos** | `shopping_lists`, `shopping_list_members`, `shopping_list_sections`, `shopping_list_items` (`expense_scope`, `assigned_to_user_id`) + `can_access_list()` | `/listas/[id]` (subsecciones anidadas, modo Planificación/Supermercado y subtotales Común vs. Personal) |
| **Escáner EAN "En el pasillo"** y **alertas de acopio** | Índice `idx_products_ean` + `canonical_products.ean` + `custom_categories.is_non_perishable` | `/escaner` (cámara móvil `html5-qrcode`) + pestaña de acopio en `/ofertas` |
| **Nutrición, alérgenos y `€/100 g proteína`** (Open Food Facts) | Tabla satélite `product_nutrition` (PK `ean`) | Worker asíncrono `workers/enrich-nutrition.ts` + filtros dietéticos en `/` y `/grupos/[id]` |
| **Expansión de supermercados Madrid / España** | `supermarkets` + `store_zones` + `sync_runs` | `workers/sync-bm.ts` (TOL), `sync-alcampo.ts` (OSP), `sync-ahorramas.ts` (SFCC) y `sync-aggregator.ts` (Carrefour/ECI) |

### Mapa de pantallas (UX)
1. **`/` — Buscador y Comparativa Rápida:** Filtros por supermercado, marca, categoría, grupos propios y filtros dietéticos/alérgenos. Muestra insignias de bajada, mínimo de 30 días, alerta de reduflación y acciones rápidas (*+ Grupo*, *Seguir precio*, *Descartar*).
2. **`/grupos` y `/grupos/[id]` — Sustitutos y Comparativa Visual:** Gráfico de barras horizontales por `€/kg`, `€/L`, `€/ud` (y conmutador a `€/100 g de proteína` cuando exista nutrición), selector de `quality_tier`, límite de tamaño de envase (`max_pack_size`) y bandera `is_non_perishable` para acopio.
3. **`/ofertas` — Radar de Precios, Reduflación y Acopio:**
   - *Tus bajadas hoy* (sobre grupos, listas y *watchlists* del usuario).
   - *Momento de acopio* (no perecederos en mínimo de 30 días).
   - *Alertas de reduflación* (`is_shrinkflation = true`).
   - *Mercado general* (bajadas destacadas por supermercado, accesible sin login).
4. **`/listas` y `/listas/[id]` — Listas Colaborativas con Subsecciones:** Modos `general`, `supermarket` y `category`; subsecciones anidadas; ítems duales (producto concreto vs. grupo de sustitutos); etiquetas **Común / Personal** con subtotales separados; conmutador en 1 clic entre *Modo Planificación* y *Modo Supermercado*.
5. **`/listas/[id]/optimizar` — Panel de Cesta Óptima:** 3 escenarios comparativos, peso estimado de bolsas por supermercado, cálculo real de promociones `3x2` / `2ª al 50 %` y tarjetas club, y bloqueo manual de supermercado por ítem.
6. **`/escaner` — Modo "En el pasillo":** Escáner de código de barras EAN desde la cámara móvil (`html5-qrcode`) + entrada manual que devuelve en `< 500 ms` si ese producto está más barato en otro supermercado de tu CP o si está en mínimo de 30 días.

---

## 4. Esquema SQL Blindado (`supabase/migrations/005_user_product_layer.sql`)

> **Adaptación verificada al esquema real:** todas las referencias apuntan a `public.supermarket_products(id)`, `supermarket_product_id` y `store_zone_id` (en lugar de `public.products` / `product_id`), y la vista materializada particiona por `(supermarket_product_id, store_zone_id)`.

```sql
-- ============================================================================
-- MIGRACIÓN 005: Capa de Usuario, Sustitutos, Reduflación, Promos,
--                Listas Colaborativas (RLS segura) y Nutrición Satélite
-- ============================================================================

-- 0. Extensiones sobre price_records (reduflación, promos y tarjetas club)
ALTER TABLE public.price_records
  ADD COLUMN IF NOT EXISTS base_quantity NUMERIC(10, 4), -- Cantidad en unidad base (kg|l|ud) para detectar reduflación
  ADD COLUMN IF NOT EXISTS loyalty_price NUMERIC(10, 2), -- Precio con tarjeta/app de fidelidad
  ADD COLUMN IF NOT EXISTS promo_type TEXT
    CHECK (promo_type IN ('none', '3x2', '2nd_50_pct', '2nd_70_pct', 'pack_discount'))
    DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS promo_min_units INT DEFAULT 1 CHECK (promo_min_units >= 1),
  ADD COLUMN IF NOT EXISTS valid_until TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_price_records_product_zone_recorded
  ON public.price_records(supermarket_product_id, store_zone_id, recorded_at DESC);

-- 1. Preferencias del usuario (CP, supermercados, tarjetas de club y reglas de cesta)
CREATE TABLE IF NOT EXISTS public.user_profiles (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  default_postal_code VARCHAR(5) NOT NULL DEFAULT '28010',
  preferred_supermarket_ids UUID[] NOT NULL DEFAULT '{}',
  loyalty_cards TEXT[] NOT NULL DEFAULT '{}', -- Ej. ['club_dia', 'tarjeta_bm', 'mundo_consum']
  min_split_savings_eur NUMERIC(10, 2) NOT NULL DEFAULT 5.00,
  max_stores_per_trip INT NOT NULL DEFAULT 2 CHECK (max_stores_per_trip BETWEEN 1 AND 5),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Trigger automático de creación de perfil al registrarse en Supabase Auth
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.user_profiles (user_id)
  VALUES (NEW.id)
  ON CONFLICT (user_id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_auth_user();

-- 2. Categorías personalizadas y Grupos de Sustitutos
CREATE TABLE IF NOT EXISTS public.custom_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  parent_id UUID REFERENCES public.custom_categories(id) ON DELETE SET NULL,
  base_canonical_id UUID REFERENCES public.canonical_products(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  description TEXT,
  color_hex TEXT DEFAULT '#16a34a',
  is_substitute_group BOOLEAN NOT NULL DEFAULT TRUE,
  max_pack_size NUMERIC(10, 4),                   -- Tamaño máximo práctico en unidad base (ej. 0.5 kg, 2 L)
  is_non_perishable BOOLEAN NOT NULL DEFAULT FALSE, -- TRUE habilita alertas de momento de acopio
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_custom_categories_user ON public.custom_categories(user_id);
CREATE INDEX IF NOT EXISTS idx_custom_categories_parent ON public.custom_categories(parent_id);

-- 3. Productos dentro de cada categoría personalizada (subjetividad calidad/precio)
CREATE TABLE IF NOT EXISTS public.custom_category_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  custom_category_id UUID NOT NULL REFERENCES public.custom_categories(id) ON DELETE CASCADE,
  supermarket_product_id UUID NOT NULL REFERENCES public.supermarket_products(id) ON DELETE CASCADE,
  -- 1 = Favorito, 2 = Aceptable, 3 = Solo si está en oferta/mínimo
  quality_tier SMALLINT NOT NULL DEFAULT 2 CHECK (quality_tier IN (1, 2, 3)),
  max_acceptable_unit_price NUMERIC(10, 4),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (custom_category_id, supermarket_product_id)
);

CREATE INDEX IF NOT EXISTS idx_custom_cat_items_category ON public.custom_category_items(custom_category_id);
CREATE INDEX IF NOT EXISTS idx_custom_cat_items_product ON public.custom_category_items(supermarket_product_id);

-- 4. Exclusiones subjetivas ("No me gusta esta marca/producto")
CREATE TABLE IF NOT EXISTS public.user_product_exclusions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  supermarket_product_id UUID NOT NULL REFERENCES public.supermarket_products(id) ON DELETE CASCADE,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, supermarket_product_id)
);

CREATE INDEX IF NOT EXISTS idx_exclusions_user ON public.user_product_exclusions(user_id);

-- 5. Radar / Seguimiento de precios
CREATE TABLE IF NOT EXISTS public.price_watchlists (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  supermarket_product_id UUID REFERENCES public.supermarket_products(id) ON DELETE CASCADE,
  custom_category_id UUID REFERENCES public.custom_categories(id) ON DELETE CASCADE,
  target_unit_price NUMERIC(10, 4),
  min_drop_percent NUMERIC(5, 2) DEFAULT 5.00,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_watchlist_target CHECK (
    (supermarket_product_id IS NOT NULL AND custom_category_id IS NULL) OR
    (supermarket_product_id IS NULL AND custom_category_id IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_watchlists_user ON public.price_watchlists(user_id);

-- 6. Listas de compra (generales, por supermercado o por categoría)
CREATE TABLE IF NOT EXISTS public.shopping_lists (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE, -- Propietario
  name TEXT NOT NULL,
  list_mode TEXT NOT NULL DEFAULT 'general' CHECK (list_mode IN ('general', 'supermarket', 'category')),
  supermarket_id UUID REFERENCES public.supermarkets(id) ON DELETE SET NULL,
  custom_category_id UUID REFERENCES public.custom_categories(id) ON DELETE SET NULL,
  is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_shopping_lists_user ON public.shopping_lists(user_id);

-- 7. Miembros de listas colaborativas (pareja, familia, piso compartido)
CREATE TABLE IF NOT EXISTS public.shopping_list_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shopping_list_id UUID NOT NULL REFERENCES public.shopping_lists(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'editor' CHECK (role IN ('owner', 'editor', 'viewer')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (shopping_list_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_list_members_lookup
  ON public.shopping_list_members(shopping_list_id, user_id);

-- 8. Subsecciones anidadas dentro de cada lista
CREATE TABLE IF NOT EXISTS public.shopping_list_sections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  shopping_list_id UUID NOT NULL REFERENCES public.shopping_lists(id) ON DELETE CASCADE,
  parent_section_id UUID REFERENCES public.shopping_list_sections(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_list_sections_list ON public.shopping_list_sections(shopping_list_id);

-- 9. Ítems de la lista (duales + ámbito de gasto Común vs. Personal)
CREATE TABLE IF NOT EXISTS public.shopping_list_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  shopping_list_id UUID NOT NULL REFERENCES public.shopping_lists(id) ON DELETE CASCADE,
  section_id UUID REFERENCES public.shopping_list_sections(id) ON DELETE SET NULL,
  supermarket_product_id UUID REFERENCES public.supermarket_products(id) ON DELETE SET NULL,
  custom_category_id UUID REFERENCES public.custom_categories(id) ON DELETE SET NULL,
  custom_label TEXT,
  quantity NUMERIC(10, 2) NOT NULL DEFAULT 1 CHECK (quantity > 0),
  quantity_unit TEXT NOT NULL DEFAULT 'ud' CHECK (quantity_unit IN ('ud', 'kg', 'l')),
  locked_supermarket_id UUID REFERENCES public.supermarkets(id) ON DELETE SET NULL,
  expense_scope TEXT NOT NULL DEFAULT 'shared' CHECK (expense_scope IN ('shared', 'personal')),
  assigned_to_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  is_checked BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INT NOT NULL DEFAULT 0,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_list_item_source CHECK (
    supermarket_product_id IS NOT NULL OR custom_category_id IS NOT NULL OR custom_label IS NOT NULL
  )
);

CREATE INDEX IF NOT EXISTS idx_list_items_list ON public.shopping_list_items(shopping_list_id);
CREATE INDEX IF NOT EXISTS idx_list_items_section ON public.shopping_list_items(section_id);

-- 10. Tabla satélite de nutrición y alérgenos (poblada asíncronamente desde Open Food Facts)
CREATE TABLE IF NOT EXISTS public.product_nutrition (
  ean TEXT PRIMARY KEY,
  nutriscore_grade TEXT,
  nova_group SMALLINT CHECK (nova_group BETWEEN 1 AND 4),
  allergens TEXT[] NOT NULL DEFAULT '{}',    -- Ej. ['en:gluten', 'en:milk']
  diet_labels TEXT[] NOT NULL DEFAULT '{}',  -- Ej. ['en:vegan', 'en:gluten-free', 'en:no-added-sugar']
  energy_kcal_100g NUMERIC(8, 2),
  proteins_100g NUMERIC(8, 2),
  sugars_100g NUMERIC(8, 2),
  salt_100g NUMERIC(8, 2),
  ingredients_text TEXT,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_nutrition_allergens ON public.product_nutrition USING GIN (allergens);
CREATE INDEX IF NOT EXISTS idx_nutrition_diet_labels ON public.product_nutrition USING GIN (diet_labels);

-- ============================================================================
-- VISTA MATERIALIZADA DE TENDENCIAS, BAJADAS Y DETECTOR DE REDUFLACIÓN
-- Particionada por (supermarket_product_id, store_zone_id) para respetar CP
-- ============================================================================

CREATE MATERIALIZED VIEW IF NOT EXISTS public.mv_product_price_trends AS
WITH ranked_prices AS (
  SELECT
    pr.supermarket_product_id,
    pr.store_zone_id,
    pr.price,
    pr.unit_price,
    pr.base_quantity,
    pr.loyalty_price,
    pr.promo_type,
    pr.promo_min_units,
    pr.valid_until,
    pr.recorded_at,
    ROW_NUMBER() OVER (
      PARTITION BY pr.supermarket_product_id, pr.store_zone_id
      ORDER BY pr.recorded_at DESC
    ) AS rn
  FROM public.price_records pr
  WHERE pr.supermarket_product_id IS NOT NULL
    AND pr.store_zone_id IS NOT NULL
    AND (pr.valid_until IS NULL OR pr.valid_until >= NOW())
),
stats_30d AS (
  SELECT
    supermarket_product_id,
    store_zone_id,
    AVG(unit_price) AS avg_unit_price_30d,
    MIN(unit_price) AS min_unit_price_30d,
    COUNT(*) AS samples_30d
  FROM public.price_records
  WHERE supermarket_product_id IS NOT NULL
    AND store_zone_id IS NOT NULL
    AND recorded_at >= NOW() - INTERVAL '30 days'
  GROUP BY supermarket_product_id, store_zone_id
)
SELECT
  curr.supermarket_product_id,
  curr.store_zone_id,
  curr.price AS current_price,
  curr.unit_price AS current_unit_price,
  curr.base_quantity AS current_base_quantity,
  curr.loyalty_price,
  curr.promo_type,
  curr.promo_min_units,
  curr.valid_until,
  curr.recorded_at AS last_updated_at,
  prev.price AS previous_price,
  prev.unit_price AS previous_unit_price,
  prev.base_quantity AS previous_base_quantity,
  ROUND(((curr.unit_price - prev.unit_price) / NULLIF(prev.unit_price, 0)) * 100, 2) AS delta_prev_pct,
  ROUND(((curr.unit_price - s30.avg_unit_price_30d) / NULLIF(s30.avg_unit_price_30d, 0)) * 100, 2) AS delta_30d_avg_pct,
  s30.avg_unit_price_30d,
  s30.min_unit_price_30d,
  (prev.unit_price IS NOT NULL AND curr.unit_price < prev.unit_price) AS is_recent_drop,
  (s30.samples_30d >= 2 AND curr.unit_price <= s30.min_unit_price_30d) AS is_30d_low,
  -- Reduflación: mismo o mayor precio de envase con menor cantidad neta en unidad base
  (
    prev.base_quantity IS NOT NULL
    AND curr.base_quantity IS NOT NULL
    AND curr.base_quantity < prev.base_quantity
    AND curr.price >= prev.price
  ) AS is_shrinkflation,
  ROUND(((curr.base_quantity - prev.base_quantity) / NULLIF(prev.base_quantity, 0)) * 100, 2) AS quantity_delta_pct
FROM ranked_prices curr
LEFT JOIN ranked_prices prev
  ON curr.supermarket_product_id = prev.supermarket_product_id
  AND curr.store_zone_id = prev.store_zone_id
  AND prev.rn = 2
LEFT JOIN stats_30d s30
  ON curr.supermarket_product_id = s30.supermarket_product_id
  AND curr.store_zone_id = s30.store_zone_id
WHERE curr.rn = 1;

CREATE UNIQUE INDEX IF NOT EXISTS idx_mv_trends_product_zone
  ON public.mv_product_price_trends(supermarket_product_id, store_zone_id);

-- Evitar exposición directa de la vista materializada en PostgREST (advisor security = 0 alertas)
REVOKE ALL ON public.mv_product_price_trends FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.mv_product_price_trends TO service_role;

-- Función pública de lectura controlada sobre tendencias por zona postal
CREATE OR REPLACE FUNCTION public.get_product_price_trends(
  target_postal_code VARCHAR(5) DEFAULT '28010',
  only_drops BOOLEAN DEFAULT FALSE,
  only_shrinkflation BOOLEAN DEFAULT FALSE,
  max_rows INT DEFAULT 100
)
RETURNS TABLE (
  supermarket_product_id UUID,
  store_zone_id UUID,
  current_price NUMERIC,
  current_unit_price NUMERIC,
  current_base_quantity NUMERIC,
  loyalty_price NUMERIC,
  promo_type TEXT,
  promo_min_units INT,
  valid_until TIMESTAMPTZ,
  last_updated_at TIMESTAMPTZ,
  previous_price NUMERIC,
  previous_unit_price NUMERIC,
  previous_base_quantity NUMERIC,
  delta_prev_pct NUMERIC,
  delta_30d_avg_pct NUMERIC,
  avg_unit_price_30d NUMERIC,
  min_unit_price_30d NUMERIC,
  is_recent_drop BOOLEAN,
  is_30d_low BOOLEAN,
  is_shrinkflation BOOLEAN,
  quantity_delta_pct NUMERIC
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
STABLE
AS $$
  SELECT
    mv.supermarket_product_id,
    mv.store_zone_id,
    mv.current_price,
    mv.current_unit_price,
    mv.current_base_quantity,
    mv.loyalty_price,
    mv.promo_type,
    mv.promo_min_units,
    mv.valid_until,
    mv.last_updated_at,
    mv.previous_price,
    mv.previous_unit_price,
    mv.previous_base_quantity,
    mv.delta_prev_pct,
    mv.delta_30d_avg_pct,
    mv.avg_unit_price_30d,
    mv.min_unit_price_30d,
    mv.is_recent_drop,
    mv.is_30d_low,
    mv.is_shrinkflation,
    mv.quantity_delta_pct
  FROM public.mv_product_price_trends mv
  JOIN public.store_zones sz ON sz.id = mv.store_zone_id
  WHERE sz.postal_code = target_postal_code
    AND (NOT only_drops OR mv.is_recent_drop = TRUE OR mv.is_30d_low = TRUE)
    AND (NOT only_shrinkflation OR mv.is_shrinkflation = TRUE)
  ORDER BY mv.delta_prev_pct ASC NULLS LAST, mv.last_updated_at DESC
  LIMIT LEAST(GREATEST(max_rows, 1), 500);
$$;

REVOKE ALL ON FUNCTION public.get_product_price_trends(VARCHAR, BOOLEAN, BOOLEAN, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_product_price_trends(VARCHAR, BOOLEAN, BOOLEAN, INT) TO anon, authenticated, service_role;

-- RPC de refresco nocturno exclusivo para service_role (invocable desde GitHub Actions sin psql)
CREATE OR REPLACE FUNCTION public.refresh_product_price_trends()
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  REFRESH MATERIALIZED VIEW CONCURRENTLY public.mv_product_price_trends;
END;
$$;

REVOKE ALL ON FUNCTION public.refresh_product_price_trends() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_product_price_trends() TO service_role;

-- ============================================================================
-- FUNCIÓN RLS SECURITY DEFINER (Evita recursividad en listas colaborativas)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.can_access_list(target_list_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.shopping_lists sl
    WHERE sl.id = target_list_id AND sl.user_id = auth.uid()
  )
  OR EXISTS (
    SELECT 1 FROM public.shopping_list_members slm
    WHERE slm.shopping_list_id = target_list_id AND slm.user_id = auth.uid()
  );
$$;

REVOKE ALL ON FUNCTION public.can_access_list(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.can_access_list(UUID) TO authenticated, service_role;

-- ============================================================================
-- POLÍTICAS RLS
-- ============================================================================

ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.custom_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.custom_category_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_product_exclusions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.price_watchlists ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shopping_lists ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shopping_list_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shopping_list_sections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shopping_list_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_nutrition ENABLE ROW LEVEL SECURITY;

-- Tablas privadas por usuario
CREATE POLICY "own_user_profiles" ON public.user_profiles
  FOR ALL TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE POLICY "own_custom_categories" ON public.custom_categories
  FOR ALL TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE POLICY "own_custom_category_items" ON public.custom_category_items
  FOR ALL TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE POLICY "own_exclusions" ON public.user_product_exclusions
  FOR ALL TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE POLICY "own_watchlists" ON public.price_watchlists
  FOR ALL TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- Tablas colaborativas blindadas con can_access_list()
CREATE POLICY "access_shopping_lists" ON public.shopping_lists
  FOR ALL TO authenticated USING (public.can_access_list(id)) WITH CHECK (auth.uid() = user_id);

CREATE POLICY "access_list_members" ON public.shopping_list_members
  FOR ALL TO authenticated USING (public.can_access_list(shopping_list_id))
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.shopping_lists sl WHERE sl.id = shopping_list_id AND sl.user_id = auth.uid())
  );

CREATE POLICY "access_list_sections" ON public.shopping_list_sections
  FOR ALL TO authenticated USING (public.can_access_list(shopping_list_id))
  WITH CHECK (public.can_access_list(shopping_list_id));

CREATE POLICY "access_list_items" ON public.shopping_list_items
  FOR ALL TO authenticated USING (public.can_access_list(shopping_list_id))
  WITH CHECK (public.can_access_list(shopping_list_id));

-- Nutrición: lectura pública (datos Open Food Facts), escritura solo service_role
CREATE POLICY "public_read_nutrition" ON public.product_nutrition
  FOR SELECT TO anon, authenticated USING (TRUE);
```

---

## 5. Especificación de `src/lib/basket-optimizer.ts`

El optimizador evalúa los ítems activos (`is_checked = false`) de una lista aplicando todas las reglas subjetivas y prácticas:

1. **Filtrado de candidatos por grupo de sustitutos:**
   - Excluye productos presentes en `user_product_exclusions`.
   - Excluye envases cuya cantidad neta supere `custom_categories.max_pack_size` (control de desperdicio y espacio).
   - Excluye opciones con `quality_tier = 3` (*Solo en oferta*) salvo que `is_recent_drop === true` o `is_30d_low === true`.
   - Excluye opciones cuyo precio unitario efectivo supere `max_acceptable_unit_price`.
2. **Precio efectivo con promociones y tarjetas de fidelidad:**
   - Si el usuario tiene la tarjeta del supermercado en `user_profiles.loyalty_cards` y existe `loyalty_price`, aplica `loyalty_price`.
   - Si existe `promo_type` (`3x2`, `2nd_50_pct`, `2nd_70_pct`) y las unidades necesarias (`packs`) cumplen `promo_min_units`, calcula el **coste total efectivo** y el **precio unitario efectivo** resultante.
3. **Peso estimado y desglose de gastos:**
   - Suma el peso/volumen estimado de cada cesta (`estimatedWeightKg`, tratando `1 L ≈ 1 kg` para estimación de carga de bolsas).
   - Calcula subtotales separados por `expense_scope` (`sharedTotal` vs. `personalTotalsByUser`).
4. **Los 3 escenarios devueltos (`OptimizationResult`):**
   - `singleStoreOptions`: ranking de compra única por supermercado (coste, cobertura y peso).
   - `optimalSplit`: ahorro máximo combinando supermercados (con sesgo opcional del 3 % a favor de `quality_tier = 1`).
   - `recommendedHybrid`: respeta `maxStoresPerTrip` y `minSplitSavingsEur`, explicando si compensa desplazarse a un segundo supermercado.

---

## 6. Clasificación de Supermercados, Playbook DevTools y Diagnóstico Operativo

### Clasificación estratégica de supermercados en España (foco Madrid `28010`)
| Oleada | Supermercado | Motor / Acceso | Barrera anti-bot | EAN en API | Presencia Madrid | Estado / Estrategia en `Super` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Oleada 1** | **Mercadona** | API REST JSON propia | Muy baja | No (en listado) | Total | **Activo** (`workers/sync-mercadona.ts`). |
| **Oleada 1** | **Dia** | API REST JSON propia | Media | No en PLP reducido | Total | **Activo** (`workers/sync-dia.ts`). |
| **Oleada 1** | **Consum** | API REST JSON (**TOL**) | Baja | Sí (`99,25 %`) | Baja (online/Levante) | **Activo** (`workers/sync-consum.ts` sobre `tol-connector.ts`). |
| **Oleada 1** | **BM Supermercados** | API REST JSON (**TOL**) | Baja | Sí (limpio) | Muy alta | **Activo** (`workers/sync-bm.ts` sobre `tol-connector.ts`). |
| **Oleada 2** | **Ahorramas** | Salesforce Commerce Cloud | Media | Parcial | Muy alta | **Activo · Sprint 20** (híbrido `fetch` + parsing HTML `cheerio`, `workers/sync-ahorramas.ts`). |
| **Oleada 3** | **Alcampo** | Ocado Smart Platform (OSP) tras AWS WAF | Alta (AWS WAF Challenge) | Parcial | Alta | **Reclasificado a Sprint 21** (agregador externo vía `sync-aggregator.ts` → `ingest.ts`). |
| **Oleada 3** | **Carrefour** | API interna tras WAF | Alta (Cloudflare/Akamai) | Sí | Total | **Fase 3 · Sprint 21** (agregador externo vía `sync-aggregator.ts` → `ingest.ts`). |
| **Oleada 3** | **El Corte Inglés / Hipercor** | API interna tras WAF | Alta (Akamai Bot Mgr) | Sí | Alta | **Fase 3 · Sprint 21** (agregador externo vía `sync-aggregator.ts` → `ingest.ts`). |
| **Excluidos (Fase 3)** | **Lidl / Aldi** | Sin e-commerce alimentación | N/A | N/A | Total | **Pospuesto a Fase 4** (tras completar este plan). |
| **Excluidos** | **Spar** | Socios regionales fragmentados | Variable | Variable | Franquicias | **Descartado**. |

### Playbook de Ingeniería Inversa (5 minutos con DevTools)
Antes de implementar cualquier conector de los Sprints 19–21 (o cuando una API cambie de versión):
1. Abrir una **ventana de incógnito** en Chrome o Edge.
2. Abrir **DevTools (`F12`)** → pestaña **Network** → activar **Preserve log** → filtrar por **Fetch/XHR**.
3. Entrar en la web del supermercado e introducir el código postal **`28010`**.
4. Identificar la petición `POST`/`PUT` que fija la zona y anotar cookie/cabecera resultante (`wh`, `X-TOL-ZONE`, `storeId`, tokens CSRF).
5. Navegar a una categoría (ej. *Leche*) y capturar el JSON/HTML con el listado de productos y precios.
6. Usar **Copy → Copy as fetch (Node.js)** para cabeceras mínimas y guardar la captura íntegra en `workers/fixtures/{supermercado}-{tipo}.json` para tests deterministas sin red.

### Tabla de diagnóstico rápido para el operador
| Síntoma observado | Causa más probable | Acción correctiva |
| :--- | :--- | :--- |
| `HTTP 429 Too Many Requests` | Frecuencia de peticiones demasiado alta. | Ampliar el rango de *jitter* (ej. de `300–600 ms` a `700–1200 ms`) y evitar ejecuciones paralelas. |
| `HTTP 403` solo en GitHub Actions | Bloqueo por IP de centro de datos (Azure) o geolocalización fuera de España. | Verificar en local; si funciona en local, aislar ese supermercado en un proxy residencial o ejecución local programada. |
| `HTTP 403` o `404` también en local | Cambio de versión de ruta o nueva cabecera obligatoria. | Ejecutar el Playbook de DevTools, guardar nuevo *fixture* y actualizar el conector. |
| `products_fetched: 0` en `sync_runs` | Cambio en estructura JSON o expiración de sesión de CP. | El *circuit breaker* protege los datos previos. Inspeccionar respuesta real y ajustar el parser. |
| `unit_price` nulo en más del `10 %` | Nuevos formatos de envase no contemplados en regex. | Ejecutar `npm run audit:normalizer`, añadir patrones en `src/lib/normalizer.ts` y cubrirlos en `workers/normalizer.test.ts`. |

---

## 7. Hoja de Ruta por Sprints (Bloques 3A, 3B y 3C — Sprints 12 a 21)

### BLOQUE 3A — Núcleo de Producto (Sprints 12 a 15)

#### Sprint 12 — Migración 005, Auth Progresiva, Radar de Precios y Detector de Reduflación (`/ofertas`)
- **Crear:** `supabase/migrations/005_user_product_layer.sql` (esquema completo de la Sección 4) y sincronizar `supabase/schema.sql`.
- **Modificar:**
  - `src/types/database.ts`: tipar las 10 nuevas tablas, los nuevos campos de `price_records` y los RPCs `get_product_price_trends`, `refresh_product_price_trends` y `can_access_list`.
  - `workers/lib/ingest.ts`: persistir `base_quantity` (cantidad normalizada en unidad base) en `price_records` y añadir soporte opcional para `loyalty_price`, `promo_type`, `promo_min_units` y `valid_until`.
  - `src/lib/search-service.ts`: filtrar `valid_until IS NULL OR valid_until >= NOW()` al seleccionar precios vigentes.
  - `.github/workflows/sync-prices.yml`: añadir paso final que invoque `refresh_product_price_trends()` vía `service_role` tras `sync:match`.
- **Crear:** `src/lib/auth.ts` (`@supabase/ssr`), `/login`, barra de navegación global, `src/lib/trends-service.ts` + `src/lib/trends-service.test.ts`, `src/app/ofertas/page.tsx` y `src/components/PriceSparkline.tsx`.
- **Criterios de aceptación:**
  - [ ] Migración `005_user_product_layer.sql` aplicada en Supabase con `0` alertas en `get_advisors` (`security`).
  - [ ] `ingest.ts` persiste `base_quantity` y el RPC `refresh_product_price_trends()` refresca `mv_product_price_trends` sin errores.
  - [ ] `/ofertas` funciona sin login en las pestañas públicas (*Mercado general* y *Alertas de reduflación*) y muestra sparklines 30/90 días.
  - [ ] `npm test`, `npm run typecheck` y `npm run build` en verde.

#### Sprint 13 — Grupos de Sustitutos, Límite de Formato y Comparativa Visual (`/grupos`)
- **Crear:** `src/lib/custom-categories-service.ts` + tests, `src/app/grupos/page.tsx`, `src/app/grupos/[id]/page.tsx` y `src/components/SubstituteBarChart.tsx`.
- **Modificar:** `src/components/PriceComparator.tsx` (acciones rápidas: *+ Grupo*, *Seguir precio*, *Descartar*).
- **Criterios de aceptación:**
  - [ ] CRUD de grupos con `quality_tier` (`1`/`2`/`3`), `max_pack_size`, `is_non_perishable` y exclusiones (`user_product_exclusions`) protegido por RLS.
  - [ ] Barras horizontales proporcionales por precio unitario (`€/kg`, `€/L`, `€/ud`) operativas en `/grupos/[id]`.
  - [ ] `npm test`, `npm run typecheck` y `npm run build` en verde.

#### Sprint 14 — Listas Personalizadas con Subsecciones (`/listas`)
- **Crear:** `src/lib/shopping-lists-service.ts` + tests, `src/app/listas/page.tsx`, `src/app/listas/[id]/page.tsx` y `src/components/ShoppingListView.tsx`.
- **Criterios de aceptación:**
  - [ ] Creación en modos `general`, `supermarket` y `category`.
  - [ ] Subsecciones anidadas, ítems duales (producto concreto vs. grupo de sustitutos) y conmutador *Modo Planificación / Modo Supermercado*.
  - [ ] `npm test`, `npm run typecheck` y `npm run build` en verde.

#### Sprint 15 — Optimizador de Cesta con Promos, Tarjetas Club y Peso (`/listas/[id]/optimizar`)
- **Crear:** `src/lib/basket-optimizer.ts` + `src/lib/basket-optimizer.test.ts`, `src/app/listas/[id]/optimizar/page.tsx` y `src/components/BasketOptimizerPanel.tsx`.
- **Criterios de aceptación:**
  - [ ] Tests unitarios cubriendo exclusiones, `max_pack_size`, `quality_tier = 3`, promos (`3x2`, `2nd_50_pct`, `2nd_70_pct`), tarjetas en `loyalty_cards`, `estimatedWeightKg` y los 3 escenarios (`singleStoreOptions`, `optimalSplit`, `recommendedHybrid`).
  - [ ] Botón de aplicar asignación y bloqueo manual por supermercado operativos.
  - [ ] `npm test`, `npm run typecheck` y `npm run build` en verde.

---

### BLOQUE 3B — Capa Avanzada de Consumidor (Sprints 16 a 18)

#### Sprint 16 — Listas Colaborativas y División de Gastos del Hogar
- **Crear:** `src/lib/list-collaboration-service.ts` + tests (invitar miembros, roles `owner`/`editor`/`viewer` y cálculo de subtotales `shared` vs. `personal`).
- **Modificar:** `src/components/ShoppingListView.tsx` y `src/components/BasketOptimizerPanel.tsx` para etiquetar ítems como **Común** o **Personal** y mostrar el desglose de gasto por miembro.
- **Criterios de aceptación:**
  - [ ] Dos cuentas distintas pueden editar la misma lista respetando `can_access_list()` sin errores ni recursividad RLS.
  - [ ] Subtotales Común/Personal validados con tests unitarios y `npm run build` en verde.

#### Sprint 17 — Modo "En el pasillo" (Escáner EAN) y Alertas de Acopio
- **Crear:** `src/app/api/products/ean/[ean]/route.ts`, `src/app/escaner/page.tsx` y `src/components/BarcodeScanner.tsx` (cámara móvil con `html5-qrcode` + entrada manual de EAN).
- **Modificar:** `src/app/ofertas/page.tsx` para añadir la pestaña **Momento de acopio** filtrando grupos con `is_non_perishable = true` en mínimo de 30 días.
- **Criterios de aceptación:**
  - [ ] Escanear o introducir un EAN existente resuelve por `supermarket_products.ean_barcode` y `canonical_products.ean` en `< 500 ms`, mostrando comparativa entre supermercados y tendencia de 30 días.
  - [ ] Pestaña *Momento de acopio* validada con tests y `npm run build` en verde.

#### Sprint 18 — Worker Asíncrono de Open Food Facts, Alérgenos y `€/100 g de proteína`
- **Crear:** `workers/enrich-nutrition.ts` + `workers/enrich-nutrition.test.ts` (consulta solo EANs ausentes en `product_nutrition` con *jitter* respetuoso y *fixtures* locales para tests).
- **Modificar:**
  - `package.json`: añadir script `"sync:nutrition": "tsx --env-file-if-exists=.env.local workers/enrich-nutrition.ts"`.
  - `.github/workflows/sync-prices.yml`: ejecutar `npm run sync:nutrition` con `continue-on-error: true` tras la ingesta.
  - `src/lib/search-service.ts`: añadir filtros de alérgenos/dieta mediante `product_nutrition` (enlazado por EAN directo o canónico).
  - `src/components/SubstituteBarChart.tsx`: añadir conmutador `€/kg` ↔ `€/100 g de proteína`.
- **Criterios de aceptación:**
  - [ ] `enrich-nutrition.ts` puebla `product_nutrition` sin afectar latencia de `/api/search`.
  - [ ] Filtros dietéticos y cálculo de `€/100 g proteína` cubiertos por tests y `npm run build` en verde.

---

### BLOQUE 3C — Expansión de Supermercados Madrid y Oleadas 2–3 (Sprints 19 a 21)

> **Criterio de entrada para Sprints 20 y 21 (Oleadas 2 y 3):** GitHub Actions debe llevar al menos **7 días consecutivos** actualizando la Oleada 1 sin bloqueos, con `> 90 %` del catálogo con `unit_price` válido y cruce canónico estable.
> **Nota sobre Sprint 19 (BM Supermercados):** Al pertenecer a la **Oleada 1 (plataforma TOL sin WAF agresivo)** y reforzar la presencia física en Madrid (`28010`), puede ejecutarse en orden (Sprint 19) o adelantarse en cualquier momento si se desea incorporar BM antes de terminar el Bloque 3B.

#### Sprint 19 — Conector Directo de BM Supermercados (Oleada 1 · Plataforma TOL)
- **Prerrequisito manual:** Capturar *fixture* real de `online.bmsupermercados.es` (CP `28010`, `X-TOL-ZONE`) en `workers/fixtures/bm-sample.json` siguiendo el Playbook DevTools.
- **Crear:** `supabase/migrations/006_add_bm.sql` (`slug = 'bm'`, `data_source = 'direct_internal_api'`), `workers/sync-bm.ts` (reutilizando `workers/lib/tol-connector.ts`), `workers/sync-bm.test.ts`.
- **Modificar:** `package.json` (`"sync:bm"`), `src/types/database.ts`, `src/lib/search-service.ts`, `src/components/PriceComparator.tsx` y `.github/workflows/sync-prices.yml` (`continue-on-error: true`).
- **Criterios de aceptación:**
  - [ ] Migración `006_add_bm.sql` aplicada y tests `sync-bm.test.ts` en verde sin red.
  - [ ] Ingesta completa de BM (CP `28010`) con `status = 'ok'` en `sync_runs`, EANs limpios poblados y cruce activo en `canonical_products` frente a Mercadona, Dia y Consum.

#### Sprint 20 — Conector Directo de Oleada 2 (Ahorramas SFCC) y Reclasificación WAF de Alcampo
- **Decisión arquitectónica verificada:** `compraonline.alcampo.es` protege `/api/webproductpagews/v6/product-pages` con **AWS WAF Challenge / Captcha SDK** (`HTTP 202` + `x-amzn-waf-action: challenge`). Por coherencia con la estrategia anti-WAF de `Super`, Alcampo se reclasifica a la **Oleada 3 (Sprint 21 · `third_party_aggregator`)** junto a Carrefour y El Corte Inglés, mientras **Ahorramas** (`www.ahorramas.com`, HTTP `200` limpio) se implementa e ingesta al 100 % por conector directo.
- **Fixtures reales (CP `28010`):** `workers/fixtures/ahorramas-store.json`, `workers/fixtures/ahorramas-menu.html` y `workers/fixtures/ahorramas-grid.html`.
- **Crear:** `supabase/migrations/007_add_ahorramas.sql` (`slug = 'ahorramas'`, `data_source = 'direct_internal_api'`), `workers/sync-ahorramas.ts` (`fetch` + `cheerio`) y `workers/sync-ahorramas.test.ts`.
- **Modificar:** `package.json` (`cheerio` + `"sync:ahorramas"`), `src/types/database.ts`, `src/lib/normalizer.ts` (marcas blancas `alipende`/`lanta`/`lasencia`/`meque`/`ahorramas` y `/KG.PESO ESC`), `workers/match-products.ts`, `src/lib/search-service.ts`, UI badges/filtros `orange` y `.github/workflows/sync-prices.yml`.
- **Criterios de aceptación:**
  - [x] Conector `sync-ahorramas.ts` emite `RawSupermarketProduct[]` y persiste exclusivamente por `workers/lib/ingest.ts` con `recordFailedSyncRun()`.
  - [x] Tests deterministas sobre *fixtures* locales, ingesta completa verificada en `sync_runs` (`status = 'ok'`), cruce a 5 cadenas y `npm run build` en verde.

#### Sprint 21 — Integración de Oleada 3 vía Agregador (Carrefour, El Corte Inglés / Hipercor y Alcampo)
- **Prerrequisito externo:** Configurar `AGGREGATOR_API_BASE_URL` y `AGGREGATOR_API_KEY` en `.env.local` y GitHub Secrets (la infraestructura queda desplegada y lista para activarse automáticamente en cuanto se definan las credenciales).
- **Creado:** `supabase/migrations/008_add_wave3_supermarkets.sql` (`slug = 'eci'`, `name = 'El Corte Inglés'`, y `slug = 'alcampo'`, `name = 'Alcampo'`, ambos `data_source = 'third_party_aggregator'`), aplicada en Supabase con `0` alertas en `get_advisors` (`security`).
- **Modificado:**
  - `workers/sync-aggregator.ts`, `workers/mock-aggregator-sample.json` y `workers/sync-aggregator.test.ts`: soporte `--cp=28010` (manteniendo `--postal-code=`) y `--supermarket=carrefour|eci|alcampo` con normalización de alias (`hipercor`/`el-corte-ingles` → `eci`, `auchan` → `alcampo`), reintentos vía `fetchWithRetry`, `recordFailedSyncRun()` ante fallos HTTP y persistencia exclusiva por `workers/lib/ingest.ts` (`RawSupermarketProduct[]`, ventana diferencial 24 h, *circuit breaker* y `sync_runs`).
  - Integración completa de `eci` (`teal`) y `alcampo` (`violet`) en tipos (`src/types/database.ts`), marcas blancas de `src/lib/normalizer.ts` y `workers/match-products.ts`, tarjetas club (`club_alcampo`, `tarjeta_eci`) en `src/lib/basket-optimizer.ts`, búsqueda y los 9 componentes UI.
  - Limpiados los `7` productos mock antiguos de Carrefour con `npm run cleanup:mocks -- --supermarket=carrefour` (incluyendo zona mock y canónicos huérfanos), dejando `0` filas mock en Supabase.
  - Añadido paso condicional `Sync Wave 3 Aggregator` en `.github/workflows/sync-prices.yml` (se ejecuta automáticamente al existir `AGGREGATOR_API_BASE_URL` y `AGGREGATOR_API_KEY` en GitHub Secrets).
- **Criterios de aceptación:**
  - [x] `sync-aggregator.ts` usa el contrato único `workers/lib/ingest.ts` y registra ejecuciones reales en `sync_runs`.
  - [x] Cero filas mock remanentes en `supermarket_products` (`33.656` productos 100 % reales); Carrefour, ECI/Hipercor y Alcampo listos para cruzar en `canonical_products` en cuanto se configuren `AGGREGATOR_API_BASE_URL` y `AGGREGATOR_API_KEY`.
  - [x] Suite completa de tests (`224/224`), `npm run typecheck` y `npm run build` en verde.
