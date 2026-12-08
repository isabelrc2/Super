-- Sprint 21 (Fase 3 - Bloque 3C): Añadir supermercados de Oleada 3 vía agregador externo (El Corte Inglés / Hipercor y Alcampo)
INSERT INTO public.supermarkets (slug, name, data_source) VALUES
  ('eci', 'El Corte Inglés', 'third_party_aggregator'),
  ('alcampo', 'Alcampo', 'third_party_aggregator')
ON CONFLICT (slug) DO NOTHING;
