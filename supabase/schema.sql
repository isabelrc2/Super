-- Fase 1: MVP Auditoría y Comparador de Precios (ES)
-- Esquema PostgreSQL / Supabase

CREATE TABLE IF NOT EXISTS supermarkets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  data_source TEXT NOT NULL -- 'direct_internal_api' | 'third_party_aggregator' | 'hybrid_web_and_receipts'
);

INSERT INTO supermarkets (slug, name, data_source) VALUES
  ('mercadona', 'Mercadona', 'direct_internal_api'),
  ('carrefour', 'Carrefour', 'third_party_aggregator'),
  ('dia', 'Dia', 'direct_internal_api'),
  ('consum', 'Consum', 'direct_internal_api'),
  ('bm', 'BM Supermercados', 'direct_internal_api'),
  ('ahorramas', 'Ahorramas', 'direct_internal_api'),
  ('eci', 'El Corte Inglés', 'third_party_aggregator'),
  ('alcampo', 'Alcampo', 'third_party_aggregator'),
  ('lidl', 'Lidl', 'hybrid_web_and_receipts'),
  ('aldi', 'Aldi', 'hybrid_web_and_receipts')
ON CONFLICT (slug) DO NOTHING;

CREATE TABLE IF NOT EXISTS store_zones (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  supermarket_id UUID REFERENCES supermarkets(id) ON DELETE CASCADE,
  postal_code VARCHAR(5) NOT NULL,
  external_store_id TEXT,
  UNIQUE(supermarket_id, postal_code)
);

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;

CREATE TABLE IF NOT EXISTS canonical_products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  canonical_key TEXT UNIQUE NOT NULL,
  canonical_name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  brand TEXT,
  category TEXT,
  base_unit TEXT,
  ean TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS supermarket_products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  supermarket_id UUID REFERENCES supermarkets(id) ON DELETE CASCADE,
  external_sku TEXT NOT NULL,
  ean_barcode TEXT,
  brand TEXT,
  raw_name TEXT NOT NULL,
  normalized_search_text TEXT NOT NULL,
  category_name TEXT,
  image_url TEXT,
  product_url TEXT,
  net_quantity NUMERIC(10, 4),
  unit_type TEXT, -- 'kg' | 'l' | 'ud'
  canonical_product_id UUID REFERENCES canonical_products(id) ON DELETE SET NULL,
  last_seen_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(supermarket_id, external_sku)
);

CREATE TABLE IF NOT EXISTS price_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  supermarket_product_id UUID REFERENCES supermarket_products(id) ON DELETE CASCADE,
  store_zone_id UUID REFERENCES store_zones(id) ON DELETE CASCADE,
  price NUMERIC(10, 2) NOT NULL,
  unit_price NUMERIC(10, 4),
  base_quantity NUMERIC(10, 4),
  loyalty_price NUMERIC(10, 2),
  promo_type TEXT CHECK (promo_type IN ('none', '3x2', '2nd_50_pct', '2nd_70_pct', 'pack_discount')) DEFAULT 'none',
  promo_min_units INT DEFAULT 1 CHECK (promo_min_units >= 1),
  valid_until TIMESTAMPTZ,
  data_origin TEXT NOT NULL DEFAULT 'ecommerce_api'
    CHECK (data_origin IN (
      'ecommerce_api',
      'aggregator_apify',
      'open_prices',
      'web_catalog',
      'weekly_offer',
      'receipt_ocr',
      'aisle_scanner'
    )),
  source_updated_at TIMESTAMPTZ,
  recorded_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_products_search
  ON supermarket_products USING gin(to_tsvector('spanish', normalized_search_text));

CREATE INDEX IF NOT EXISTS idx_products_ean
  ON supermarket_products(ean_barcode) WHERE ean_barcode IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_price_latest
  ON price_records(supermarket_product_id, store_zone_id, recorded_at DESC);

CREATE INDEX IF NOT EXISTS idx_price_zone_recorded
  ON price_records(store_zone_id, recorded_at DESC);

CREATE TABLE IF NOT EXISTS sync_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  supermarket_slug TEXT NOT NULL,
  postal_code VARCHAR(5) NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  status TEXT NOT NULL CHECK (status IN ('running', 'ok', 'error')),
  products_fetched INTEGER NOT NULL DEFAULT 0,
  products_upserted INTEGER NOT NULL DEFAULT 0,
  prices_inserted INTEGER NOT NULL DEFAULT 0,
  error_message TEXT
);

CREATE INDEX IF NOT EXISTS idx_sync_runs_lookup
  ON sync_runs(supermarket_slug, postal_code, status, finished_at DESC);

CREATE INDEX IF NOT EXISTS idx_canonical_ean
  ON canonical_products(ean) WHERE ean IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_canonical_base_unit
  ON canonical_products(base_unit);

CREATE INDEX IF NOT EXISTS idx_canonical_trgm
  ON canonical_products USING gin (normalized_name extensions.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_products_canonical
  ON supermarket_products(canonical_product_id);

-- Row Level Security (lectura pública con anon/authenticated; escritura solo con service_role)
ALTER TABLE supermarkets ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_zones ENABLE ROW LEVEL SECURITY;
ALTER TABLE supermarket_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE price_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE canonical_products ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public read supermarkets" ON supermarkets;
CREATE POLICY "Public read supermarkets"
  ON supermarkets FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "Public read store_zones" ON store_zones;
CREATE POLICY "Public read store_zones"
  ON store_zones FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "Public read supermarket_products" ON supermarket_products;
CREATE POLICY "Public read supermarket_products"
  ON supermarket_products FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "Public read price_records" ON price_records;
CREATE POLICY "Public read price_records"
  ON price_records FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "Public read sync_runs" ON sync_runs;
CREATE POLICY "Public read sync_runs"
  ON sync_runs FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "Public read canonical_products" ON canonical_products;
CREATE POLICY "Public read canonical_products"
  ON canonical_products FOR SELECT TO anon, authenticated USING (true);

-- Nivel 3: búsqueda por lotes de similitud difusa pg_trgm (> 0.85) acotada a la misma unidad base
CREATE OR REPLACE FUNCTION public.find_canonical_trgm_matches(
  candidates JSONB,
  min_similarity REAL DEFAULT 0.85
)
RETURNS TABLE (
  product_id UUID,
  canonical_product_id UUID,
  similarity_score REAL
)
LANGUAGE plpgsql
VOLATILE
SET search_path = public, extensions
AS $$
BEGIN
  PERFORM set_config('pg_trgm.similarity_threshold', min_similarity::TEXT, true);

  RETURN QUERY
  SELECT
    (item->>'product_id')::UUID AS product_id,
    best.id AS canonical_product_id,
    best.sim AS similarity_score
  FROM jsonb_array_elements(candidates) AS item
  CROSS JOIN LATERAL (
    SELECT
      cp.id,
      extensions.similarity(cp.normalized_name, item->>'normalized_name') AS sim
    FROM public.canonical_products cp
    WHERE cp.base_unit = (item->>'base_unit')
      AND cp.normalized_name OPERATOR(extensions.%) (item->>'normalized_name')
      AND extensions.similarity(cp.normalized_name, item->>'normalized_name') > min_similarity
    ORDER BY sim DESC, cp.created_at ASC
    LIMIT 1
  ) AS best;
END;
$$;

-- Asignación masiva de canonical_product_id para workers (evita miles de PATCH individuales)
CREATE OR REPLACE FUNCTION public.bulk_assign_canonical_products(
  assignments JSONB
)
RETURNS INTEGER
LANGUAGE plpgsql
VOLATILE
SET search_path = public, extensions
AS $$
DECLARE
  updated_rows INTEGER;
BEGIN
  UPDATE public.supermarket_products sp
  SET canonical_product_id = NULLIF(item->>'canonical_product_id', '')::UUID
  FROM jsonb_array_elements(assignments) AS item
  WHERE sp.id = (item->>'product_id')::UUID;

  GET DIAGNOSTICS updated_rows = ROW_COUNT;
  RETURN updated_rows;
END;
$$;

REVOKE ALL ON FUNCTION public.find_canonical_trgm_matches(JSONB, REAL) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_canonical_trgm_matches(JSONB, REAL) TO service_role;

REVOKE ALL ON FUNCTION public.bulk_assign_canonical_products(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bulk_assign_canonical_products(JSONB) TO service_role;

-- ============================================================================
-- Fase 3 (Migración 005): Capa de Usuario, Sustitutos, Reduflación, Promos,
--                         Listas Colaborativas (RLS segura) y Nutrición Satélite
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC;
GRANT USAGE ON SCHEMA private TO anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS public.user_profiles (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  default_postal_code VARCHAR(5) NOT NULL DEFAULT '28010',
  preferred_supermarket_ids UUID[] NOT NULL DEFAULT '{}',
  loyalty_cards TEXT[] NOT NULL DEFAULT '{}',
  min_split_savings_eur NUMERIC(10, 2) NOT NULL DEFAULT 5.00,
  max_stores_per_trip INT NOT NULL DEFAULT 2 CHECK (max_stores_per_trip BETWEEN 1 AND 5),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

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

CREATE TABLE IF NOT EXISTS public.custom_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  parent_id UUID REFERENCES public.custom_categories(id) ON DELETE SET NULL,
  base_canonical_id UUID REFERENCES public.canonical_products(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  description TEXT,
  color_hex TEXT DEFAULT '#16a34a',
  is_substitute_group BOOLEAN NOT NULL DEFAULT TRUE,
  max_pack_size NUMERIC(10, 4),
  is_non_perishable BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_custom_categories_user ON public.custom_categories(user_id);
CREATE INDEX IF NOT EXISTS idx_custom_categories_parent ON public.custom_categories(parent_id);
CREATE INDEX IF NOT EXISTS idx_custom_categories_canonical ON public.custom_categories(base_canonical_id);

CREATE TABLE IF NOT EXISTS public.custom_category_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  custom_category_id UUID NOT NULL REFERENCES public.custom_categories(id) ON DELETE CASCADE,
  supermarket_product_id UUID NOT NULL REFERENCES public.supermarket_products(id) ON DELETE CASCADE,
  quality_tier SMALLINT NOT NULL DEFAULT 2 CHECK (quality_tier IN (1, 2, 3)),
  max_acceptable_unit_price NUMERIC(10, 4),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (custom_category_id, supermarket_product_id)
);

CREATE INDEX IF NOT EXISTS idx_custom_cat_items_user ON public.custom_category_items(user_id);
CREATE INDEX IF NOT EXISTS idx_custom_cat_items_category ON public.custom_category_items(custom_category_id);
CREATE INDEX IF NOT EXISTS idx_custom_cat_items_product ON public.custom_category_items(supermarket_product_id);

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

CREATE TABLE IF NOT EXISTS public.shopping_lists (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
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

CREATE TABLE IF NOT EXISTS public.product_nutrition (
  ean TEXT PRIMARY KEY,
  nutriscore_grade TEXT,
  nova_group SMALLINT CHECK (nova_group BETWEEN 1 AND 4),
  allergens TEXT[] NOT NULL DEFAULT '{}',
  diet_labels TEXT[] NOT NULL DEFAULT '{}',
  energy_kcal_100g NUMERIC(8, 2),
  proteins_100g NUMERIC(8, 2),
  sugars_100g NUMERIC(8, 2),
  salt_100g NUMERIC(8, 2),
  ingredients_text TEXT,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_nutrition_allergens ON public.product_nutrition USING GIN (allergens);
CREATE INDEX IF NOT EXISTS idx_nutrition_diet_labels ON public.product_nutrition USING GIN (diet_labels);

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
    pr.data_origin,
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
  (
    prev.base_quantity IS NOT NULL
    AND curr.base_quantity IS NOT NULL
    AND curr.base_quantity < prev.base_quantity
    AND curr.price >= prev.price
  ) AS is_shrinkflation,
  ROUND(((curr.base_quantity - prev.base_quantity) / NULLIF(prev.base_quantity, 0)) * 100, 2) AS quantity_delta_pct,
  curr.data_origin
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
  quantity_delta_pct NUMERIC,
  data_origin TEXT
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
    mv.quantity_delta_pct,
    mv.data_origin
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

CREATE OR REPLACE FUNCTION private.can_read_shared_category(target_category_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, private
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.shopping_list_items sli
    WHERE sli.custom_category_id = target_category_id
      AND private.can_access_list(sli.shopping_list_id)
  )
  OR EXISTS (
    SELECT 1
    FROM public.shopping_lists sl
    WHERE sl.custom_category_id = target_category_id
      AND private.can_access_list(sl.id)
  );
$$;

REVOKE ALL ON FUNCTION private.can_read_shared_category(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.can_read_shared_category(UUID) TO authenticated, service_role;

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

CREATE OR REPLACE FUNCTION public.resolve_auth_user_by_email(target_email TEXT)
RETURNS TABLE (
  user_id UUID,
  email TEXT,
  display_name TEXT
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, auth
STABLE
AS $$
  SELECT
    au.id AS user_id,
    au.email::TEXT AS email,
    COALESCE(
      NULLIF(TRIM(au.raw_user_meta_data->>'full_name'), ''),
      NULLIF(TRIM(au.raw_user_meta_data->>'name'), ''),
      SPLIT_PART(au.email::TEXT, '@', 1)
    ) AS display_name
  FROM auth.users au
  WHERE au.email IS NOT NULL
    AND LOWER(au.email) = LOWER(TRIM(target_email))
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.resolve_auth_user_by_email(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_auth_user_by_email(TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.resolve_auth_users_brief(target_user_ids UUID[])
RETURNS TABLE (
  user_id UUID,
  email TEXT,
  display_name TEXT
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, auth
STABLE
AS $$
  SELECT
    au.id AS user_id,
    au.email::TEXT AS email,
    COALESCE(
      NULLIF(TRIM(au.raw_user_meta_data->>'full_name'), ''),
      NULLIF(TRIM(au.raw_user_meta_data->>'name'), ''),
      SPLIT_PART(au.email::TEXT, '@', 1)
    ) AS display_name
  FROM auth.users au
  WHERE target_user_ids IS NOT NULL
    AND au.id = ANY(target_user_ids);
$$;

REVOKE ALL ON FUNCTION public.resolve_auth_users_brief(UUID[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_auth_users_brief(UUID[]) TO service_role;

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
ALTER TABLE public.receipt_uploads ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "own_user_profiles" ON public.user_profiles;
CREATE POLICY "own_user_profiles" ON public.user_profiles
  FOR ALL TO authenticated
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "own_custom_categories" ON public.custom_categories;
DROP POLICY IF EXISTS "select_custom_categories" ON public.custom_categories;
CREATE POLICY "select_custom_categories" ON public.custom_categories
  FOR SELECT TO authenticated
  USING (
    (select auth.uid()) = user_id
    OR private.can_read_shared_category(id)
  );

DROP POLICY IF EXISTS "insert_custom_categories" ON public.custom_categories;
CREATE POLICY "insert_custom_categories" ON public.custom_categories
  FOR INSERT TO authenticated
  WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "update_custom_categories" ON public.custom_categories;
CREATE POLICY "update_custom_categories" ON public.custom_categories
  FOR UPDATE TO authenticated
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "delete_custom_categories" ON public.custom_categories;
CREATE POLICY "delete_custom_categories" ON public.custom_categories
  FOR DELETE TO authenticated
  USING ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "own_custom_category_items" ON public.custom_category_items;
DROP POLICY IF EXISTS "select_custom_category_items" ON public.custom_category_items;
CREATE POLICY "select_custom_category_items" ON public.custom_category_items
  FOR SELECT TO authenticated
  USING (
    (select auth.uid()) = user_id
    OR private.can_read_shared_category(custom_category_id)
  );

DROP POLICY IF EXISTS "insert_custom_category_items" ON public.custom_category_items;
CREATE POLICY "insert_custom_category_items" ON public.custom_category_items
  FOR INSERT TO authenticated
  WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "update_custom_category_items" ON public.custom_category_items;
CREATE POLICY "update_custom_category_items" ON public.custom_category_items
  FOR UPDATE TO authenticated
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "delete_custom_category_items" ON public.custom_category_items;
CREATE POLICY "delete_custom_category_items" ON public.custom_category_items
  FOR DELETE TO authenticated
  USING ((select auth.uid()) = user_id);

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

DROP POLICY IF EXISTS "select_shopping_lists" ON public.shopping_lists;
CREATE POLICY "select_shopping_lists" ON public.shopping_lists
  FOR SELECT TO authenticated
  USING (
    (select auth.uid()) = user_id
    OR private.can_access_list(id)
  );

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

DROP POLICY IF EXISTS "public_read_nutrition" ON public.product_nutrition;
CREATE POLICY "public_read_nutrition" ON public.product_nutrition
  FOR SELECT TO anon, authenticated
  USING (TRUE);

DROP POLICY IF EXISTS "select_own_receipt_uploads" ON public.receipt_uploads;
CREATE POLICY "select_own_receipt_uploads" ON public.receipt_uploads
  FOR SELECT TO authenticated
  USING ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "insert_own_receipt_uploads" ON public.receipt_uploads;
CREATE POLICY "insert_own_receipt_uploads" ON public.receipt_uploads
  FOR INSERT TO authenticated
  WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "delete_own_receipt_uploads" ON public.receipt_uploads;
CREATE POLICY "delete_own_receipt_uploads" ON public.receipt_uploads
  FOR DELETE TO authenticated
  USING ((select auth.uid()) = user_id);
