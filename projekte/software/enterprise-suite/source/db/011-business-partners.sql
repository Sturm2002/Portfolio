CREATE TABLE business_partners (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL,
 partner_number text COLLATE "C" NOT NULL CHECK(partner_number ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$'),
 display_name text NOT NULL CHECK(char_length(display_name) BETWEEN 1 AND 200 AND display_name=btrim(display_name) AND display_name !~ '[[:cntrl:]]'),
 roles text[] NOT NULL CHECK(roles IN (ARRAY['customer'],ARRAY['supplier'],ARRAY['customer','supplier'])),
 configuration_version integer NOT NULL CHECK(configuration_version>0),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,partner_number), UNIQUE(tenant_id,id,configuration_version),
 FOREIGN KEY(tenant_id,configuration_version) REFERENCES configuration_releases(tenant_id,version)
);
CREATE FUNCTION validate_partner_release() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS (SELECT FROM configuration_releases WHERE tenant_id=NEW.tenant_id AND version=NEW.configuration_version AND modules @> '[{"id":"business_partners","version":"1.0.0"},{"id":"core","version":"1.0.0"}]'::jsonb) THEN
 RAISE EXCEPTION 'Partner requires enabled published release' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER partner_release BEFORE INSERT ON business_partners FOR EACH ROW EXECUTE FUNCTION validate_partner_release();
CREATE TABLE partner_audit (
 tenant_id uuid NOT NULL, id uuid NOT NULL, actor text NOT NULL CHECK(length(actor)>0),
 action text NOT NULL CHECK(action='business_partner.created'), resource_id uuid NOT NULL,
 configuration_version integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,resource_id),
 FOREIGN KEY(tenant_id,resource_id,configuration_version) REFERENCES business_partners(tenant_id,id,configuration_version),
 FOREIGN KEY(tenant_id,configuration_version) REFERENCES configuration_releases(tenant_id,version)
);
ALTER TABLE business_partners ENABLE ROW LEVEL SECURITY;
ALTER TABLE business_partners FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON business_partners USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
ALTER TABLE partner_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE partner_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON partner_audit USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT ON business_partners,partner_audit TO suite_runtime;
