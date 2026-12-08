-- Immutable v1 remains in purchase_orders / purchase_order_lines. No historical edit events.
CREATE TABLE purchase_content_revisions (
 tenant_id uuid NOT NULL,purchase_id uuid NOT NULL,version integer NOT NULL CHECK(version BETWEEN 2 AND 2147483647),
 id uuid NOT NULL,request_id uuid NOT NULL,payload jsonb NOT NULL,snapshot jsonb NOT NULL CHECK(jsonb_typeof(snapshot)='object'),
 actor text NOT NULL CHECK(length(actor)>0),configuration_version integer NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,purchase_id,version),UNIQUE(tenant_id,id),UNIQUE(tenant_id,purchase_id,request_id),
 UNIQUE(tenant_id,purchase_id,version,configuration_version),
 FOREIGN KEY(tenant_id,purchase_id) REFERENCES purchase_orders(tenant_id,id),
 FOREIGN KEY(tenant_id,configuration_version) REFERENCES configuration_releases(tenant_id,version)
);
CREATE TABLE purchase_content_audit (
 tenant_id uuid NOT NULL,id uuid NOT NULL,purchase_id uuid NOT NULL,version integer NOT NULL,
 configuration_version integer NOT NULL,actor text NOT NULL CHECK(length(actor)>0),created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id),UNIQUE(tenant_id,purchase_id,version),
 FOREIGN KEY(tenant_id,purchase_id,version,configuration_version) REFERENCES purchase_content_revisions(tenant_id,purchase_id,version,configuration_version)
);
ALTER TABLE purchase_content_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_content_revisions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON purchase_content_revisions USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
ALTER TABLE purchase_content_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_content_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON purchase_content_audit USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT ON purchase_content_revisions,purchase_content_audit TO suite_runtime;
CREATE FUNCTION validate_purchase_content_revision() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text,7312402));
 IF coalesce((SELECT new_status FROM purchase_status_events WHERE tenant_id=NEW.tenant_id AND purchase_id=NEW.purchase_id ORDER BY next_version DESC LIMIT 1),'DRAFT')<>'DRAFT' THEN RAISE EXCEPTION 'Draft required' USING ERRCODE='23514'; END IF;
 IF NEW.version<>coalesce((SELECT max(version) FROM purchase_content_revisions WHERE tenant_id=NEW.tenant_id AND purchase_id=NEW.purchase_id),1)+1 THEN RAISE EXCEPTION 'Content predecessor required' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT FROM configuration_releases WHERE tenant_id=NEW.tenant_id AND version=NEW.configuration_version AND modules @> '[{"id":"purchasing_orders","version":"1.0.0"}]'::jsonb) THEN RAISE EXCEPTION 'Purchase edit release required' USING ERRCODE='23514'; END IF;
 IF jsonb_array_length(NEW.snapshot->'lines') NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'Bounded lines required' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER purchase_content_revision BEFORE INSERT ON purchase_content_revisions FOR EACH ROW EXECUTE FUNCTION validate_purchase_content_revision();
CREATE VIEW purchase_current_orders WITH (security_invoker=true) AS
 SELECT o.*,coalesce(r.version,1) AS content_version,coalesce((r.snapshot->>'total_net')::numeric,o.total_net) AS current_total_net
 FROM purchase_orders o LEFT JOIN LATERAL(SELECT version,snapshot FROM purchase_content_revisions WHERE tenant_id=o.tenant_id AND purchase_id=o.id ORDER BY version DESC LIMIT 1)r ON true;
CREATE VIEW purchase_current_lines WITH (security_invoker=true) AS
 SELECT o.tenant_id,o.id AS purchase_id,l.position,l.product_id,l.product_snapshot,l.quantity,l.unit_price,l.line_total
 FROM purchase_current_orders o JOIN purchase_order_lines l ON l.tenant_id=o.tenant_id AND l.purchase_id=o.id WHERE o.content_version=1
 UNION ALL
 SELECT r.tenant_id,r.purchase_id,l.position,l.product_id,l.product_snapshot,l.quantity,l.unit_price,l.line_total
 FROM purchase_content_revisions r JOIN purchase_current_orders o ON o.tenant_id=r.tenant_id AND o.id=r.purchase_id AND o.content_version=r.version
 CROSS JOIN LATERAL jsonb_to_recordset(r.snapshot->'lines') AS l(position integer,product_id uuid,product_snapshot jsonb,quantity numeric,unit_price numeric,line_total numeric);
GRANT SELECT ON purchase_current_orders,purchase_current_lines TO suite_runtime;
-- Stable immutable receipt/service source identity; legacy content is provably original v1.
CREATE TABLE purchase_confirmed_lines (
 tenant_id uuid NOT NULL,purchase_id uuid NOT NULL,position integer NOT NULL CHECK(position BETWEEN 1 AND 50),content_version integer NOT NULL CHECK(content_version>0),
 product_id uuid NOT NULL,product_snapshot jsonb NOT NULL CHECK(jsonb_typeof(product_snapshot)='object'),
 quantity numeric NOT NULL CHECK(quantity>0 AND quantity<1000000000 AND scale(quantity)<=6),
 unit_price numeric NOT NULL CHECK(unit_price>=0 AND unit_price<1000000000 AND scale(unit_price)<=4),
 line_total numeric NOT NULL CHECK(line_total=round(quantity*unit_price,2) AND line_total>=0 AND scale(line_total)<=2),
 PRIMARY KEY(tenant_id,purchase_id,position),FOREIGN KEY(tenant_id,purchase_id) REFERENCES purchase_orders(tenant_id,id),
 FOREIGN KEY(tenant_id,product_id) REFERENCES products(tenant_id,id)
);
INSERT INTO purchase_confirmed_lines SELECT l.tenant_id,l.purchase_id,l.position,1,l.product_id,l.product_snapshot,l.quantity,l.unit_price,l.line_total FROM purchase_order_lines l WHERE EXISTS(SELECT FROM purchase_status_events s WHERE s.tenant_id=l.tenant_id AND s.purchase_id=l.purchase_id AND s.new_status='CONFIRMED');
ALTER TABLE purchase_confirmed_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_confirmed_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON purchase_confirmed_lines USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT ON purchase_confirmed_lines TO suite_runtime;
DO $$ DECLARE n text; BEGIN SELECT conname INTO n FROM pg_constraint WHERE conrelid='purchase_receipt_events'::regclass AND confrelid='purchase_order_lines'::regclass AND contype='f'; EXECUTE format('ALTER TABLE purchase_receipt_events DROP CONSTRAINT %I',n); END $$;
ALTER TABLE purchase_receipt_events ADD FOREIGN KEY(tenant_id,purchase_id,line_position) REFERENCES purchase_confirmed_lines(tenant_id,purchase_id,position);
DO $$ DECLARE n text; BEGIN SELECT conname INTO n FROM pg_constraint WHERE conrelid='purchase_service_events'::regclass AND confrelid='purchase_order_lines'::regclass AND contype='f'; EXECUTE format('ALTER TABLE purchase_service_events DROP CONSTRAINT %I',n); END $$;
ALTER TABLE purchase_service_events ADD FOREIGN KEY(tenant_id,purchase_id,line_position) REFERENCES purchase_confirmed_lines(tenant_id,purchase_id,position);
ALTER TABLE purchase_status_events ADD COLUMN content_version integer CHECK(content_version>0);
CREATE OR REPLACE FUNCTION validate_purchase_status() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE predecessor record; version_now integer; expected jsonb; BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text,7312402));
 SELECT new_status,next_version INTO predecessor FROM purchase_status_events WHERE tenant_id=NEW.tenant_id AND purchase_id=NEW.purchase_id ORDER BY next_version DESC LIMIT 1;
 IF NEW.old_status<>coalesce(predecessor.new_status,'DRAFT') OR NEW.prior_version<>coalesce(predecessor.next_version,0) THEN RAISE EXCEPTION 'Invalid predecessor' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT FROM configuration_releases WHERE tenant_id=NEW.tenant_id AND version=NEW.configuration_version AND modules @> '[{"id":"core","version":"1.0.0"},{"id":"legal_entities","version":"1.0.0"},{"id":"business_partners","version":"1.0.0"},{"id":"products","version":"1.0.0"},{"id":"purchasing_orders","version":"1.0.0"}]'::jsonb) THEN RAISE EXCEPTION 'Invalid configuration' USING ERRCODE='23514'; END IF;
 version_now:=coalesce((SELECT max(version) FROM purchase_content_revisions WHERE tenant_id=NEW.tenant_id AND purchase_id=NEW.purchase_id),1);
 expected:=jsonb_build_object('expectedStatusVersion',NEW.prior_version,'request_id',NEW.request_id::text,'command',CASE WHEN NEW.new_status='CONFIRMED' THEN 'confirm' ELSE 'cancel' END)||CASE WHEN NEW.reason IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('reason',NEW.reason) END;
 IF NEW.new_status='CONFIRMED' THEN
  IF NEW.payload ? 'expectedContentVersion' THEN expected:=expected||jsonb_build_object('expectedContentVersion',version_now); END IF;
  NEW.content_version:=version_now;
 ELSE NEW.content_version:=NULL; END IF;
 IF NEW.payload<>expected THEN RAISE EXCEPTION 'Invalid payload' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE FUNCTION materialize_purchase_confirmation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.new_status='CONFIRMED' THEN INSERT INTO purchase_confirmed_lines SELECT tenant_id,purchase_id,position,NEW.content_version,product_id,product_snapshot,quantity,unit_price,line_total FROM purchase_current_lines WHERE tenant_id=NEW.tenant_id AND purchase_id=NEW.purchase_id; END IF; RETURN NEW;
END $$;
CREATE TRIGGER purchase_confirmation AFTER INSERT ON purchase_status_events FOR EACH ROW EXECUTE FUNCTION materialize_purchase_confirmation();
CREATE FUNCTION guard_purchase_confirmed_line() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NOT EXISTS(SELECT FROM purchase_status_events WHERE tenant_id=NEW.tenant_id AND purchase_id=NEW.purchase_id AND new_status='CONFIRMED' AND content_version=NEW.content_version) OR NOT EXISTS(SELECT FROM purchase_current_lines l WHERE l.tenant_id=NEW.tenant_id AND l.purchase_id=NEW.purchase_id AND l.position=NEW.position AND l.product_id=NEW.product_id AND l.product_snapshot=NEW.product_snapshot AND l.quantity=NEW.quantity AND l.unit_price=NEW.unit_price AND l.line_total=NEW.line_total) THEN RAISE EXCEPTION 'Exact confirmation source required' USING ERRCODE='23514'; END IF; RETURN NEW;
END $$;
CREATE TRIGGER purchase_confirmed_line BEFORE INSERT ON purchase_confirmed_lines FOR EACH ROW EXECUTE FUNCTION guard_purchase_confirmed_line();
-- Existing guarded evidence functions retain every invariant, using the immutable confirmed source.
DO $$ DECLARE n text; definition text; BEGIN
 FOREACH n IN ARRAY ARRAY['validate_purchase_receipt','validate_purchase_service'] LOOP
  SELECT pg_get_functiondef(p.oid) INTO definition FROM pg_proc p JOIN pg_namespace ns ON ns.oid=p.pronamespace WHERE ns.nspname='public' AND p.proname=n;
  EXECUTE replace(definition,'FROM purchase_order_lines WHERE','FROM purchase_confirmed_lines WHERE');
 END LOOP;
END $$;
