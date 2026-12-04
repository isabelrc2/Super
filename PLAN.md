# PLAN.md — Fase 1: MVP Auditoría y Comparador de Precios (ES)

## 1. Alcance y Stack
- **Objetivo:** Validar frescura y exactitud de precios en **Mercadona, Carrefour y Dia** por código postal, ordenando siempre por precio unitario (`€/kg`, `€/L`, `€/ud`).
- **Stack:** Next.js (App Router), TypeScript, Tailwind CSS, Supabase (PostgreSQL estándar), scripts CLI en Node/TS (`tsx`).
- **Prohibido en Fase 1:** Playwright/scrapers headless, `pgvector`/embeddings, OCR/folletos Lidl-Aldi, optimizador de cesta multi-tienda.

## 2. Esquema SQL (Supabase / PostgreSQL)
```sql
CREATE TABLE supermarkets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  data_source TEXT NOT NULL -- 'direct_internal_api' | 'third_party_aggregator'
);

INSERT INTO supermarkets (slug, name, data_source) VALUES
  ('mercadona', 'Mercadona', 'direct_internal_api'),
  ('carrefour', 'Carrefour', 'third_party_aggregator'),
  ('dia', 'Dia', 'third_party_aggregator');

CREATE TABLE store_zones (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  supermarket_id UUID REFERENCES supermarkets(id) ON DELETE CASCADE,
  postal_code VARCHAR(5) NOT NULL,
  external_store_id TEXT,
  UNIQUE(supermarket_id, postal_code)
);

CREATE TABLE supermarket_products (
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

CREATE TABLE price_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  supermarket_product_id UUID REFERENCES supermarket_products(id) ON DELETE CASCADE,
  store_zone_id UUID REFERENCES store_zones(id) ON DELETE CASCADE,
  price NUMERIC(10, 2) NOT NULL,
  unit_price NUMERIC(10, 4),
  source_updated_at TIMESTAMPTZ,
  recorded_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX idx_products_search ON supermarket_products USING gin(to_tsvector('spanish', normalized_search_text));
CREATE INDEX idx_products_ean ON supermarket_products(ean_barcode) WHERE ean_barcode IS NOT NULL;
CREATE INDEX idx_price_latest ON price_records(supermarket_product_id, store_zone_id, recorded_at DESC);
```

## 3. Workers de Ingesta (`/workers`)

### A. `workers/sync-mercadona.ts` (API Interna Directa)
- **Flujo:**
  1. `PUT https://tienda.mercadona.es/api/customers/postal-code/` body `{"postal_code":"28010"}` (extraer `warehouse` o usar fallback `mad1`).
  2. `GET https://tienda.mercadona.es/api/categories/?lang=es&wh={warehouse}`
  3. `GET https://tienda.mercadona.es/api/categories/{id}/?lang=es&wh={warehouse}`
- **Mapeo JSON Mercadona:**
  - `external_sku` <- `id`
  - `raw_name` <- `display_name`
  - `image_url` <- `thumbnail`
  - `product_url` <- `share_url`
  - `price` <- `Number(price_instructions.unit_price)`
  - `unit_price` <- `Number(price_instructions.reference_price)`
  - `unit_type` <- normalizar `price_instructions.reference_format` (`L`->`l`, `KG`->`kg`, `UD`->`ud`)
- **Reglas:** Soportar flag `--limit-categories=3` y delay aleatorio `1000-2000ms` entre requests.

### B. `workers/sync-aggregator.ts` (Adaptador Carrefour y Dia)
- **Env vars:** `AGGREGATOR_API_BASE_URL`, `AGGREGATOR_API_KEY`.
- **Interfaz `ExternalProductPayload`:** `{ external_sku, supermarket_slug, ean?, raw_name, price, unit_price?, image_url?, url?, last_updated? }`.
- **Auditoría:** Loguear en consola total recibidos, descartados por `price == null` y desactualizados (`last_updated` mayor a 7 días).
- **Mock inicial:** Crear `workers/mock-aggregator-sample.json` con 15 productos realistas de Carrefour y Dia para probar el pipeline antes de conectar la API key real.

## 4. Normalización (`workers/normalizer.ts` + `workers/normalizer.test.ts`)
- `extractQuantityAndUnit(rawName)`:
  - Regex peso: `(\d+(?:[.,]\d+)?)\s*(kg|g|gr)\b` -> `kg`
  - Regex volumen: `(\d+(?:[.,]\d+)?)\s*(l|ml|cl)\b` -> `l`
  - Regex packs: `(\d+)\s*[xX]\s*(\d+(?:[.,]\d+)?)\s*(kg|g|l|ml|cl|ud)\b` -> multiplicar y convertir a base
  - Regex unidades: `(\d+)\s*(ud|uds|unidades|rollos|capsulas)\b` -> `ud`
  - Priorizar `unit_price` oficial si la API ya lo provee.
- `normalizeSearchText(rawName)`: minúsculas, sin tildes, eliminar marcas blancas (`hacendado`, `carrefour`, `dia`, `el mercado`, `bosque verde`, `deliplus`).

## 5. Frontend y API (`/src/app`)
- **`GET /api/search?q={query}&cp={postal_code}`:** Busca en `normalized_search_text` (`ILIKE` / `tsvector`) o `ean_barcode` y devuelve el último `price_record` por producto/zona ordenado por `unit_price ASC`.
- **Página `/` (`src/app/page.tsx`):**
  1. Input Código Postal (5 dígitos, default `28010`).
  2. Barra de estado de frescura: muestra última fecha de ingesta (`recorded_at`) por cada supermercado.
  3. Buscador instantáneo + tabla comparativa: Supermercado (badge), Foto + Nombre + link externo de verificación, Formato, Precio Envase, **Precio Unitario (`€/kg|L|ud`)**, Fuente y antigüedad del dato.

## 6. Sprints (Ejecutar 1 por turno; validar `npm run build` antes de avanzar)
- **Sprint 1:** Inicializar Next.js + TS + Tailwind, cliente Supabase y archivo SQL de la Sección 2.
- **Sprint 2:** Implementar `workers/normalizer.ts` + tests unitarios (10+ casos: packs, g, cl, ud).
- **Sprint 3:** Implementar `workers/sync-mercadona.ts` y poblar 2 categorías de prueba en Supabase.
- **Sprint 4:** Implementar `workers/sync-aggregator.ts` + `mock-aggregator-sample.json` e ingestar datos mock.
- **Sprint 5:** Construir `/api/search` y la interfaz principal `/` con ordenación por precio unitario y panel de frescura.