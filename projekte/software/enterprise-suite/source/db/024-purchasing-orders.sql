CREATE TABLE purchase_orders (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL,
 purchase_number text COLLATE "C" NOT NULL CHECK(purchase_number ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$'),
 request_id uuid NOT NULL, payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object'),
 legal_entity_id uuid NOT NULL, supplier_id uuid NOT NULL,
 buyer_snapshot jsonb NOT NULL CHECK(jsonb_typeof(buyer_snapshot)='object'),
 supplier_snapshot jsonb NOT NULL CHECK(jsonb_typeof(supplier_snapshot)='object'),
 currency text NOT NULL CHECK(currency IN ('EUR','USD')),
 total_net numeric NOT NULL CHECK(total_net>=0 AND total_net<50000000000000000000 AND scale(total_net)<=2),
 calculation_version text NOT NULL CHECK(calculation_version='line-half-up-v1'),
 configuration_version integer NOT NULL CHECK(configuration_version>0),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,purchase_number), UNIQUE(tenant_id,request_id), UNIQUE(tenant_id,id,configuration_version),
 FOREIGN KEY(tenant_id,legal_entity_id) REFERENCES legal_entities(tenant_id,id),
 FOREIGN KEY(tenant_id,supplier_id) REFERENCES business_partners(tenant_id,id),
 FOREIGN KEY(tenant_id,configuration_version) REFERENCES configuration_releases(tenant_id,version)
);
CREATE FUNCTION validate_purchase_order_release() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NOT EXISTS(SELECT FROM configuration_releases WHERE tenant_id=NEW.tenant_id AND version=NEW.configuration_version AND modules @> '[{"id":"core","version":"1.0.0"},{"id":"legal_entities","version":"1.0.0"},{"id":"business_partners","version":"1.0.0"},{"id":"products","version":"1.0.0"},{"id":"purchasing_orders","version":"1.0.0"}]'::jsonb) THEN RAISE EXCEPTION 'Quote requires enabled published release' USING ERRCODE='23514'; END IF; RETURN NEW;
END $$;
CREATE TRIGGER purchase_order_release BEFORE INSERT ON purchase_orders FOR EACH ROW EXECUTE FUNCTION validate_purchase_order_release();
CREATE TABLE purchase_order_lines (
 tenant_id uuid NOT NULL, purchase_id uuid NOT NULL, position integer NOT NULL CHECK(position BETWEEN 1 AND 50), product_id uuid NOT NULL,
 product_snapshot jsonb NOT NULL CHECK(jsonb_typeof(product_snapshot)='object'),
 quantity numeric NOT NULL CHECK(quantity>0 AND quantity<1000000000 AND scale(quantity)<=6),
 unit_price numeric NOT NULL CHECK(unit_price>=0 AND unit_price<1000000000 AND scale(unit_price)<=4),
 line_total numeric NOT NULL CHECK(line_total=round(quantity*unit_price,2) AND line_total>=0 AND scale(line_total)<=2),
 PRIMARY KEY(tenant_id,purchase_id,position), FOREIGN KEY(tenant_id,purchase_id) REFERENCES purchase_orders(tenant_id,id), FOREIGN KEY(tenant_id,product_id) REFERENCES products(tenant_id,id)
);
CREATE TABLE purchase_order_audit (
 tenant_id uuid NOT NULL, id uuid NOT NULL, actor text NOT NULL CHECK(length(actor)>0), action text NOT NULL CHECK(action='purchase_order.created'),resource_id uuid NOT NULL,configuration_version integer NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id),UNIQUE(tenant_id,resource_id),FOREIGN KEY(tenant_id,resource_id,configuration_version) REFERENCES purchase_orders(tenant_id,id,configuration_version),FOREIGN KEY(tenant_id,configuration_version) REFERENCES configuration_releases(tenant_id,version)
);
ALTER TABLE purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_orders FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON purchase_orders USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
ALTER TABLE purchase_order_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_order_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON purchase_order_lines USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
ALTER TABLE purchase_order_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_order_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON purchase_order_audit USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT ON purchase_orders,purchase_order_lines,purchase_order_audit TO suite_runtime;