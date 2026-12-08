CREATE TABLE sales_quotes (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL,
 quote_number text COLLATE "C" NOT NULL CHECK(quote_number ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$'),
 status text NOT NULL DEFAULT 'DRAFT' CHECK(status='DRAFT'),
 legal_entity_id uuid NOT NULL, customer_id uuid NOT NULL,
 issuer_snapshot jsonb NOT NULL CHECK(jsonb_typeof(issuer_snapshot)='object'),
 customer_snapshot jsonb NOT NULL CHECK(jsonb_typeof(customer_snapshot)='object'),
 currency text NOT NULL CHECK(currency IN ('EUR','USD')),
 total_net numeric NOT NULL CHECK(total_net>=0 AND total_net<50000000000000000000 AND scale(total_net)<=2),
 calculation_version text NOT NULL CHECK(calculation_version='line-half-up-v1'),
 configuration_version integer NOT NULL CHECK(configuration_version>0),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,quote_number), UNIQUE(tenant_id,id,configuration_version),
 FOREIGN KEY(tenant_id,legal_entity_id) REFERENCES legal_entities(tenant_id,id),
 FOREIGN KEY(tenant_id,customer_id) REFERENCES business_partners(tenant_id,id),
 FOREIGN KEY(tenant_id,configuration_version) REFERENCES configuration_releases(tenant_id,version)
);
CREATE FUNCTION validate_sales_quote_release() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NOT EXISTS(SELECT FROM configuration_releases WHERE tenant_id=NEW.tenant_id AND version=NEW.configuration_version AND modules @> '[{"id":"core","version":"1.0.0"},{"id":"legal_entities","version":"1.0.0"},{"id":"business_partners","version":"1.0.0"},{"id":"products","version":"1.0.0"},{"id":"sales_quotes","version":"1.0.0"}]'::jsonb) THEN RAISE EXCEPTION 'Quote requires enabled published release' USING ERRCODE='23514'; END IF; RETURN NEW;
END $$;
CREATE TRIGGER sales_quote_release BEFORE INSERT ON sales_quotes FOR EACH ROW EXECUTE FUNCTION validate_sales_quote_release();
CREATE TABLE sales_quote_lines (
 tenant_id uuid NOT NULL, quote_id uuid NOT NULL, position integer NOT NULL CHECK(position BETWEEN 1 AND 50), product_id uuid NOT NULL,
 product_snapshot jsonb NOT NULL CHECK(jsonb_typeof(product_snapshot)='object'),
 quantity numeric NOT NULL CHECK(quantity>0 AND quantity<1000000000 AND scale(quantity)<=6),
 unit_price numeric NOT NULL CHECK(unit_price>=0 AND unit_price<1000000000 AND scale(unit_price)<=4),
 line_total numeric NOT NULL CHECK(line_total=round(quantity*unit_price,2) AND line_total>=0 AND scale(line_total)<=2),
 PRIMARY KEY(tenant_id,quote_id,position), FOREIGN KEY(tenant_id,quote_id) REFERENCES sales_quotes(tenant_id,id), FOREIGN KEY(tenant_id,product_id) REFERENCES products(tenant_id,id)
);
CREATE TABLE sales_quote_audit (
 tenant_id uuid NOT NULL, id uuid NOT NULL, actor text NOT NULL CHECK(length(actor)>0), action text NOT NULL CHECK(action='sales_quote.created'),resource_id uuid NOT NULL,configuration_version integer NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id),UNIQUE(tenant_id,resource_id),FOREIGN KEY(tenant_id,resource_id,configuration_version) REFERENCES sales_quotes(tenant_id,id,configuration_version),FOREIGN KEY(tenant_id,configuration_version) REFERENCES configuration_releases(tenant_id,version)
);
ALTER TABLE sales_quotes ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_quotes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales_quotes USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
ALTER TABLE sales_quote_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_quote_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales_quote_lines USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
ALTER TABLE sales_quote_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_quote_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales_quote_audit USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT ON sales_quotes,sales_quote_lines,sales_quote_audit TO suite_runtime;
