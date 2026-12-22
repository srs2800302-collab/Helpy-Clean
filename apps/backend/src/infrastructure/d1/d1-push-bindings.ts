import type { PushBinding, PushBindings } from '../../application/ports.js';
import type { Database } from './d1-atomic-repository.js';
import type { D1Value } from './d1-limits.js';
import type { Row } from './d1-projection.js';
import {pushDigest} from '../push-identity.js';
import {D1AtomicRepository,writeFence} from './d1-atomic-repository.js';
import {requestFence} from '../request-execution-context.js';

const encode = (s: string) => new TextEncoder().encode(s);

export class D1PushBindings implements PushBindings {
  private readonly key: Promise<CryptoKey>;
  private readonly repository:D1AtomicRepository;

  constructor(private readonly db: Database, private readonly provider: string, key: string) {
    if (!/^[a-fA-F0-9]{64}$/.test(key)) throw new Error('Invalid device credential key');
    this.key = crypto.subtle.importKey('raw', Uint8Array.from(key.match(/../g)!, x => Number.parseInt(x, 16)), 'AES-GCM', false, ['encrypt', 'decrypt']);
    this.repository=new D1AtomicRepository(db);
  }

  private async run(sql: string, ...args: D1Value[]) {
    const rows = await this.db.batch([this.db.prepare(sql).bind(this.provider, ...args)]);
    if (rows.length !== 1 || !rows[0]?.success) throw new Error('Push binding unavailable');
    return rows[0].results;
  }

  async set(binding: PushBinding): Promise<string|null> {
    const {admission}=await this.repository.admittedVersion();
    const { device, id, userId, role, boundary, token, session } = binding;
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const aad = encode(JSON.stringify([this.provider, device, id, userId, role, boundary]));
    const sealed = new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv:nonce,additionalData:aad}, await this.key, encode(JSON.stringify([token, session]))));
    const tokenDigest = await pushDigest(token);
    const sessionDigest = await pushDigest(session);
    const guard=writeFence(admission,await requestFence());
    const eligible=`${guard.sql}
      AND EXISTS(SELECT 1 FROM users WHERE user_id=? AND ((?='client' AND client_active=1) OR (?='master' AND master_active=1)))
      AND NOT EXISTS(SELECT 1 FROM push_unbound_sessions WHERE provider=? AND device=? AND session_digest=?)
      AND NOT EXISTS(SELECT 1 FROM push_invalid_tokens WHERE provider=? AND token_digest=?)
      AND NOT EXISTS(SELECT 1 FROM push_bindings WHERE provider=? AND token_digest=? AND device<>?)
      AND (SELECT COUNT(*) FROM push_bindings WHERE provider=? AND user_id=? AND role=? AND device<>?)<8`;
    const eligibleArgs=[...guard.args,userId,role,role,this.provider,device,sessionDigest,this.provider,tokenDigest,
      this.provider,tokenDigest,device,this.provider,userId,role,device];
    let rows = await this.run(`INSERT INTO push_bindings(provider, device, binding_id, user_id, role, boundary, token_digest, session_digest, sealed)
      SELECT ?,?,?,?,?,?,?,?,? WHERE ${eligible}
      ON CONFLICT(provider, device) DO UPDATE SET binding_id=excluded.binding_id,boundary=excluded.boundary,sealed=excluded.sealed,
        user_id=excluded.user_id, role=excluded.role, token_digest=excluded.token_digest, session_digest=excluded.session_digest
      WHERE push_bindings.user_id<>excluded.user_id OR push_bindings.role<>excluded.role OR push_bindings.token_digest<>excluded.token_digest OR push_bindings.session_digest<>excluded.session_digest
      RETURNING binding_id`,device,id,userId,role,boundary,tokenDigest,sessionDigest,
        `${btoa(String.fromCharCode(...nonce))}.${btoa(String.fromCharCode(...sealed))}`,...eligibleArgs);
    // An unchanged registration is a read-only acknowledgement under the same
    // admission, identity and retirement fences. A concurrent change fails closed.
    if(!rows.length)rows=await this.run(`SELECT binding_id FROM push_bindings WHERE provider=? AND device=? AND user_id=? AND role=?
      AND token_digest=? AND session_digest=? AND ${eligible}`,device,userId,role,tokenDigest,sessionDigest,...eligibleArgs);
    if(!rows.length)return null;
    if(rows.length!==1||typeof rows[0]!.binding_id!=='string')throw new Error('Invalid binding acknowledgement');
    return rows[0]!.binding_id;
  }

  async remove(id: string): Promise<void> {
    const {admission}=await this.repository.admittedVersion();
    const guard=writeFence(admission,await requestFence());
    const results=await this.db.batch([
      this.db.prepare(`INSERT OR IGNORE INTO push_invalid_tokens(provider,token_digest) SELECT provider,token_digest FROM push_bindings WHERE provider=? AND binding_id=? AND ${guard.sql}`).bind(this.provider,id,...guard.args),
      this.db.prepare(`DELETE FROM push_bindings WHERE provider=? AND binding_id=? AND ${guard.sql}`).bind(this.provider,id,...guard.args),
      this.db.prepare(`SELECT 1 AS allowed WHERE ${guard.sql}`).bind(...guard.args),
    ]);
    if(results.length!==3||results.some(value=>!value.success)||results[2]!.results[0]?.allowed!==1)throw new Error('Push token retirement unavailable');
  }

  async unbind(device: string, userId: string, role: PushBinding['role'], session: string): Promise<void> {
    const {admission}=await this.repository.admittedVersion();
    const digest=await pushDigest(session);
    const guard=writeFence(admission,await requestFence());
    const results=await this.db.batch([
      this.db.prepare(`INSERT OR IGNORE INTO push_unbound_sessions(provider,device,session_digest) SELECT ?,?,? WHERE ${guard.sql}`).bind(this.provider,device,digest,...guard.args),
      this.db.prepare(`DELETE FROM push_bindings WHERE provider=? AND device=? AND user_id=? AND role=? AND session_digest=? AND ${guard.sql}`).bind(this.provider,device,userId,role,digest,...guard.args),
      this.db.prepare(`SELECT 1 AS allowed WHERE ${guard.sql}`).bind(...guard.args),
    ]);
    if(results.length!==3||results.some(value=>!value.success)||results[2]!.results[0]?.allowed!==1)throw new Error('Push unbind unavailable');
  }

  private async decodeBinding(row:Row):Promise<PushBinding> {
    const {device,binding_id:id,boundary,sealed,user_id:userId,role}=row;
    if(typeof device!=='string'||typeof id!=='string'||boundary!==null&&typeof boundary!=='string'||typeof sealed!=='string'||typeof userId!=='string'||(role!=='client'&&role!=='master'))throw new Error('Invalid push binding');
    const [nonce,ciphertext]=sealed.split('.').map(value=>Uint8Array.from(atob(value),chr=>chr.charCodeAt(0)));
    const plaintext=await crypto.subtle.decrypt({name:'AES-GCM',iv:nonce!,additionalData:encode(JSON.stringify([this.provider,device,id,userId,role,boundary]))},await this.key,ciphertext!);
    const value:unknown=JSON.parse(new TextDecoder().decode(plaintext));
    if(!Array.isArray(value)||value.length!==2||typeof value[0]!=='string'||typeof value[1]!=='string')throw new Error('Invalid push binding credential');
    return {device,id,boundary,userId,role,token:value[0],session:value[1]};
  }

  async byDevice(device:string):Promise<PushBinding|null> {
    const rows=await this.run('SELECT device,binding_id,boundary,sealed,user_id,role FROM push_bindings WHERE provider=? AND device=?',device);
    if(rows.length>1)throw new Error('Invalid push binding');
    return rows.length?this.decodeBinding(rows[0]!):null;
  }

  async list(userId:string,role:PushBinding['role']):Promise<readonly PushBinding[]> {
    const rows=await this.run('SELECT device,binding_id,boundary,sealed,user_id,role FROM push_bindings WHERE provider=? AND user_id=? AND role=? ORDER BY device LIMIT 8',userId,role);
    return Promise.all(rows.map(row=>this.decodeBinding(row)));
  }
}
