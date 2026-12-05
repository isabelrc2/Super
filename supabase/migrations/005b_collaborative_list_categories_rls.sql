-- ============================================================================
-- MIGRACIÓN 005b: RLS de Grupos Compartidos en Listas Colaborativas y
--                 Resolución Administrativa Segura de Cuentas (Sprint 16)
-- ============================================================================

-- 1. Helper SECURITY DEFINER en esquema private (no expuesto en PostgREST)
--    Permite a miembros con acceso a una lista leer los grupos de sustitutos
--    referenciados en dicha lista o en sus ítems sin exponer grupos privados.
CREATE OR REPLACE FUNCTION private.can_read_shared_category(target_category_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, private
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.shopping_list_items sli
    WHERE sli.custom_category_id = target_category_id
      AND private.can_access_list(sli.shopping_list_id)
  )
  OR EXISTS (
    SELECT 1
    FROM public.shopping_lists sl
    WHERE sl.custom_category_id = target_category_id
      AND private.can_access_list(sl.id)
  );
$$;

REVOKE ALL ON FUNCTION private.can_read_shared_category(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.can_read_shared_category(UUID) TO authenticated, service_role;

-- 2. Políticas separadas por operación en custom_categories y custom_category_items
--    (evita avisos multiple_permissive_policies y auth_rls_initplan en advisors)
DROP POLICY IF EXISTS "own_custom_categories" ON public.custom_categories;
DROP POLICY IF EXISTS "select_custom_categories" ON public.custom_categories;
DROP POLICY IF EXISTS "insert_custom_categories" ON public.custom_categories;
DROP POLICY IF EXISTS "update_custom_categories" ON public.custom_categories;
DROP POLICY IF EXISTS "delete_custom_categories" ON public.custom_categories;

CREATE POLICY "select_custom_categories" ON public.custom_categories
  FOR SELECT TO authenticated
  USING (
    (select auth.uid()) = user_id
    OR private.can_read_shared_category(id)
  );

CREATE POLICY "insert_custom_categories" ON public.custom_categories
  FOR INSERT TO authenticated
  WITH CHECK ((select auth.uid()) = user_id);

CREATE POLICY "update_custom_categories" ON public.custom_categories
  FOR UPDATE TO authenticated
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

CREATE POLICY "delete_custom_categories" ON public.custom_categories
  FOR DELETE TO authenticated
  USING ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "own_custom_category_items" ON public.custom_category_items;
DROP POLICY IF EXISTS "select_custom_category_items" ON public.custom_category_items;
DROP POLICY IF EXISTS "insert_custom_category_items" ON public.custom_category_items;
DROP POLICY IF EXISTS "update_custom_category_items" ON public.custom_category_items;
DROP POLICY IF EXISTS "delete_custom_category_items" ON public.custom_category_items;

CREATE POLICY "select_custom_category_items" ON public.custom_category_items
  FOR SELECT TO authenticated
  USING (
    (select auth.uid()) = user_id
    OR private.can_read_shared_category(custom_category_id)
  );

CREATE POLICY "insert_custom_category_items" ON public.custom_category_items
  FOR INSERT TO authenticated
  WITH CHECK ((select auth.uid()) = user_id);

CREATE POLICY "update_custom_category_items" ON public.custom_category_items
  FOR UPDATE TO authenticated
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

CREATE POLICY "delete_custom_category_items" ON public.custom_category_items
  FOR DELETE TO authenticated
  USING ((select auth.uid()) = user_id);

-- 2b. Evaluar primero (select auth.uid()) = user_id en select_shopping_lists
--     para que INSERT ... RETURNING * del propietario no dependa del snapshot STABLE
DROP POLICY IF EXISTS "select_shopping_lists" ON public.shopping_lists;
CREATE POLICY "select_shopping_lists" ON public.shopping_lists
  FOR SELECT TO authenticated
  USING (
    (select auth.uid()) = user_id
    OR private.can_access_list(id)
  );

-- 3. RPCs administrativas restringidas exclusivamente a service_role
--    para resolver email <-> perfil breve de colaboradores en servidor (0 alertas 0028/0029)
CREATE OR REPLACE FUNCTION public.resolve_auth_user_by_email(target_email TEXT)
RETURNS TABLE (
  user_id UUID,
  email TEXT,
  display_name TEXT
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, auth
STABLE
AS $$
  SELECT
    au.id AS user_id,
    au.email::TEXT AS email,
    COALESCE(
      NULLIF(TRIM(au.raw_user_meta_data->>'full_name'), ''),
      NULLIF(TRIM(au.raw_user_meta_data->>'name'), ''),
      SPLIT_PART(au.email::TEXT, '@', 1)
    ) AS display_name
  FROM auth.users au
  WHERE au.email IS NOT NULL
    AND LOWER(au.email) = LOWER(TRIM(target_email))
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.resolve_auth_user_by_email(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_auth_user_by_email(TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.resolve_auth_users_brief(target_user_ids UUID[])
RETURNS TABLE (
  user_id UUID,
  email TEXT,
  display_name TEXT
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, auth
STABLE
AS $$
  SELECT
    au.id AS user_id,
    au.email::TEXT AS email,
    COALESCE(
      NULLIF(TRIM(au.raw_user_meta_data->>'full_name'), ''),
      NULLIF(TRIM(au.raw_user_meta_data->>'name'), ''),
      SPLIT_PART(au.email::TEXT, '@', 1)
    ) AS display_name
  FROM auth.users au
  WHERE target_user_ids IS NOT NULL
    AND au.id = ANY(target_user_ids);
$$;

REVOKE ALL ON FUNCTION public.resolve_auth_users_brief(UUID[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_auth_users_brief(UUID[]) TO service_role;
