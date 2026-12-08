GRANT INSERT, UPDATE, DELETE ON memberships TO suite_runtime;
CREATE TABLE membership_audit (
 tenant_id uuid NOT NULL REFERENCES tenants(id),
 id uuid NOT NULL,
 actor text NOT NULL,
 target_subject text NOT NULL,
 action text NOT NULL CHECK (action IN ('membership.upserted','membership.removed')),
 before_role text CHECK (before_role IN ('admin','editor','viewer')),
 after_role text CHECK (after_role IN ('admin','editor','viewer')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (tenant_id,id),
 CHECK ((action='membership.upserted' AND after_role IS NOT NULL) OR (action='membership.removed' AND before_role IS NOT NULL AND after_role IS NULL))
);
-- Historical actor/target are issuer subjects, not live membership foreign keys.
ALTER TABLE membership_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE membership_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON membership_audit USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT ON membership_audit TO suite_runtime;
