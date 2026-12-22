import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { event, failure, success } from '../dist/domain/core.js';
import { effectivePolicy, retentionFact } from '../dist/domain/policy.js';
import { registerRetention } from '../dist/application/invariants.js';
import { pack } from '../dist/infrastructure/d1/d1-codec.js';

const derive = promisify(scrypt);
const digest = value => createHash('sha256').update(value).digest('hex');
export const administrativePermissions = Object.freeze(['policy', 'catalog', 'content_approval', 'finance', 'support', 'resolution', 'reviews', 'accounts', 'negotiation', 'retention', 'audit','portability']);

// Controlled identity authority, never imported by a production composition.
export class TestAdministrativeAuthority {
  constructor({ repository, clock, users, superadminId, seats = 2, sessionSeconds, admissionSeconds, attemptLimit, attemptWindow, sessionStore, administrativeStore }) {
    if (!superadminId || sessionSeconds !== null && (!Number.isSafeInteger(sessionSeconds) || sessionSeconds <= 0) || ![admissionSeconds, attemptLimit, attemptWindow].every(value => Number.isSafeInteger(value) && value > 0) || !Number.isSafeInteger(seats) || seats < 0) throw new Error('Invalid test authority configuration');
    this.repository = repository; this.clock = clock; this.users = new Set(users); this.superadminId = superadminId; this.seats = seats;
    this.sessionSeconds = sessionSeconds; this.admissionSeconds = admissionSeconds; this.attemptLimit = attemptLimit; this.attemptWindow = attemptWindow;
    this.sessionStore = sessionStore;
    this.administrativeStore = administrativeStore; this.initialSeats = seats; this.adminRevision = 0; this.pendingAudits = null;
    this.staff = new Map(); this.sessions = new Map(); this.attempts = new Map(); this.receipts = new Map(); this.receiptKey = randomBytes(32); this.queue = Promise.resolve();
    this.actions = new Map(); this.emailRoutes = new Map();this.journalGenerations=new Map();
  }
  exportAdministrativeState() {
    return structuredClone({ seats: this.seats,journalGenerations:[...this.journalGenerations],
      staff: [...this.staff].map(([id, value]) => [id, { ...value, verifier: value.verifier ? {
        salt: value.verifier.salt.toString('hex'), verifier: value.verifier.verifier.toString('hex') } : null }]),
      sessions: [...this.sessions].filter(([, value]) => value.role === 'admin'), attempts: [...this.attempts],
      receipts: [...this.receipts].map(([key, value]) => [key, { ...value, proof: value.proof.toString('hex') }]), receiptKey: this.receiptKey.toString('hex'), actions:[...this.actions],emailRoutes:[...this.emailRoutes] });
  }
  restoreAdministrativeState(value) {
    if (value === null) value = { seats: this.initialSeats, staff: [], sessions: [], attempts: [], receipts: [], receiptKey: randomBytes(32).toString('hex') };
    const integer = number => Number.isSafeInteger(number) && number >= 0;
    const hex = (text, size) => typeof text === 'string' && new RegExp(`^[a-f0-9]{${size}}$`).test(text);
    const entries = collection => Array.isArray(collection) && collection.every(item => Array.isArray(item) && item.length === 2 && typeof item[0] === 'string' && item[0].trim() && item[1] && typeof item[1] === 'object') && new Set(collection.map(item => item[0])).size === collection.length;
    if (!value || ![6,8,9].includes(Object.keys(value).length) || Object.keys(value).some(key=>!['seats','staff','sessions','attempts','receipts','receiptKey','actions','emailRoutes','journalGenerations'].includes(key)) || !integer(value.seats) || !hex(value.receiptKey, 64) ||
        ![value.staff, value.sessions, value.attempts, value.receipts].every(entries)) throw new Error('Administrative authority unavailable');
    for (const [id, staff] of value.staff) {
      if (id === this.superadminId || ![6,7,8].includes(Object.keys(staff).length) || Object.keys(staff).some(key=>!['active','revision','settingsEnabled','credentialVersion','verifier','permissions','delegation','delegationRevision'].includes(key)) || staff.delegationRevision!==undefined&&!integer(staff.delegationRevision) || typeof staff.active !== 'boolean' || !integer(staff.revision) || staff.revision < 1 ||
          typeof staff.settingsEnabled !== 'boolean' || !integer(staff.credentialVersion) || !Array.isArray(staff.permissions) ||
          new Set(staff.permissions).size !== staff.permissions.length || !staff.permissions.every(permission => administrativePermissions.includes(permission)) ||
          staff.verifier !== null && (!staff.verifier || Object.keys(staff.verifier).length !== 2 || !hex(staff.verifier.salt, 64) || !hex(staff.verifier.verifier, 128)) ||
          staff.settingsEnabled && !staff.verifier) throw new Error('Administrative authority unavailable');
      const delegation=staff.delegation;
      if(delegation!==undefined&&delegation!==null&&(!delegation||Object.keys(delegation).length!==3||!Array.isArray(delegation.permissions)||new Set(delegation.permissions).size!==delegation.permissions.length||!delegation.permissions.every(permission=>administrativePermissions.includes(permission))||(delegation.expiresAt!==null&&!integer(delegation.expiresAt))||(delegation.expiredAt!==null&&!integer(delegation.expiredAt))))throw new Error('Administrative authority unavailable');
    }
    if (value.staff.filter(([, staff]) => staff.active).length > value.seats) throw new Error('Administrative authority unavailable');
    for (const [key, session] of value.sessions) {
      if (!hex(key, 64) || Object.keys(session).length !== 8 || session.role !== 'admin' || typeof session.active !== 'boolean' || typeof session.userId !== 'string' ||
          session.userId !== this.superadminId && !value.staff.some(([id]) => id === session.userId) || !integer(session.issuedAt) ||
          (session.expiresAt === null ? this.sessionSeconds !== null : !integer(session.expiresAt) || session.expiresAt - session.issuedAt !== (this.sessionSeconds ?? 3600)) || !integer(session.revision) || !integer(session.admissionUntil) || session.expiresAt !== null && session.admissionUntil > session.expiresAt ||
          session.credentialVersion !== null && !integer(session.credentialVersion)) throw new Error('Administrative authority unavailable');
    }
    for (const [, attempts] of value.attempts) if (Object.keys(attempts).length !== 2 || !integer(attempts.started) || !integer(attempts.count) || attempts.count > this.attemptLimit) throw new Error('Administrative authority unavailable');
    for (const [key, receipt] of value.receipts) if (key.length > 2048 || Object.keys(receipt).length !== 3 || !hex(receipt.proof, 64) || !integer(receipt.expiresAt) || !integer(receipt.credentialVersion)) throw new Error('Administrative authority unavailable');
    this.seats = value.seats;
    this.staff = new Map(value.staff.map(([id, staff]) => [id, { ...staff, verifier: staff.verifier ? { salt: Buffer.from(staff.verifier.salt, 'hex'), verifier: Buffer.from(staff.verifier.verifier, 'hex') } : null }]));
    this.sessions = new Map([...this.sessions].filter(([, session]) => session.role !== 'admin').concat(value.sessions));
    this.attempts = new Map(value.attempts); this.receipts = new Map(value.receipts.map(([key, receipt]) => [key, { ...receipt, proof: Buffer.from(receipt.proof, 'hex') }]));
    this.receiptKey = Buffer.from(value.receiptKey, 'hex');
    if(value.actions!==undefined&&(!entries(value.actions)||value.actions.some(([,receipt])=>Object.keys(receipt).length!==3||!hex(receipt.signature,64)||typeof receipt.actorId!=='string'||!integer(receipt.at))))throw new Error('Administrative authority unavailable');
    if(value.emailRoutes!==undefined&&(!entries(value.emailRoutes)||value.emailRoutes.some(([,route])=>Object.keys(route).length!==4||typeof route.address!=='string'||typeof route.enabled!=='boolean'||typeof route.verified!=='boolean'||!integer(route.revision))))throw new Error('Administrative authority unavailable');
    if(value.journalGenerations!==undefined&&(!Array.isArray(value.journalGenerations)||value.journalGenerations.some(entry=>!Array.isArray(entry)||entry.length!==2||typeof entry[0]!=='string'||!entry[0].trim()||!integer(entry[1]))||new Set(value.journalGenerations.map(entry=>entry[0])).size!==value.journalGenerations.length))throw new Error('Administrative authority unavailable');
    this.actions=new Map(value.actions??[]);this.emailRoutes=new Map(value.emailRoutes??[]);this.journalGenerations=new Map(value.journalGenerations??[]);
  }
  async refreshAdministrativeState() {
    const loaded = await this.administrativeStore.load(); this.restoreAdministrativeState(loaded.state); this.adminRevision = loaded.revision;
  }
  serial(work) {
    const result = this.queue.then(async () => {
      if (!this.administrativeStore) return work();
      await this.refreshAdministrativeState();
      const before = this.exportAdministrativeState(), revision = this.adminRevision;
      this.pendingAudits = [];
      try {
        const value = await work(), after = this.exportAdministrativeState();
        this.restoreAdministrativeState(after);
        if (pack(before) !== pack(after) || this.pendingAudits.length) {
          if (!this.pendingAudits.length) this.pendingAudits.push({ actor: { userId: 'controlled-authority', role: 'admin', permissions: [] }, action: 'authority_state_changed', userId: this.superadminId, fields: {} });
          this.adminRevision = await this.administrativeStore.commit(revision, after, this.pendingAudits);
        }
        return value;
      } catch (error) { this.restoreAdministrativeState(before); throw error; }
      finally { this.pendingAudits = null; }
    });
    this.queue = result.then(() => {}, () => {}); return result;
  }
  principal(token) {
    const session = this.sessions.get(digest(token));
    if (!session || !session.active || session.expiresAt !== null && session.expiresAt <= this.clock.now() || session.issuedAt > this.clock.now()) return null;
    if (session.role !== 'admin') return this.users.has(session.userId) ? { userId: session.userId, role: session.role, permissions: [] } : null;
    if (session.userId === this.superadminId) return { userId: session.userId, role: 'admin', administrativeLevel:'superadmin',permissions: [...administrativePermissions, 'system_settings','administration'] };
    const employee = this.staff.get(session.userId);
    if (!employee?.active || employee.revision !== session.revision) return null;
    return { userId: session.userId, role: 'admin', administrativeLevel:'administrator',delegatedPermissions:[...(this.delegation(employee)?.permissions??[])],permissions: [...employee.permissions,...(this.delegation(employee)?['administration']:[]),
      ...(employee.settingsEnabled && session.admissionUntil > this.clock.now() && session.credentialVersion === employee.credentialVersion ? ['system_settings'] : [])] };
  }
  async authenticate(token) {
    if (typeof token !== 'string' || !token.trim() || token.length > 1024) return failure('Unauthorized');
    try{return await this.serial(async()=>{await this.expireDelegations();return this.authenticated(token);});}catch{return failure('InfrastructureUnavailable');}
  }
  async authenticated(token) {
    const hash = digest(token);
    if (this.sessionStore && this.sessions.get(hash)?.role !== 'admin') {
      try {
        const stored = await this.sessionStore.read(hash);
        if (stored && (!['client', 'master'].includes(stored.role) || typeof stored.active !== 'boolean' ||
            !Number.isSafeInteger(stored.issuedAt) || stored.issuedAt < 0 ||
            (stored.expiresAt === null ? this.sessionSeconds !== null : !Number.isSafeInteger(stored.expiresAt) ||
            stored.expiresAt - stored.issuedAt !== (this.sessionSeconds ?? 3600)))) return failure('InfrastructureUnavailable');
        // Memory never overrides a missing, expired or revoked durable record.
        const now = this.clock.now();
        return stored?.active && (stored.expiresAt === null || stored.expiresAt > now) && stored.issuedAt <= now && this.users.has(stored.userId)
          ? success({ userId: stored.userId, role: stored.role, permissions: [] }) : failure('Unauthorized');
      } catch { return failure('InfrastructureUnavailable'); }
    }
    const principal = this.principal(token);
    if(principal?.role==='admin'){
      return success({...structuredClone(principal),accessGeneration:digest(JSON.stringify([this.sessions.get(hash).revision,this.journalGenerations.get(principal.userId)??0]))});
    }
    return principal ? success(structuredClone(principal)) : failure('Unauthorized');
  }
  async verifyClaim() { return failure('ContactUnverified'); }
  revokedJournal(token) { return this.serial(async()=>{
    if(typeof token!=='string'||!token.trim()||token.length>1024)return success(null);
    const session=this.sessions.get(digest(token));
    if(!session||session.role!=='admin'||session.userId===this.superadminId)return success(null);
    const employee=this.staff.get(session.userId);
    if(employee?.active&&employee.revision===session.revision)return success(null);
    return success({userId:session.userId,accessGeneration:digest(JSON.stringify([session.revision,this.journalGenerations.get(session.userId)??0]))});
  }).catch(()=>failure('InfrastructureUnavailable')); }
  admins(permission) {
    const result = this.queue.then(async () => {
      if (this.administrativeStore) await this.refreshAdministrativeState();
      if (!administrativePermissions.includes(permission)) return [];
      return [this.superadminId, ...[...this.staff].filter(([, employee]) => employee.active && employee.permissions.includes(permission)).map(([id]) => id)];
    });
    this.queue = result.then(() => {}, () => {}); return result;
  }
  issueSession(userId, role) { return this.serial(async () => {
    if (!['client', 'master', 'admin'].includes(role) || (role === 'admin' ? userId !== this.superadminId && !this.staff.get(userId)?.active : !this.users.has(userId))) throw new Error('Fixture identity unavailable');
    const token = randomBytes(32).toString('base64url');
    const issuedAt = this.clock.now(), session = { userId, role, active: true, issuedAt, expiresAt: this.sessionSeconds === null ? null : issuedAt + this.sessionSeconds,
      revision: this.staff.get(userId)?.revision ?? 0, admissionUntil: 0, credentialVersion: null };
    if (this.sessionStore && role !== 'admin') await this.sessionStore.create(digest(token), session);
    this.sessions.set(digest(token), session);
    if (this.pendingAudits && role === 'admin') await this.audit({ userId: 'controlled-authority', role: 'admin', permissions: [] }, 'issue_fixture_session', userId, { role, expiresAt: session.expiresAt });
    return token;
  }); }
  revokeSession(token) { return this.serial(async () => {
    if (typeof token !== 'string' || !token.trim() || token.length > 1024) return false;
    const hash = digest(token), session = this.sessions.get(hash);
    const revoked = this.sessionStore && session?.role !== 'admin' ? await this.sessionStore.revoke(hash) : session !== undefined;
    if (session) { session.active = false; session.admissionUntil = 0; }
    if (this.pendingAudits && session?.role === 'admin' && revoked) await this.audit({ userId: 'controlled-authority', role: 'admin', permissions: [] }, 'revoke_fixture_session', session.userId, { role: session.role });
    return revoked;
  }); }
  expireSession(token) { return this.serial(async()=>{
    const session=this.sessions.get(digest(token));if(!session||session.role!=='admin'||this.sessionSeconds===null)throw new Error('Finite fixture session required');
    session.expiresAt=this.clock.now();session.issuedAt=session.expiresAt-this.sessionSeconds;session.admissionUntil=0;
    await this.audit({userId:'controlled-authority',role:'admin',permissions:[]},'expire_fixture_session',session.userId,{expiresAt:session.expiresAt});
    return true;
  }); }
  async audit(actor, action, userId, fields = {}) {
    if (this.pendingAudits) { this.pendingAudits.push({ actor: structuredClone(actor), action, userId, fields }); return; }
    const operationId = `authority:${randomBytes(24).toString('hex')}`, now = this.clock.now();
    const result = await this.repository.transact(operationId, `${actor.userId}:admin`, operationId, 'return', state => {
      const policy = effectivePolicy(state.policies, now, state.events);
      const source = event({ actor, now, operationId }, 'operation:administrative_access', userId, [], { action, ...fields,...(actor.administrativeLevel?{actorLevel:actor.administrativeLevel}:{}) });
      const fact = retentionFact('audit', now, 'recorded', policy, this.clock), id = `audit:${source.id}`;
      registerRetention(state, id, fact); state.events.push({ ...source, policyVersion: policy.version, retentions: [{ id, fact }] });
      return success(undefined);
    });
    if (!result.ok) throw new Error('Authority audit unavailable');
  }
  superadmin(token) { const actor = this.principal(token); if (actor?.role !== 'admin' || actor.userId !== this.superadminId) throw new Error('Superadmin required'); return actor; }
  invalidate(userId, revoke = false) {
    for (const session of this.sessions.values()) if (session.userId === userId) { session.admissionUntil = 0; if (revoke) session.active = false; }
  }
  delegation(employee){const value=employee?.active&&employee.delegation;return value&&value.expiredAt===null&&(value.expiresAt===null||this.clock.now()<value.expiresAt)?value:null;}
  async expireDelegations(){for(const [userId,employee] of this.staff){const value=employee.delegation;if(value&&value.expiredAt===null&&value.expiresAt!==null&&this.clock.now()>=value.expiresAt){value.expiredAt=value.expiresAt;await this.audit({userId:'controlled-authority',role:'admin',permissions:[]},'delegation_expired',userId,{expiresAt:value.expiresAt,permissions:JSON.stringify(value.permissions)});}}}
  employeeActor(token,userId,permissions){
    const actor=this.principal(token);if(!actor||actor.role!=='admin')throw new Error('Superadmin or admitted manager required');
    if(actor.administrativeLevel==='superadmin')return actor;
    const scope=this.delegation(this.staff.get(actor.userId)),admission=this.receipts.get(`management:${digest(token)}`),old=this.staff.get(userId);
    if(!scope||!admission||admission.expiresAt<=this.clock.now()||admission.credentialVersion!==this.staff.get(actor.userId).revision||userId===actor.userId||userId===this.superadminId||old?.delegation||old?.settingsEnabled||[...(old?.permissions??[]),...(permissions??[])].some(permission=>!scope.permissions.includes(permission)))throw new Error('Superadmin or admitted manager required');
    return actor;
  }
  async assign(actor,userId,permissions){
    if(typeof userId!=='string'||!userId.trim()||userId.length>256||userId===this.superadminId||!Array.isArray(permissions)||new Set(permissions).size!==permissions.length||!permissions.every(value=>administrativePermissions.includes(value)))throw new Error('Invalid employee assignment');
    const old=this.staff.get(userId);if(!old?.active&&[...this.staff.values()].filter(value=>value.active).length>=this.seats)throw new Error('Employee seats exhausted');
    if(old?.active&&old.permissions.length===permissions.length&&old.permissions.every(permission=>permissions.includes(permission)))return;
    await this.audit(actor,'assign_employee',userId,{oldPermissions:JSON.stringify(old?.permissions??[]),newPermissions:JSON.stringify(permissions),oldActive:old?.active??false,newActive:true,oldRevision:old?.revision??0,newRevision:(old?.revision??0)+1,actorLevel:actor.administrativeLevel});
    // Ordinary rights and the configured credential have independent lifecycles.
    // Removing policy or reactivating a revoked employee must never revive a key.
    const settingsEnabled = old?.active === true && old.settingsEnabled && (!old.permissions.includes('policy') || permissions.includes('policy'));
    this.invalidate(userId,true);this.staff.set(userId,{...old,active:true,permissions:[...permissions],revision:(old?.revision??0)+1,settingsEnabled,credentialVersion:old?.credentialVersion??0,verifier:old?.verifier??null});
  }
  async revoke(actor,userId){const employee=this.staff.get(userId);if(userId===this.superadminId||!employee)throw new Error('Invalid employee');await this.audit(actor,'revoke_employee',userId,{oldActive:employee.active,newActive:false,oldRevision:employee.revision,newRevision:employee.revision+1,actorLevel:actor.administrativeLevel});employee.active=false;employee.settingsEnabled=false;employee.delegation=null;employee.revision++;this.invalidate(userId,true);}
  assignEmployee(token, userId, permissions) { return this.serial(async () => {
    await this.expireDelegations();await this.assign(this.employeeActor(token,userId,permissions),userId,permissions);
  }); }
  revokeEmployee(token, userId) { return this.serial(async () => {
    await this.expireDelegations();await this.revoke(this.employeeActor(token,userId),userId);
  }); }
  setSeats(token, seats) { return this.serial(async () => {
    const actor = this.superadmin(token);
    if (!Number.isSafeInteger(seats) || seats < [...this.staff.values()].filter(value => value.active).length) throw new Error('Invalid employee seat count');
    if(this.seats!==seats){await this.audit(actor, 'set_seats', this.superadminId, { oldSeats: this.seats, newSeats: seats }); this.seats = seats;}
  }); }
  setSettingsSecret(token, userId, secret) { return this.serial(async () => {
    const actor = this.superadmin(token), employee = this.staff.get(userId);
    if (!employee?.active || typeof secret !== 'string' || !secret.trim() || secret.length > 1024) throw new Error('Invalid individual credential');
    const salt = randomBytes(32), verifier = Buffer.from(await derive(secret, salt, 64));
    await this.audit(actor, 'replace_settings_credential', userId, { oldCredentialVersion: employee.credentialVersion, newCredentialVersion: employee.credentialVersion + 1, oldSettingsEnabled: employee.settingsEnabled, newSettingsEnabled: true });
    employee.verifier = { salt, verifier }; employee.credentialVersion++; employee.settingsEnabled = true;
    this.invalidate(userId);
  }); }
  revokeSettingsAccess(token, userId) { return this.serial(async () => {
    const actor = this.superadmin(token), employee = this.staff.get(userId);
    if (!employee) throw new Error('Invalid employee');
    await this.audit(actor, 'revoke_settings_access', userId, { oldCredentialVersion: employee.credentialVersion, newCredentialVersion: employee.credentialVersion + 1, oldSettingsEnabled: employee.settingsEnabled, newSettingsEnabled: false }); employee.settingsEnabled = false; employee.credentialVersion++; this.invalidate(userId);
  }); }
  stepUp(token, secret, operationId) { return this.serial(async () => {
    const actor = this.principal(token), session = this.sessions.get(digest(token));
    if (!actor || actor.role !== 'admin' || !actor.permissions.includes('policy') || !operationId?.trim()) return failure('Unauthorized');
    if (actor.userId === this.superadminId) return success({ expiresAt: session.expiresAt });
    const employee = this.staff.get(actor.userId), now = this.clock.now();
    if (!employee?.settingsEnabled || !employee.verifier || typeof secret !== 'string' || !secret.trim() || secret.length > 1024) return failure('Unauthorized');
    const key = `${digest(token)}:${operationId}`, proof = createHmac('sha256', this.receiptKey).update(secret).digest();
    const receipt = this.receipts.get(key);
    if (receipt && timingSafeEqual(proof, receipt.proof) && receipt.credentialVersion === employee.credentialVersion &&
        session.admissionUntil === receipt.expiresAt && receipt.expiresAt > now) return success({ expiresAt: receipt.expiresAt });
    let attempts = this.attempts.get(actor.userId);
    if (!attempts || now >= attempts.started + this.attemptWindow) { attempts = { started: now, count: 0 }; this.attempts.set(actor.userId, attempts); }
    if (attempts.count >= this.attemptLimit) return failure('Unauthorized');
    attempts.count++;
    if (receipt) { await this.audit(actor, 'settings_operation_conflict', actor.userId); return failure('Conflict'); }
    const verifier = Buffer.from(await derive(secret, employee.verifier.salt, 64));
    if (!this.principal(token)) return failure('Unauthorized');
    if (!timingSafeEqual(verifier, employee.verifier.verifier)) { await this.audit(actor, 'settings_access_rejected', actor.userId); return failure('Unauthorized'); }
    const admissionUntil = Math.min(session.expiresAt ?? Infinity, this.clock.now() + this.admissionSeconds);
    await this.audit(actor, 'settings_access_granted', actor.userId, { oldAdmissionUntil: session.admissionUntil, newAdmissionUntil: admissionUntil });
    session.admissionUntil = admissionUntil; session.credentialVersion = employee.credentialVersion;
    this.receipts.set(key, { proof, expiresAt: session.admissionUntil, credentialVersion: employee.credentialVersion });
    return success({ expiresAt: session.admissionUntil });
  }); }
  controlledProof(token,kind,address=''){
    const actor=this.principal(token);if(!actor||actor.role!=='admin'||!['totp','email'].includes(kind))throw new Error('Confirmed fixture identity required');
    const revision=kind==='totp'?this.staff.get(actor.userId)?.delegationRevision??0:this.emailRoutes.get(actor.userId)?.revision??0;
    const value=Buffer.from(JSON.stringify({userId:actor.userId,session:digest(token),kind,address,revision,expiresAt:this.clock.now()+60})).toString('base64url');
    return value+'.'+createHmac('sha256',this.receiptKey).update(value).digest('hex');
  }
  verifyControlledProof(token,proof,kind,address=''){
    try{const [value,signature,...extra]=proof.split('.'),expected=createHmac('sha256',this.receiptKey).update(value).digest('hex');if(extra.length||signature?.length!==64||!timingSafeEqual(Buffer.from(signature),Buffer.from(expected)))return false;const record=JSON.parse(Buffer.from(value,'base64url')),userId=this.principal(token)?.userId,revision=kind==='totp'?this.staff.get(userId)?.delegationRevision??0:this.emailRoutes.get(userId)?.revision??0;return record.userId===userId&&record.session===digest(token)&&record.kind===kind&&record.address===address&&record.revision===revision&&record.expiresAt>this.clock.now();}catch{return false;}
  }
  view(token){
    const actor=this.principal(token);if(!actor||actor.role!=='admin')throw new Error('Confirmed Admin required');
    const root=actor.administrativeLevel==='superadmin',delegation=this.delegation(this.staff.get(actor.userId)),admission=this.receipts.get(`management:${digest(token)}`),admitted=root||Boolean(delegation&&admission?.expiresAt>this.clock.now()&&admission.credentialVersion===this.staff.get(actor.userId)?.revision);
    return {level:actor.administrativeLevel,canManage:root||Boolean(delegation),admitted,scope:root?[...administrativePermissions]:delegation?.permissions??[],expiresAt:delegation?.expiresAt??null,stepUpUntil:root||!admitted?0:admission.expiresAt,seats:root?this.seats:0,
      staff:admitted?[...this.staff].filter(([id,value])=>root||id!==actor.userId&&!value.delegation&&!value.settingsEnabled&&value.permissions.every(permission=>delegation?.permissions.includes(permission))).map(([userId,value])=>({userId,active:value.active,permissions:[...value.permissions],delegation:value.delegation??null,settingsConfigured:value.settingsEnabled===true})):[],email:this.emailRoutes.get(actor.userId)??null};
  }
  notificationEmail(userId){return this.serial(async()=>{if(userId!==this.superadminId&&!this.staff.get(userId)?.active)return success(null);return success(structuredClone(this.emailRoutes.get(userId)??null));});}
  administration(token,operationId,input){return this.serial(async()=>{
    await this.expireDelegations();const actor=this.principal(token);if(!actor||actor.role!=='admin')return failure('Unauthorized');
    if(typeof operationId!=='string'||!operationId.trim()||operationId.length>256)return failure('InvalidIdentity');
    const fields={inspect:[],assign:['userId','permissions'],revoke:['userId'],delegate:['userId','permissions','expiresAt'],seats:['seats'],settings_secret:['userId','secret'],settings_revoke:['userId'],management_step_up:['proof'],email:['address','enabled'],email_verify:['proof']};
    if(!input||!Object.hasOwn(fields,input.action)||Object.keys(input).some(key=>key!=='action'&&!fields[input.action].includes(key))||fields[input.action].some(key=>!Object.hasOwn(input,key)))return failure('InvalidConfiguration');
    const root=actor.administrativeLevel==='superadmin',action=input.action;
    if(action==='inspect')return success(this.view(token));
    if(['delegate','seats','settings_secret','settings_revoke'].includes(action)&&!root)return failure('Unauthorized');
    if(action==='assign'||action==='revoke'){try{this.employeeActor(token,input.userId,input.permissions);}catch{return failure('Unauthorized');}}
    const legacySignature=createHmac('sha256',this.receiptKey).update(JSON.stringify([digest(token),Object.entries(input).sort()])).digest('hex'),signature=createHmac('sha256',this.receiptKey).update(JSON.stringify([['management_step_up','email_verify','settings_secret'].includes(action)?digest(token):actor.userId,Object.entries(input).sort()])).digest('hex'),old=this.actions.get(operationId);
    if(old)return old.actorId===actor.userId&&(old.signature===signature||old.signature===legacySignature)?success(this.view(token)):failure('Conflict');
    if(action==='assign')await this.assign(actor,input.userId,input.permissions);
    else if(action==='revoke')await this.revoke(actor,input.userId);
    else if(action==='delegate'){
      const employee=this.staff.get(input.userId);if(!employee?.active||input.userId===actor.userId||!Array.isArray(input.permissions)||new Set(input.permissions).size!==input.permissions.length||!input.permissions.every(permission=>administrativePermissions.includes(permission))||input.expiresAt!==null&&(!Number.isSafeInteger(input.expiresAt)||input.expiresAt<=this.clock.now()))return failure('InvalidConfiguration');
      const before=employee.delegation??null,next=input.permissions.length?{permissions:[...input.permissions],expiresAt:input.expiresAt,expiredAt:null}:null;
      if(before===null&&next===null||before&&next&&before.expiredAt===null&&before.expiresAt===next.expiresAt&&before.permissions.length===next.permissions.length&&before.permissions.every(permission=>next.permissions.includes(permission))){this.actions.set(operationId,{signature,actorId:actor.userId,at:this.clock.now()});return success(this.view(token));}
      employee.delegationRevision=(employee.delegationRevision??0)+1;employee.delegation=next;
      this.invalidate(input.userId); // Require fresh settings admission, not a new individual key.
      this.receipts.forEach((value,key)=>{if(key.startsWith('management:')&&this.sessions.get(key.slice(11))?.userId===input.userId)value.expiresAt=0;});
      await this.audit(actor,'delegate_employee',input.userId,{before:JSON.stringify(before),after:JSON.stringify(employee.delegation),actorLevel:actor.administrativeLevel});
    }else if(action==='seats'){
      if(!Number.isSafeInteger(input.seats)||input.seats<[...this.staff.values()].filter(value=>value.active).length)return failure('InvalidConfiguration');const before=this.seats;if(before!==input.seats){this.seats=input.seats;await this.audit(actor,'set_seats',actor.userId,{oldSeats:before,newSeats:this.seats});}
    }else if(action==='settings_secret'||action==='settings_revoke'){
      const employee=this.staff.get(input.userId);if(!employee?.active)return failure('NotFound');
      if(action==='settings_secret'){if(typeof input.secret!=='string'||!input.secret.trim()||input.secret.length>1024)return failure('InvalidConfiguration');const salt=randomBytes(32);employee.verifier={salt,verifier:Buffer.from(await derive(input.secret,salt,64))};employee.settingsEnabled=true;}else employee.settingsEnabled=false;
      employee.credentialVersion++;this.invalidate(input.userId);await this.audit(actor,action==='settings_secret'?'replace_settings_credential':'revoke_settings_access',input.userId,{newCredentialVersion:employee.credentialVersion,newSettingsEnabled:employee.settingsEnabled});
    }else if(action==='management_step_up'){
      const key=`management:${actor.userId}`,now=this.clock.now();let attempts=this.attempts.get(key);if(!attempts||now>=attempts.started+this.attemptWindow){attempts={started:now,count:0};this.attempts.set(key,attempts);}if(attempts.count>=this.attemptLimit)return failure('Unauthorized');attempts.count++;
      if(!this.delegation(this.staff.get(actor.userId))||!this.verifyControlledProof(token,input.proof,'totp'))return failure('Unauthorized');
      this.receipts.set(`management:${digest(token)}`,{proof:Buffer.from(digest(input.proof),'hex'),expiresAt:this.clock.now()+this.admissionSeconds,credentialVersion:this.staff.get(actor.userId).revision});await this.audit(actor,'management_admission',actor.userId,{expiresAt:this.clock.now()+this.admissionSeconds,assurance:'controlled_own_totp'});
    }else if(action==='email'){
      if(typeof input.address!=='string'||input.address.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.address)||typeof input.enabled!=='boolean')return failure('InvalidConfiguration');
      const old=this.emailRoutes.get(actor.userId);this.emailRoutes.set(actor.userId,{address:input.address,enabled:input.enabled,verified:old?.address===input.address&&old.verified===true,revision:(old?.revision??0)+1});await this.audit(actor,'notification_email_changed',actor.userId,{enabled:input.enabled,verified:this.emailRoutes.get(actor.userId).verified});
    }else if(action==='email_verify'){
      const route=this.emailRoutes.get(actor.userId);if(!route||!this.verifyControlledProof(token,input.proof,'email',route.address))return failure('ContactUnverified');route.verified=true;route.revision++;await this.audit(actor,'notification_email_verified',actor.userId,{revision:route.revision});
    }
    this.actions.set(operationId,{signature,actorId:actor.userId,at:this.clock.now()});return success(this.view(token));
  }).catch(error=>failure(/unavailable|revision|audit/i.test(error?.message??'')?'RepositoryUnavailable':'Unauthorized'));}
}
