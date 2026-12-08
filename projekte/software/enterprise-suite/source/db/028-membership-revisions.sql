-- Truthful migration baseline, not a reconstruction of unauthenticated history.
CREATE TABLE membership_versions (
 tenant_id uuid NOT NULL REFERENCES tenants(id),
 subject text NOT NULL,
 version bigint NOT NULL CHECK(version BETWEEN 1 AND 9007199254740991),
 PRIMARY KEY(tenant_id,subject)
);
INSERT INTO membership_versions(tenant_id,subject,version)
 SELECT tenant_id,subject,1 FROM memberships
 UNION SELECT tenant_id,target_subject,1 FROM membership_audit;
ALTER TABLE membership_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE membership_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON membership_versions USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT ON membership_versions TO suite_runtime;
GRANT UPDATE(version) ON membership_versions TO suite_runtime;
CREATE FUNCTION advance_membership_version() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE t uuid; s text;
BEGIN
 IF TG_OP='UPDATE' AND (NEW.tenant_id,NEW.subject) IS DISTINCT FROM (OLD.tenant_id,OLD.subject) THEN
  RAISE EXCEPTION 'Membership identity is immutable' USING ERRCODE='42501';
 END IF;
 IF TG_OP='DELETE' THEN t:=OLD.tenant_id;s:=OLD.subject; ELSE t:=NEW.tenant_id;s:=NEW.subject; END IF;
 INSERT INTO public.membership_versions(tenant_id,subject,version) VALUES(t,s,1)
 ON CONFLICT(tenant_id,subject) DO UPDATE SET version=public.membership_versions.version+1;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION advance_membership_version() FROM PUBLIC;
CREATE TRIGGER advance_membership_version AFTER INSERT OR UPDATE OR DELETE ON memberships FOR EACH ROW EXECUTE FUNCTION advance_membership_version();
ALTER TABLE membership_audit ADD COLUMN before_version bigint, ADD COLUMN after_version bigint;
ALTER TABLE membership_audit ADD CONSTRAINT membership_audit_versions CHECK(
 (before_version IS NULL AND after_version IS NULL) OR
 (before_version>=0 AND after_version=before_version+1 AND after_version<=9007199254740991)
);
-- Old audits remain NULL/unknown. Tombstones have no FK to removable membership rows.
