-- No historical configuration is inferred, even if a tenant currently has a head.
ALTER TABLE legal_entities
 ADD COLUMN configuration_source text NOT NULL DEFAULT 'legacy_unknown',
 ADD COLUMN configuration_version integer,
 ADD COLUMN configuration_default text;
ALTER TABLE audit_events
 ADD COLUMN configuration_source text NOT NULL DEFAULT 'legacy_unknown',
 ADD COLUMN configuration_version integer,
 ADD COLUMN configuration_default text;
ALTER TABLE legal_entities ALTER COLUMN configuration_source DROP DEFAULT;
ALTER TABLE audit_events ALTER COLUMN configuration_source DROP DEFAULT;
ALTER TABLE legal_entities ADD CONSTRAINT legal_entity_provenance CHECK (
 (configuration_source='legacy_unknown' AND configuration_version IS NULL AND configuration_default IS NULL) OR
 (configuration_source='legacy_default' AND configuration_version IS NULL AND configuration_default IS NOT NULL AND configuration_default='core+legal_entities@1.0.0') OR
 (configuration_source='published' AND configuration_version IS NOT NULL AND configuration_version>0 AND configuration_default IS NULL)
), ADD FOREIGN KEY (tenant_id,configuration_version) REFERENCES configuration_releases(tenant_id,version);
ALTER TABLE audit_events ADD CONSTRAINT audit_provenance CHECK (
 (configuration_source='legacy_unknown' AND configuration_version IS NULL AND configuration_default IS NULL) OR
 (configuration_source='legacy_default' AND configuration_version IS NULL AND configuration_default IS NOT NULL AND configuration_default='core+legal_entities@1.0.0') OR
 (configuration_source='published' AND configuration_version IS NOT NULL AND configuration_version>0 AND configuration_default IS NULL)
), ADD FOREIGN KEY (tenant_id,configuration_version) REFERENCES configuration_releases(tenant_id,version);
