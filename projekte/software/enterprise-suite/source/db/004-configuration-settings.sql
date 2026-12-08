ALTER TABLE configuration_releases ADD COLUMN settings jsonb NOT NULL DEFAULT '{"language":"de","timezone":"Europe/Berlin","currency":"EUR"}' CHECK(jsonb_typeof(settings)='object');
