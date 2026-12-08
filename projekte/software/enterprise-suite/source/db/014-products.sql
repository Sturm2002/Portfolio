CREATE TABLE products (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL,
 product_number text COLLATE "C" NOT NULL CHECK(product_number ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$'),
 name text NOT NULL CHECK(char_length(name) BETWEEN 1 AND 200 AND name=btrim(name) AND name !~ '[[:cntrl:]]'),
 kind text NOT NULL CHECK(kind IN ('goods','service')),
 base_unit text NOT NULL CHECK(base_unit IN ('EA','HUR','DAY')),
 CHECK(kind='service' OR base_unit='EA'),
 configuration_version integer NOT NULL CHECK(configuration_version>0),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,product_number), UNIQUE(tenant_id,id,configuration_version),
 FOREIGN KEY(tenant_id,configuration_version) REFERENCES configuration_releases(tenant_id,version)
);
CREATE FUNCTION validate_product_release() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS (SELECT FROM configuration_releases WHERE tenant_id=NEW.tenant_id AND version=NEW.configuration_version AND modules @> '[{"id":"products","version":"1.0.0"},{"id":"core","version":"1.0.0"}]'::jsonb) THEN
 RAISE EXCEPTION 'Product requires enabled published release' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER product_release BEFORE INSERT ON products FOR EACH ROW EXECUTE FUNCTION validate_product_release();
CREATE TABLE product_audit (
 tenant_id uuid NOT NULL, id uuid NOT NULL, actor text NOT NULL CHECK(length(actor)>0),
 action text NOT NULL CHECK(action='product.created'), resource_id uuid NOT NULL,
 configuration_version integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,resource_id),
 FOREIGN KEY(tenant_id,resource_id,configuration_version) REFERENCES products(tenant_id,id,configuration_version),
 FOREIGN KEY(tenant_id,configuration_version) REFERENCES configuration_releases(tenant_id,version)
);
ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE products FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON products USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
ALTER TABLE product_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON product_audit USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT ON products,product_audit TO suite_runtime;