CREATE TABLE tenants (id uuid PRIMARY KEY, name text NOT NULL);
CREATE TABLE memberships (tenant_id uuid NOT NULL REFERENCES tenants(id), subject text NOT NULL, role text NOT NULL CHECK (role IN ('admin','editor','viewer')), PRIMARY KEY (tenant_id, subject));
CREATE TABLE legal_entities (tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL, name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200), PRIMARY KEY (tenant_id,id));
CREATE TABLE audit_events (tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL, actor text NOT NULL, action text NOT NULL, resource_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (tenant_id,id), FOREIGN KEY (tenant_id,resource_id) REFERENCES legal_entities(tenant_id,id));
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO suite_runtime;
GRANT SELECT ON tenants, memberships, legal_entities, audit_events TO suite_runtime;
GRANT INSERT ON legal_entities, audit_events TO suite_runtime;
