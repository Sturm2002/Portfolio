CREATE TABLE configuration_releases (
 tenant_id uuid NOT NULL REFERENCES tenants(id), version integer NOT NULL CHECK(version>0),
 schema_version integer NOT NULL DEFAULT 1 CHECK(schema_version=1),
 modules jsonb NOT NULL CHECK(jsonb_typeof(modules)='array'),
 actor text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,version)
);
CREATE TABLE configuration_heads (
 tenant_id uuid PRIMARY KEY REFERENCES tenants(id), version integer NOT NULL,
 FOREIGN KEY(tenant_id,version) REFERENCES configuration_releases(tenant_id,version)
);
CREATE TABLE configuration_audit (
 tenant_id uuid NOT NULL, version integer NOT NULL, actor text NOT NULL,
 action text NOT NULL CHECK(action='configuration.published'), created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,version), FOREIGN KEY(tenant_id,version) REFERENCES configuration_releases(tenant_id,version)
);
ALTER TABLE configuration_releases ENABLE ROW LEVEL SECURITY;
ALTER TABLE configuration_releases FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON configuration_releases USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
ALTER TABLE configuration_heads ENABLE ROW LEVEL SECURITY;
ALTER TABLE configuration_heads FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON configuration_heads USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
ALTER TABLE configuration_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE configuration_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON configuration_audit USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT ON configuration_releases,configuration_audit,configuration_heads TO suite_runtime;
GRANT UPDATE ON configuration_heads TO suite_runtime;
