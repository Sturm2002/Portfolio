-- Version 1 is a baseline, not invented historical actor/time/snapshot.
ALTER TABLE business_partners ADD COLUMN row_version integer NOT NULL DEFAULT 1 CHECK(row_version>0);
CREATE TABLE partner_revisions (
 tenant_id uuid NOT NULL, resource_id uuid NOT NULL, version integer NOT NULL CHECK(version>1),
 before_name text NOT NULL, after_name text NOT NULL,
 before_roles text[] NOT NULL, after_roles text[] NOT NULL,
 actor text NOT NULL CHECK(length(actor)>0), configuration_version integer NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,resource_id,version),
 FOREIGN KEY(tenant_id,resource_id) REFERENCES business_partners(tenant_id,id),
 FOREIGN KEY(tenant_id,configuration_version) REFERENCES configuration_releases(tenant_id,version)
);
ALTER TABLE partner_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE partner_revisions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON partner_revisions USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT ON partner_revisions TO suite_runtime;
GRANT UPDATE(display_name,roles,row_version) ON business_partners TO suite_runtime;
CREATE FUNCTION validate_partner_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM business_partners p WHERE p.tenant_id=NEW.tenant_id AND p.id=NEW.resource_id AND p.row_version=NEW.version-1 AND p.display_name=NEW.before_name AND p.roles=NEW.before_roles)
 OR NOT EXISTS(SELECT FROM configuration_releases r JOIN configuration_heads h USING(tenant_id,version) WHERE r.tenant_id=NEW.tenant_id AND r.version=NEW.configuration_version AND r.modules @> '[{"id":"business_partners","version":"1.0.0"}]'::jsonb)
 OR char_length(NEW.after_name) NOT BETWEEN 1 AND 200 OR NEW.after_name<>btrim(NEW.after_name) OR NEW.after_name ~ '[[:cntrl:]]'
 OR NEW.after_roles NOT IN (ARRAY['customer'],ARRAY['supplier'],ARRAY['customer','supplier'])
 OR (NEW.before_name=NEW.after_name AND NEW.before_roles=NEW.after_roles)
 THEN RAISE EXCEPTION 'Invalid partner revision' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER partner_revision_validate BEFORE INSERT ON partner_revisions FOR EACH ROW EXECUTE FUNCTION validate_partner_revision();
CREATE FUNCTION guard_partner_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (NEW.tenant_id,NEW.id,NEW.partner_number,NEW.configuration_version) IS DISTINCT FROM (OLD.tenant_id,OLD.id,OLD.partner_number,OLD.configuration_version)
 OR NEW.row_version<>OLD.row_version+1
 OR NOT EXISTS(SELECT FROM partner_revisions r WHERE r.tenant_id=OLD.tenant_id AND r.resource_id=OLD.id AND r.version=NEW.row_version AND r.before_name=OLD.display_name AND r.before_roles=OLD.roles AND r.after_name=NEW.display_name AND r.after_roles=NEW.roles)
 THEN RAISE EXCEPTION 'Matching immutable revision required' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER partner_update_guard BEFORE UPDATE ON business_partners FOR EACH ROW EXECUTE FUNCTION guard_partner_update();
-- API transaction/tenant lock is the command boundary; direct trusted SQL may insert
-- an orphan revision without updating the row, but cannot update without a match.
