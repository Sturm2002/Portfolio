import {configurationValue,requireTestDatabase} from '../src/config.js';
export const adminUrl=requireTestDatabase(await configurationValue('TEST_ADMIN_DATABASE_URL'));
export const runtimeUrl=requireTestDatabase(await configurationValue('TEST_DATABASE_URL'));
