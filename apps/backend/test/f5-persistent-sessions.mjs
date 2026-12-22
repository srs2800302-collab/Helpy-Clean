import { pack, unpack } from '../dist/infrastructure/d1/d1-codec.js';
import { assertD1Row } from '../dist/infrastructure/d1/d1-limits.js';

// Controlled Client/Master fixtures only; this is not production authentication
// or persistence of administrative credentials/admissions.
export class PersistentFixtureSessions {
  constructor(db, namespace, lifetimeSeconds) {
    if (typeof namespace !== 'string' || !/^[a-z0-9-]{1,64}$/.test(namespace) || lifetimeSeconds !== null && (!Number.isSafeInteger(lifetimeSeconds) || lifetimeSeconds <= 0)) throw new Error('Invalid fixture session configuration');
    this.db = db; this.namespace = namespace; this.lifetimeSeconds = lifetimeSeconds;
  }
  key(hash) {
    if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid fixture session identity');
    return `fixture-session:${this.namespace}:${hash}`;
  }
  checked(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 8 ||
        value.version !== 1 || value.namespace !== this.namespace || value.lifetimeSeconds !== this.lifetimeSeconds && !(this.lifetimeSeconds === null && value.lifetimeSeconds === 3600) ||
        typeof value.userId !== 'string' || !value.userId.trim() || value.userId.length > 256 ||
        !['client', 'master'].includes(value.role) || typeof value.active !== 'boolean' ||
        !Number.isSafeInteger(value.issuedAt) || value.issuedAt < 0 ||
        (value.lifetimeSeconds === null ? value.expiresAt !== null : !Number.isSafeInteger(value.expiresAt) ||
        value.expiresAt <= value.issuedAt || value.expiresAt - value.issuedAt !== value.lifetimeSeconds)) throw new Error('Fixture session storage unavailable');
    return value;
  }
  async execute(statement) {
    try {
      const result = await this.db.batch([statement]);
      if (result.length !== 1 || !result[0].success || !Array.isArray(result[0].results)) throw new Error();
      return result[0].results;
    } catch { throw new Error('Fixture session storage unavailable'); }
  }
  async read(hash) {
    const result = await this.execute(this.db.prepare('SELECT value_payload,revision FROM infrastructure_settings WHERE setting_key=?').bind(this.key(hash)));
    if (result.length > 1) throw new Error('Fixture session storage unavailable');
    const row = result[0];
    if (!row) return null;
    if (!Number.isSafeInteger(row.revision) || row.revision < 1 || typeof row.value_payload !== 'string' || row.value_payload.length > 4096) throw new Error('Fixture session storage unavailable');
    return this.checked(unpack(row.value_payload));
  }
  async create(hash, session) {
    const value = this.checked({ version: 1, namespace: this.namespace, lifetimeSeconds: this.lifetimeSeconds,
      userId: session.userId, role: session.role, active: true, issuedAt: session.issuedAt, expiresAt: session.expiresAt });
    const key = this.key(hash), payload = pack(value); assertD1Row({ setting_key: key, value_payload: payload, revision: 1 });
    const result = await this.execute(this.db.prepare('INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES(?,?,1) ON CONFLICT(setting_key) DO NOTHING RETURNING setting_key').bind(key, payload));
    if (result.length !== 1 || result[0].setting_key !== key) throw new Error('Fixture session storage unavailable');
  }
  async revoke(hash) {
    const value = await this.read(hash);
    if (!value) return false;
    const key = this.key(hash), payload = pack({ ...value, active: false });
    const result = await this.execute(this.db.prepare('UPDATE infrastructure_settings SET value_payload=?,revision=revision+1 WHERE setting_key=? RETURNING setting_key').bind(payload, key));
    if (result.length !== 1 || result[0].setting_key !== key) throw new Error('Fixture session storage unavailable');
    return true;
  }
}
