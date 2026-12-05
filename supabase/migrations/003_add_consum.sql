-- Sprint 9 (Fase 2): Añadir supermercado Consum (plataforma TOL, API REST directa)
INSERT INTO supermarkets (slug, name, data_source)
VALUES ('consum', 'Consum', 'direct_internal_api')
ON CONFLICT (slug) DO NOTHING;
