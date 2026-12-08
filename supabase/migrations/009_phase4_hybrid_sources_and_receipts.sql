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

-- 4. Exponer data_origin en private.mv_product_price_trends y public.get_product_price_trends
--    (orden estricto: eliminar primero la función SQL dependiente y luego recrear la MV y la función)
DROP FUNCTION IF EXISTS public.get_product_price_trends(VARCHAR, BOOLEAN, BOOLEAN, INT, UUID[]);
DROP MATERIALIZED VIEW IF EXISTS private.mv_product_price_trends;

CREATE MATERIALIZED VIEW private.mv_product_price_trends AS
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

CREATE UNIQUE INDEX idx_mv_trends_product_zone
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
