-- Sprint 6 (Fase 2): Capa común de ingesta, EAN/marca y auditoría de ejecuciones (sync_runs)
-- Nota de alineación con Fase 1: la tabla de productos del catálogo es `supermarket_products`
-- con `external_sku` (UNIQUE junto a `supermarket_id`) y `ean_barcode`.

ALTER TABLE supermarket_products
  ADD COLUMN IF NOT EXISTS ean_barcode TEXT,
  ADD COLUMN IF NOT EXISTS brand TEXT;

CREATE INDEX IF NOT EXISTS idx_products_ean
  ON supermarket_products(ean_barcode) WHERE ean_barcode IS NOT NULL;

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

ALTER TABLE sync_runs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public read sync_runs" ON sync_runs;
CREATE POLICY "Public read sync_runs"
  ON sync_runs FOR SELECT TO anon, authenticated USING (true);
