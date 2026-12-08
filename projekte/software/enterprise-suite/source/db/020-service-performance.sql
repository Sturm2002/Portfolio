-- Append-only operational evidence; no balances or historical backfill.
CREATE TABLE service_performance_events (
 tenant_id uuid NOT NULL, order_id uuid NOT NULL, id uuid NOT NULL, request_id uuid NOT NULL,
 line_position integer NOT NULL, command text NOT NULL CHECK(command IN ('RECORD','REVERSE')),
 quantity numeric NOT NULL CHECK(quantity>0 AND quantity<=999999999.999999 AND scale(quantity)<=6),
 unit text NOT NULL CHECK(unit IN ('EA','HUR','DAY')), reverses_event_id uuid,
 actor text NOT NULL CHECK(length(btrim(actor))>0), configuration_version integer NOT NULL,
 note text CHECK(length(note)<=500 AND note !~ '[[:cntrl:]]'),
 payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object'), created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,order_id,request_id),
 FOREIGN KEY(tenant_id,order_id,line_position) REFERENCES sales_order_lines(tenant_id,order_id,position),
 FOREIGN KEY(tenant_id,configuration_version) REFERENCES configuration_releases(tenant_id,version),
 FOREIGN KEY(tenant_id,reverses_event_id) REFERENCES service_performance_events(tenant_id,id),
 CHECK((command='RECORD' AND reverses_event_id IS NULL) OR (command='REVERSE' AND reverses_event_id IS NOT NULL))
);
CREATE UNIQUE INDEX service_performance_one_reversal ON service_performance_events(tenant_id,reverses_event_id) WHERE reverses_event_id IS NOT NULL;
CREATE INDEX service_performance_order_history ON service_performance_events(tenant_id,order_id,id);
ALTER TABLE service_performance_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE service_performance_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON service_performance_events USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT ON service_performance_events TO suite_runtime;
CREATE FUNCTION validate_service_performance_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NOT EXISTS(SELECT FROM sales_order_lines l JOIN sales_orders o ON o.tenant_id=l.tenant_id AND o.id=l.order_id WHERE l.tenant_id=NEW.tenant_id AND l.order_id=NEW.order_id AND l.position=NEW.line_position AND l.product_snapshot->>'kind'='service' AND l.product_snapshot->>'base_unit'=NEW.unit AND o.current_status='CONFIRMED') THEN RAISE EXCEPTION 'Invalid service source' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT FROM configuration_releases WHERE tenant_id=NEW.tenant_id AND version=NEW.configuration_version AND modules @> '[{"id":"service_performance","version":"1.0.0"}]'::jsonb) THEN RAISE EXCEPTION 'Invalid performance configuration' USING ERRCODE='23514'; END IF;
 IF NEW.command='REVERSE' AND NOT EXISTS(SELECT FROM service_performance_events WHERE tenant_id=NEW.tenant_id AND id=NEW.reverses_event_id AND order_id=NEW.order_id AND line_position=NEW.line_position AND command='RECORD' AND quantity=NEW.quantity AND unit=NEW.unit) THEN RAISE EXCEPTION 'Invalid reversal source' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER service_performance_event BEFORE INSERT ON service_performance_events FOR EACH ROW EXECUTE FUNCTION validate_service_performance_event();
