-- No backfill: retained records start truthfully at UNAPPROVED/version 0.
CREATE TABLE service_approval_events (
 tenant_id uuid NOT NULL, order_id uuid NOT NULL, record_id uuid NOT NULL, line_position integer NOT NULL,
 id uuid NOT NULL, request_id uuid NOT NULL, command text NOT NULL CHECK(command IN ('APPROVE','REVOKE')),
 before_version integer NOT NULL CHECK(before_version>=0 AND before_version<2147483647),
 after_version integer NOT NULL CHECK(after_version=before_version+1),
 before_state text NOT NULL, after_state text NOT NULL,
 actor text NOT NULL CHECK(length(btrim(actor))>0), reason text CHECK(length(btrim(reason)) BETWEEN 1 AND 500 AND reason !~ '[[:cntrl:]]'),
 configuration_version integer NOT NULL, payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object'), created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,order_id,request_id), UNIQUE(tenant_id,record_id,after_version),
 FOREIGN KEY(tenant_id,record_id) REFERENCES service_performance_events(tenant_id,id),
 FOREIGN KEY(tenant_id,order_id,line_position) REFERENCES sales_order_lines(tenant_id,order_id,position),
 FOREIGN KEY(tenant_id,configuration_version) REFERENCES configuration_releases(tenant_id,version),
 CHECK((command='APPROVE' AND before_state IN ('UNAPPROVED','REVOKED') AND after_state='APPROVED' AND reason IS NULL) OR (command='REVOKE' AND before_state='APPROVED' AND after_state='REVOKED' AND reason IS NOT NULL))
);
ALTER TABLE service_approval_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE service_approval_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON service_approval_events USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT ON service_approval_events TO suite_runtime;
CREATE FUNCTION validate_service_approval_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE original service_performance_events; prior service_approval_events;
BEGIN
 SELECT * INTO original FROM service_performance_events WHERE tenant_id=NEW.tenant_id AND id=NEW.record_id AND order_id=NEW.order_id AND line_position=NEW.line_position AND command='RECORD';
 IF NOT FOUND THEN RAISE EXCEPTION 'Invalid approval source' USING ERRCODE='23514'; END IF;
 SELECT * INTO prior FROM service_approval_events WHERE tenant_id=NEW.tenant_id AND record_id=NEW.record_id ORDER BY after_version DESC LIMIT 1;
 IF NEW.before_version<>COALESCE(prior.after_version,0) OR NEW.before_state<>COALESCE(prior.after_state,'UNAPPROVED') THEN RAISE EXCEPTION 'Invalid approval version' USING ERRCODE='23514'; END IF;
 IF NEW.command='APPROVE' AND (NEW.actor=original.actor OR EXISTS(SELECT FROM service_performance_events WHERE tenant_id=NEW.tenant_id AND reverses_event_id=NEW.record_id) OR NOT EXISTS(SELECT FROM sales_orders WHERE tenant_id=NEW.tenant_id AND id=NEW.order_id AND current_status='CONFIRMED')) THEN RAISE EXCEPTION 'Invalid approval' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT FROM configuration_releases r JOIN configuration_heads h USING(tenant_id,version) WHERE tenant_id=NEW.tenant_id AND version=NEW.configuration_version AND modules @> '[{"id":"service_approval","version":"1.0.0"}]'::jsonb) THEN RAISE EXCEPTION 'Invalid approval configuration' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER service_approval_event BEFORE INSERT ON service_approval_events FOR EACH ROW EXECUTE FUNCTION validate_service_approval_event();
