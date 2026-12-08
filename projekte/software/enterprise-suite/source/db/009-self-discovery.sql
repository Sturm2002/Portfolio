-- Read-only discovery identity. Never grant this role to suite_runtime.
DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='suite_discovery') THEN
  CREATE ROLE suite_discovery NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
END IF; END $$;
GRANT USAGE ON SCHEMA public TO suite_discovery;
GRANT SELECT ON public.tenants,public.memberships TO suite_discovery;
CREATE POLICY discovery_self ON public.memberships FOR SELECT TO suite_discovery
  USING (subject = nullif(current_setting('app.discovery_subject',true),''));
CREATE POLICY discovery_self ON public.tenants FOR SELECT TO suite_discovery
  USING (EXISTS (SELECT FROM public.memberships m WHERE m.tenant_id=tenants.id AND m.subject=nullif(current_setting('app.discovery_subject',true),'')));
CREATE FUNCTION public.discover_my_tenants(actor text, after_id uuid DEFAULT NULL, page_size integer DEFAULT 51)
RETURNS TABLE(id uuid, display_name text, role text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF actor IS NULL OR actor = '' OR page_size IS NULL OR page_size NOT BETWEEN 1 AND 51 THEN
    RAISE EXCEPTION 'invalid discovery request' USING ERRCODE='22023';
  END IF;
  PERFORM pg_catalog.set_config('app.discovery_subject',actor,true);
  RETURN QUERY SELECT t.id,t.name,m.role FROM public.tenants t
    JOIN public.memberships m ON m.tenant_id=t.id
    WHERE m.subject=actor AND (after_id IS NULL OR t.id>after_id)
    ORDER BY t.id LIMIT page_size;
END $$;
ALTER FUNCTION public.discover_my_tenants(text,uuid,integer) OWNER TO suite_discovery;
REVOKE ALL ON FUNCTION public.discover_my_tenants(text,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.discover_my_tenants(text,uuid,integer) TO suite_runtime;
