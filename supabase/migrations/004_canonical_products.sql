-- Sprint 10 (Fase 2): Motor de emparejamiento (canonical_products + pg_trgm)
-- Extensión instalada en el esquema `extensions` (ya presente en search_path) para mantener 0 alertas RLS/seguridad.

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

CREATE INDEX IF NOT EXISTS idx_canonical_ean
  ON canonical_products(ean) WHERE ean IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_canonical_base_unit
  ON canonical_products(base_unit);

CREATE INDEX IF NOT EXISTS idx_canonical_trgm
  ON canonical_products USING gin (normalized_name extensions.gin_trgm_ops);

ALTER TABLE supermarket_products
  ADD COLUMN IF NOT EXISTS canonical_product_id UUID
  REFERENCES canonical_products(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_products_canonical
  ON supermarket_products(canonical_product_id);

ALTER TABLE canonical_products ENABLE ROW LEVEL SECURITY;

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
