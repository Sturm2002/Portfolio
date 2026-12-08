CREATE TABLE sales_orders (
 tenant_id uuid NOT NULL, id uuid NOT NULL, order_number text NOT NULL CHECK(order_number ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$'),
 status text NOT NULL DEFAULT 'DRAFT' CHECK(status='DRAFT'), source_quote_id uuid NOT NULL, source_quote_version integer NOT NULL, source_release_id uuid NOT NULL,
 snapshot jsonb NOT NULL CHECK(jsonb_typeof(snapshot)='object'), configuration_version integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,order_number), UNIQUE(tenant_id,source_quote_id), UNIQUE(tenant_id,id,configuration_version),
 FOREIGN KEY(tenant_id,source_quote_id,source_release_id,source_quote_version) REFERENCES quote_releases(tenant_id,quote_id,id,content_version),
 FOREIGN KEY(tenant_id,configuration_version) REFERENCES configuration_releases(tenant_id,version)
);
CREATE TABLE sales_order_lines (
 tenant_id uuid NOT NULL, order_id uuid NOT NULL, position integer NOT NULL CHECK(position BETWEEN 1 AND 50), product_id uuid NOT NULL, product_snapshot jsonb NOT NULL,
 quantity numeric NOT NULL CHECK(quantity>0 AND quantity<=999999999.999999 AND scale(quantity)<=6),
 unit_price numeric NOT NULL CHECK(unit_price>=0 AND unit_price<=999999999.9999 AND scale(unit_price)<=4),
 line_total numeric NOT NULL CHECK(line_total>=0 AND scale(line_total)<=2 AND line_total=round(quantity*unit_price,2)),
 PRIMARY KEY(tenant_id,order_id,position), FOREIGN KEY(tenant_id,order_id) REFERENCES sales_orders(tenant_id,id), FOREIGN KEY(tenant_id,product_id) REFERENCES products(tenant_id,id)
);
CREATE TABLE sales_order_audit (
 tenant_id uuid NOT NULL,id uuid NOT NULL,actor text NOT NULL CHECK(length(actor)>0),action text NOT NULL CHECK(action='sales_order.created'),resource_id uuid NOT NULL,configuration_version integer NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id),UNIQUE(tenant_id,resource_id),FOREIGN KEY(tenant_id,resource_id,configuration_version) REFERENCES sales_orders(tenant_id,id,configuration_version)
);
DO $$ DECLARE t text; BEGIN FOREACH t IN ARRAY ARRAY['sales_orders','sales_order_lines','sales_order_audit'] LOOP
 EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
 EXECUTE format('CREATE POLICY tenant_isolation ON %I USING(tenant_id=nullif(current_setting(''app.tenant_id'',true),'''')::uuid) WITH CHECK(tenant_id=nullif(current_setting(''app.tenant_id'',true),'''')::uuid)',t);
 EXECUTE format('GRANT SELECT,INSERT ON %I TO suite_runtime',t);
END LOOP; END $$;
CREATE FUNCTION validate_order_source() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NOT EXISTS(SELECT FROM quote_releases WHERE tenant_id=NEW.tenant_id AND quote_id=NEW.source_quote_id AND id=NEW.source_release_id AND content_version=NEW.source_quote_version AND snapshot=NEW.snapshot) THEN RAISE EXCEPTION 'Invalid order snapshot' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT FROM configuration_releases WHERE tenant_id=NEW.tenant_id AND version=NEW.configuration_version AND modules @> '[{"id":"sales_orders","version":"1.0.0"}]'::jsonb) THEN RAISE EXCEPTION 'Invalid order configuration' USING ERRCODE='23514'; END IF; RETURN NEW;
END $$;
CREATE TRIGGER order_source BEFORE INSERT ON sales_orders FOR EACH ROW EXECUTE FUNCTION validate_order_source();
