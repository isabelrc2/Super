-- Fase 1: MVP Auditoría y Comparador de Precios (ES)
-- Esquema PostgreSQL / Supabase

CREATE TABLE IF NOT EXISTS supermarkets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  data_source TEXT NOT NULL -- 'direct_internal_api' | 'third_party_aggregator'
);

INSERT INTO supermarkets (slug, name, data_source) VALUES
  ('mercadona', 'Mercadona', 'direct_internal_api'),
  ('carrefour', 'Carrefour', 'third_party_aggregator'),
  ('dia', 'Dia', 'direct_internal_api'),
  ('consum', 'Consum', 'direct_internal_api')
ON CONFLICT (slug) DO NOTHING;

CREATE TABLE IF NOT EXISTS store_zones (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  supermarket_id UUID REFERENCES supermarkets(id) ON DELETE CASCADE,
  postal_code VARCHAR(5) NOT NULL,
  external_store_id TEXT,
  UNIQUE(supermarket_id, postal_code)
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
  canonical_product_id UUID,
  last_seen_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(supermarket_id, external_sku)
);

CREATE TABLE IF NOT EXISTS price_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  supermarket_product_id UUID REFERENCES supermarket_products(id) ON DELETE CASCADE,
  store_zone_id UUID REFERENCES store_zones(id) ON DELETE CASCADE,
  price NUMERIC(10, 2) NOT NULL,
  unit_price NUMERIC(10, 4),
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
