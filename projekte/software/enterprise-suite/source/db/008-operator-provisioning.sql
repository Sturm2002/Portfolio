-- Global control-plane metadata, not tenant-readable data. No runtime or PUBLIC grants.
-- DB administrators are explicitly trusted; no claim of admin tamper resistance.
CREATE TABLE operator_provision_requests (
 request_id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL UNIQUE REFERENCES tenants(id),
 tenant_name text NOT NULL,
 issuer text NOT NULL,
 initial_subject text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(request_id,tenant_id)
);
CREATE TABLE operator_provision_audit (
 request_id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL,
 action text NOT NULL CHECK (action='tenant.provisioned'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(request_id,tenant_id) REFERENCES operator_provision_requests(request_id,tenant_id)
);
REVOKE ALL ON operator_provision_requests,operator_provision_audit FROM PUBLIC,suite_runtime;
