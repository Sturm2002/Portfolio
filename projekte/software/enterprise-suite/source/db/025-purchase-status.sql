CREATE TABLE purchase_status_events (
 tenant_id uuid NOT NULL, purchase_id uuid NOT NULL, id uuid NOT NULL, request_id uuid NOT NULL,
 actor text NOT NULL CHECK(length(actor)>0), old_status text NOT NULL, new_status text NOT NULL,
 prior_version integer NOT NULL CHECK(prior_version BETWEEN 0 AND 2147483646),next_version integer NOT NULL CHECK(next_version=prior_version+1),
 reason text,configuration_version integer NOT NULL,payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object'),created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id),UNIQUE(tenant_id,purchase_id,request_id),UNIQUE(tenant_id,purchase_id,next_version),
 FOREIGN KEY(tenant_id,purchase_id) REFERENCES purchase_orders(tenant_id,id),FOREIGN KEY(tenant_id,configuration_version) REFERENCES configuration_releases(tenant_id,version),
 CHECK((old_status='DRAFT' AND new_status='CONFIRMED' AND reason IS NULL) OR (old_status IN ('DRAFT','CONFIRMED') AND new_status='CANCELLED' AND reason IS NOT NULL AND length(reason) BETWEEN 1 AND 500 AND length(btrim(reason))>0 AND reason !~ '[[:cntrl:]]'))
);
ALTER TABLE purchase_status_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_status_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON purchase_status_events USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT ON purchase_status_events TO suite_runtime;
CREATE FUNCTION validate_purchase_status() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE predecessor record; BEGIN
 SELECT new_status,next_version INTO predecessor FROM purchase_status_events WHERE tenant_id=NEW.tenant_id AND purchase_id=NEW.purchase_id ORDER BY next_version DESC LIMIT 1;
 IF NEW.old_status<>coalesce(predecessor.new_status,'DRAFT') OR NEW.prior_version<>coalesce(predecessor.next_version,0) THEN RAISE EXCEPTION 'Invalid predecessor' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT FROM configuration_releases WHERE tenant_id=NEW.tenant_id AND version=NEW.configuration_version AND modules @> '[{"id":"core","version":"1.0.0"},{"id":"legal_entities","version":"1.0.0"},{"id":"business_partners","version":"1.0.0"},{"id":"products","version":"1.0.0"},{"id":"purchasing_orders","version":"1.0.0"}]'::jsonb) THEN RAISE EXCEPTION 'Invalid configuration' USING ERRCODE='23514'; END IF;
 IF NEW.payload<>(jsonb_build_object('expectedStatusVersion',NEW.prior_version,'request_id',NEW.request_id::text,'command',CASE WHEN NEW.new_status='CONFIRMED' THEN 'confirm' ELSE 'cancel' END)||CASE WHEN NEW.reason IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('reason',NEW.reason) END) THEN RAISE EXCEPTION 'Invalid payload' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER purchase_status BEFORE INSERT ON purchase_status_events FOR EACH ROW EXECUTE FUNCTION validate_purchase_status();
