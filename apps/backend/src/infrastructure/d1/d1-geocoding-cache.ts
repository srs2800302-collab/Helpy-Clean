import type { GeocodingCachePort } from '../../application/geocoding.js';
import type { Database } from './d1-atomic-repository.js';
import { assertD1Row } from './d1-limits.js';
import { pack, unpack } from './d1-codec.js';

export class D1GeocodingCache implements GeocodingCachePort {
  constructor(private readonly db: Database) {}
  async read(key: string, now: number): Promise<string | null> {
    const result = await this.db.batch([this.db.prepare('SELECT value_payload FROM infrastructure_settings WHERE setting_key=?').bind(`geocoding:${key}`)]);
    if (result.length !== 1 || !result[0]!.success || result[0]!.results.length > 1) throw new Error('Geocoding cache unavailable');
    const row = result[0]!.results[0]; if (!row) return null;
    const value = unpack<{ publicAddress: string; expiresAt: number }>(row.value_payload);
    // The adapter stores a versioned serialized result, not one address field.
    if (!value || typeof value.publicAddress !== 'string' || !value.publicAddress.trim() || value.publicAddress.length > 4096 || !Number.isSafeInteger(value.expiresAt)) throw new Error('Geocoding cache unavailable');
    return value.expiresAt > now ? value.publicAddress : null;
  }
  async store(key: string, publicAddress: string, expiresAt: number): Promise<void> {
    const row = { setting_key: `geocoding:${key}`, value_payload: pack({ publicAddress, expiresAt }), revision: 1 }; assertD1Row(row);
    const result = await this.db.batch([this.db.prepare('INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES(?,?,?) ON CONFLICT(setting_key) DO UPDATE SET value_payload=excluded.value_payload,revision=infrastructure_settings.revision+1').bind(row.setting_key, row.value_payload, row.revision)]);
    if (result.length !== 1 || !result[0]!.success) throw new Error('Geocoding cache unavailable');
  }
}
