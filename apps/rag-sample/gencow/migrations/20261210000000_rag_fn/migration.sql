CREATE OR REPLACE FUNCTION rag_is_admin() RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  RETURN EXISTS (SELECT 1 FROM "user" u WHERE u.id = nullif(current_setting('app.user_id', true), '') AND u.status = 'active' AND u.role = 'admin');
END
$$;
