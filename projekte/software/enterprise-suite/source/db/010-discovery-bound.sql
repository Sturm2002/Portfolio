-- Existing development installs may already have 009; keep the SQL bound for NULL too.
CREATE OR REPLACE FUNCTION public.discover_my_tenants(actor text, after_id uuid DEFAULT NULL, page_size integer DEFAULT 51)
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
