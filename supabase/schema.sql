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
  ('dia', 'Dia', 'third_party_aggregator')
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
  raw_name TEXT NOT NULL,
  normalized_search_text TEXT NOT NULL,
  category_name TEXT,
  image_url TEXT,
  product_url TEXT,
  net_quantity NUMERIC(10, 4),
  unit_type TEXT, -- 'kg' | 'l' | 'ud'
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
