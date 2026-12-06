-- Sprint 19 (Fase 3 - Bloque 3C): Añadir BM Supermercados (plataforma TOL, API REST directa)
INSERT INTO public.supermarkets (slug, name, data_source)
VALUES ('bm', 'BM Supermercados', 'direct_internal_api')
ON CONFLICT (slug) DO NOTHING;
