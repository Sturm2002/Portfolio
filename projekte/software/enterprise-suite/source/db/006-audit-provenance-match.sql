-- Null-safe equality also covers the explicit unknown/default cases. SECURITY
-- INVOKER keeps tenant RLS in force; the resource FK handles absent resources.
CREATE FUNCTION check_audit_configuration_provenance() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS (SELECT FROM legal_entities e WHERE e.tenant_id=NEW.tenant_id AND e.id=NEW.resource_id
   AND (e.configuration_source IS DISTINCT FROM NEW.configuration_source
     OR e.configuration_version IS DISTINCT FROM NEW.configuration_version
     OR e.configuration_default IS DISTINCT FROM NEW.configuration_default)) THEN
  RAISE EXCEPTION 'Audit configuration provenance must match resource' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER audit_configuration_provenance BEFORE INSERT ON audit_events
 FOR EACH ROW EXECUTE FUNCTION check_audit_configuration_provenance();
