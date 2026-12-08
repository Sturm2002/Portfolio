-- Existing immutable status is the creation baseline; no historical events are invented.
ALTER TABLE sales_orders ADD COLUMN current_status text NOT NULL DEFAULT 'DRAFT', ADD COLUMN current_status_version integer NOT NULL DEFAULT 0;
ALTER TABLE sales_orders ADD CONSTRAINT order_current_status CHECK ((current_status='DRAFT' AND current_status_version=0) OR (current_status IN ('CONFIRMED','CANCELLED') AND current_status_version BETWEEN 1 AND 2147483647));
CREATE TABLE order_status_events (
 tenant_id uuid NOT NULL, order_id uuid NOT NULL, id uuid NOT NULL, request_id uuid NOT NULL,
 actor text NOT NULL CHECK(length(actor)>0), old_status text NOT NULL, new_status text NOT NULL,
 prior_version integer NOT NULL CHECK(prior_version BETWEEN 0 AND 2147483646), next_version integer NOT NULL CHECK(next_version=prior_version+1),
 reason text, configuration_version integer NOT NULL, payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object'), created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,order_id,request_id), UNIQUE(tenant_id,order_id,next_version),
 FOREIGN KEY(tenant_id,order_id) REFERENCES sales_orders(tenant_id,id), FOREIGN KEY(tenant_id,configuration_version) REFERENCES configuration_releases(tenant_id,version),
 CHECK((old_status='DRAFT' AND new_status='CONFIRMED' AND reason IS NULL) OR (old_status IN ('DRAFT','CONFIRMED') AND new_status='CANCELLED' AND reason IS NOT NULL AND length(reason) BETWEEN 1 AND 500 AND length(btrim(reason))>0 AND reason !~ '[[:cntrl:]]'))
);
ALTER TABLE order_status_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_status_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON order_status_events USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT ON order_status_events TO suite_runtime;
GRANT UPDATE(current_status,current_status_version) ON sales_orders TO suite_runtime;
CREATE FUNCTION validate_order_status_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NOT EXISTS(SELECT FROM sales_orders WHERE tenant_id=NEW.tenant_id AND id=NEW.order_id AND current_status=NEW.old_status AND current_status_version=NEW.prior_version) THEN RAISE EXCEPTION 'Invalid status predecessor' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT FROM configuration_releases WHERE tenant_id=NEW.tenant_id AND version=NEW.configuration_version AND modules @> '[{"id":"sales_orders","version":"1.0.0"}]'::jsonb) THEN RAISE EXCEPTION 'Invalid status configuration' USING ERRCODE='23514'; END IF;
 IF NEW.payload <> (jsonb_build_object('expectedStatusVersion',NEW.prior_version,'request_id',NEW.request_id::text,'command',CASE WHEN NEW.new_status='CONFIRMED' THEN 'confirm' ELSE 'cancel' END) || CASE WHEN NEW.reason IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('reason',NEW.reason) END) THEN RAISE EXCEPTION 'Invalid status payload' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER order_status_event BEFORE INSERT ON order_status_events FOR EACH ROW EXECUTE FUNCTION validate_order_status_event();
CREATE FUNCTION validate_order_status_pointer() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.current_status<>'DRAFT' OR NEW.current_status_version<>0 THEN RAISE EXCEPTION 'Invalid initial status' USING ERRCODE='23514'; END IF;
 ELSE
  IF OLD.current_status_version>=2147483647 OR NEW.current_status_version<>OLD.current_status_version+1 OR NOT EXISTS(SELECT FROM order_status_events WHERE tenant_id=OLD.tenant_id AND order_id=OLD.id AND old_status=OLD.current_status AND new_status=NEW.current_status AND prior_version=OLD.current_status_version AND next_version=NEW.current_status_version) THEN RAISE EXCEPTION 'Invalid status pointer' USING ERRCODE='23514'; END IF;
 END IF; RETURN NEW;
END $$;
CREATE TRIGGER order_status_pointer BEFORE INSERT OR UPDATE ON sales_orders FOR EACH ROW EXECUTE FUNCTION validate_order_status_pointer();
