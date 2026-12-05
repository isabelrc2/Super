-- ============================================================================
-- MIGRACIÓN 005: Capa de Usuario, Sustitutos, Reduflación, Promos,
--                Listas Colaborativas (RLS segura) y Nutrición Satélite
-- ============================================================================

-- Esquema privado (no expuesto en PostgREST) para vista materializada y helpers RLS
CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC;
GRANT USAGE ON SCHEMA private TO anon, authenticated, service_role;

-- 0. Extensiones sobre price_records (reduflación, promos y tarjetas club)
ALTER TABLE public.price_records
  ADD COLUMN IF NOT EXISTS base_quantity NUMERIC(10, 4), -- Cantidad en unidad base (kg|l|ud) para detectar reduflación
  ADD COLUMN IF NOT EXISTS loyalty_price NUMERIC(10, 2), -- Precio con tarjeta/app de fidelidad
  ADD COLUMN IF NOT EXISTS promo_type TEXT
    CHECK (promo_type IN ('none', '3x2', '2nd_50_pct', '2nd_70_pct', 'pack_discount'))
    DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS promo_min_units INT DEFAULT 1 CHECK (promo_min_units >= 1),
  ADD COLUMN IF NOT EXISTS valid_until TIMESTAMPTZ;

-- Nota: idx_price_latest ya indexa (supermarket_product_id, store_zone_id, recorded_at DESC)
-- desde el esquema inicial, evitando un índice duplicado en price_records.

-- Backfill inicial de base_quantity desde supermarket_products.net_quantity
-- para que private.mv_product_price_trends disponga de línea base de reduflación desde el día 1.
UPDATE public.price_records pr
SET base_quantity = sp.net_quantity
FROM public.supermarket_products sp
WHERE pr.supermarket_product_id = sp.id
  AND pr.base_quantity IS NULL
  AND sp.net_quantity IS NOT NULL;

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

REVOKE ALL ON FUNCTION public.handle_new_auth_user() FROM PUBLIC, anon, authenticated;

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
CREATE INDEX IF NOT EXISTS idx_custom_categories_canonical ON public.custom_categories(base_canonical_id);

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

CREATE INDEX IF NOT EXISTS idx_custom_cat_items_user ON public.custom_category_items(user_id);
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
CREATE INDEX IF NOT EXISTS idx_exclusions_product ON public.user_product_exclusions(supermarket_product_id);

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
CREATE INDEX IF NOT EXISTS idx_watchlists_product ON public.price_watchlists(supermarket_product_id);
CREATE INDEX IF NOT EXISTS idx_watchlists_category ON public.price_watchlists(custom_category_id);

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
CREATE INDEX IF NOT EXISTS idx_shopping_lists_supermarket ON public.shopping_lists(supermarket_id);
CREATE INDEX IF NOT EXISTS idx_shopping_lists_category ON public.shopping_lists(custom_category_id);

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
CREATE INDEX IF NOT EXISTS idx_list_members_user
  ON public.shopping_list_members(user_id);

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

CREATE INDEX IF NOT EXISTS idx_list_sections_user ON public.shopping_list_sections(user_id);
CREATE INDEX IF NOT EXISTS idx_list_sections_list ON public.shopping_list_sections(shopping_list_id);
CREATE INDEX IF NOT EXISTS idx_list_sections_parent ON public.shopping_list_sections(parent_section_id);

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

CREATE INDEX IF NOT EXISTS idx_list_items_user ON public.shopping_list_items(user_id);
CREATE INDEX IF NOT EXISTS idx_list_items_list ON public.shopping_list_items(shopping_list_id);
CREATE INDEX IF NOT EXISTS idx_list_items_section ON public.shopping_list_items(section_id);
CREATE INDEX IF NOT EXISTS idx_list_items_product ON public.shopping_list_items(supermarket_product_id);
CREATE INDEX IF NOT EXISTS idx_list_items_category ON public.shopping_list_items(custom_category_id);
CREATE INDEX IF NOT EXISTS idx_list_items_locked_supermarket ON public.shopping_list_items(locked_supermarket_id);
CREATE INDEX IF NOT EXISTS idx_list_items_assigned_user ON public.shopping_list_items(assigned_to_user_id);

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
-- Alojada en esquema private (no expuesto en PostgREST) y particionada por CP
-- ============================================================================

CREATE MATERIALIZED VIEW IF NOT EXISTS private.mv_product_price_trends AS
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
  ON private.mv_product_price_trends(supermarket_product_id, store_zone_id);

REVOKE ALL ON private.mv_product_price_trends FROM PUBLIC;
GRANT SELECT ON private.mv_product_price_trends TO anon, authenticated, service_role;

-- Función pública de lectura controlada sobre tendencias por zona postal (SECURITY INVOKER -> 0 alertas 0028/0029)
CREATE OR REPLACE FUNCTION public.get_product_price_trends(
  target_postal_code VARCHAR(5) DEFAULT '28010',
  only_drops BOOLEAN DEFAULT FALSE,
  only_shrinkflation BOOLEAN DEFAULT FALSE,
  max_rows INT DEFAULT 100,
  product_ids UUID[] DEFAULT NULL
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
SECURITY INVOKER
SET search_path = public, private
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
  FROM private.mv_product_price_trends mv
  JOIN public.store_zones sz ON sz.id = mv.store_zone_id
  WHERE sz.postal_code = target_postal_code
    AND (product_ids IS NULL OR mv.supermarket_product_id = ANY(product_ids))
    AND (NOT only_drops OR mv.is_recent_drop = TRUE OR mv.is_30d_low = TRUE)
    AND (NOT only_shrinkflation OR mv.is_shrinkflation = TRUE)
  ORDER BY mv.delta_prev_pct ASC NULLS LAST, mv.last_updated_at DESC
  LIMIT LEAST(GREATEST(max_rows, 1), 500);
$$;

REVOKE ALL ON FUNCTION public.get_product_price_trends(VARCHAR, BOOLEAN, BOOLEAN, INT, UUID[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_product_price_trends(VARCHAR, BOOLEAN, BOOLEAN, INT, UUID[]) TO anon, authenticated, service_role;

-- RPC de refresco nocturno exclusivo para service_role (invocable desde GitHub Actions sin psql)
CREATE OR REPLACE FUNCTION public.refresh_product_price_trends()
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private
AS $$
BEGIN
  REFRESH MATERIALIZED VIEW CONCURRENTLY private.mv_product_price_trends;
END;
$$;

REVOKE ALL ON FUNCTION public.refresh_product_price_trends() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_product_price_trends() TO service_role;

-- ============================================================================
-- FUNCIONES RLS SECURITY DEFINER EN ESQUEMA PRIVATE (Sin recursividad ni alertas RPC)
-- ============================================================================

CREATE OR REPLACE FUNCTION private.can_access_list(target_list_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, private
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.shopping_lists sl
    WHERE sl.id = target_list_id AND sl.user_id = (select auth.uid())
  )
  OR EXISTS (
    SELECT 1 FROM public.shopping_list_members slm
    WHERE slm.shopping_list_id = target_list_id AND slm.user_id = (select auth.uid())
  );
$$;

REVOKE ALL ON FUNCTION private.can_access_list(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.can_access_list(UUID) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION private.can_edit_list(target_list_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, private
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.shopping_lists sl
    WHERE sl.id = target_list_id AND sl.user_id = (select auth.uid())
  )
  OR EXISTS (
    SELECT 1 FROM public.shopping_list_members slm
    WHERE slm.shopping_list_id = target_list_id
      AND slm.user_id = (select auth.uid())
      AND slm.role IN ('owner', 'editor')
  );
$$;

REVOKE ALL ON FUNCTION private.can_edit_list(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.can_edit_list(UUID) TO authenticated, service_role;

-- Alias administrativo en public restringido solo a service_role
CREATE OR REPLACE FUNCTION public.can_access_list(target_list_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, private
STABLE
AS $$
  SELECT private.can_access_list(target_list_id);
$$;

REVOKE ALL ON FUNCTION public.can_access_list(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.can_access_list(UUID) TO service_role;

-- ============================================================================
-- POLÍTICAS RLS (con (select auth.uid()) y políticas separadas por operación)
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
DROP POLICY IF EXISTS "own_user_profiles" ON public.user_profiles;
CREATE POLICY "own_user_profiles" ON public.user_profiles
  FOR ALL TO authenticated
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "own_custom_categories" ON public.custom_categories;
CREATE POLICY "own_custom_categories" ON public.custom_categories
  FOR ALL TO authenticated
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "own_custom_category_items" ON public.custom_category_items;
CREATE POLICY "own_custom_category_items" ON public.custom_category_items
  FOR ALL TO authenticated
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "own_exclusions" ON public.user_product_exclusions;
CREATE POLICY "own_exclusions" ON public.user_product_exclusions
  FOR ALL TO authenticated
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "own_watchlists" ON public.price_watchlists;
CREATE POLICY "own_watchlists" ON public.price_watchlists
  FOR ALL TO authenticated
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

-- Tablas colaborativas blindadas con private.can_access_list() y private.can_edit_list()
DROP POLICY IF EXISTS "select_shopping_lists" ON public.shopping_lists;
CREATE POLICY "select_shopping_lists" ON public.shopping_lists
  FOR SELECT TO authenticated
  USING (private.can_access_list(id));

DROP POLICY IF EXISTS "insert_shopping_lists" ON public.shopping_lists;
CREATE POLICY "insert_shopping_lists" ON public.shopping_lists
  FOR INSERT TO authenticated
  WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "update_shopping_lists" ON public.shopping_lists;
CREATE POLICY "update_shopping_lists" ON public.shopping_lists
  FOR UPDATE TO authenticated
  USING (private.can_edit_list(id))
  WITH CHECK (private.can_edit_list(id));

DROP POLICY IF EXISTS "delete_shopping_lists" ON public.shopping_lists;
CREATE POLICY "delete_shopping_lists" ON public.shopping_lists
  FOR DELETE TO authenticated
  USING ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "select_list_members" ON public.shopping_list_members;
CREATE POLICY "select_list_members" ON public.shopping_list_members
  FOR SELECT TO authenticated
  USING (private.can_access_list(shopping_list_id));

DROP POLICY IF EXISTS "insert_list_members" ON public.shopping_list_members;
CREATE POLICY "insert_list_members" ON public.shopping_list_members
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.shopping_lists sl
      WHERE sl.id = shopping_list_id AND sl.user_id = (select auth.uid())
    )
  );

DROP POLICY IF EXISTS "update_list_members" ON public.shopping_list_members;
CREATE POLICY "update_list_members" ON public.shopping_list_members
  FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.shopping_lists sl
      WHERE sl.id = shopping_list_id AND sl.user_id = (select auth.uid())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.shopping_lists sl
      WHERE sl.id = shopping_list_id AND sl.user_id = (select auth.uid())
    )
  );

DROP POLICY IF EXISTS "delete_list_members" ON public.shopping_list_members;
CREATE POLICY "delete_list_members" ON public.shopping_list_members
  FOR DELETE TO authenticated
  USING (
    user_id = (select auth.uid())
    OR EXISTS (
      SELECT 1 FROM public.shopping_lists sl
      WHERE sl.id = shopping_list_id AND sl.user_id = (select auth.uid())
    )
  );

DROP POLICY IF EXISTS "select_list_sections" ON public.shopping_list_sections;
CREATE POLICY "select_list_sections" ON public.shopping_list_sections
  FOR SELECT TO authenticated
  USING (private.can_access_list(shopping_list_id));

DROP POLICY IF EXISTS "insert_list_sections" ON public.shopping_list_sections;
CREATE POLICY "insert_list_sections" ON public.shopping_list_sections
  FOR INSERT TO authenticated
  WITH CHECK (private.can_edit_list(shopping_list_id));

DROP POLICY IF EXISTS "update_list_sections" ON public.shopping_list_sections;
CREATE POLICY "update_list_sections" ON public.shopping_list_sections
  FOR UPDATE TO authenticated
  USING (private.can_edit_list(shopping_list_id))
  WITH CHECK (private.can_edit_list(shopping_list_id));

DROP POLICY IF EXISTS "delete_list_sections" ON public.shopping_list_sections;
CREATE POLICY "delete_list_sections" ON public.shopping_list_sections
  FOR DELETE TO authenticated
  USING (private.can_edit_list(shopping_list_id));

DROP POLICY IF EXISTS "select_list_items" ON public.shopping_list_items;
CREATE POLICY "select_list_items" ON public.shopping_list_items
  FOR SELECT TO authenticated
  USING (private.can_access_list(shopping_list_id));

DROP POLICY IF EXISTS "insert_list_items" ON public.shopping_list_items;
CREATE POLICY "insert_list_items" ON public.shopping_list_items
  FOR INSERT TO authenticated
  WITH CHECK (private.can_edit_list(shopping_list_id));

DROP POLICY IF EXISTS "update_list_items" ON public.shopping_list_items;
CREATE POLICY "update_list_items" ON public.shopping_list_items
  FOR UPDATE TO authenticated
  USING (private.can_edit_list(shopping_list_id))
  WITH CHECK (private.can_edit_list(shopping_list_id));

DROP POLICY IF EXISTS "delete_list_items" ON public.shopping_list_items;
CREATE POLICY "delete_list_items" ON public.shopping_list_items
  FOR DELETE TO authenticated
  USING (private.can_edit_list(shopping_list_id));

-- Nutrición: lectura pública (datos Open Food Facts), escritura solo service_role
DROP POLICY IF EXISTS "public_read_nutrition" ON public.product_nutrition;
CREATE POLICY "public_read_nutrition" ON public.product_nutrition
  FOR SELECT TO anon, authenticated
  USING (TRUE);
