-- Sprint 20 (Fase 3 - Bloque 3C): Añadir Ahorramas (Salesforce Commerce Cloud, híbrido fetch + HTML)
INSERT INTO public.supermarkets (slug, name, data_source)
VALUES ('ahorramas', 'Ahorramas', 'direct_internal_api')
ON CONFLICT (slug) DO NOTHING;
