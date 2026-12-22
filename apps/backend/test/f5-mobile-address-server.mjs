import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { harness } from './f2-harness.mjs';
import { detectManualLanguage } from './f5-manual-language.mjs';
import { scope } from './f2-fixtures.mjs';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { persistentBucket } from './f5-persistent-media.mjs';
import { persistentNotifications } from './f5-persistent-notifications.mjs';
import { persistentPayments } from './f5-persistent-payments.mjs';
import { TestAdministrativeAuthority } from './f5-administrative-authority.mjs';
import { PersistentFixtureSessions } from './f5-persistent-sessions.mjs';
import { PersistentAdministrativeState } from './f5-persistent-admin-state.mjs';
import { DomainCore } from '../dist/application/domain-core.js';
import { translationWork } from '../dist/infrastructure/translation/translation-work.js';
import { PhotoApplicationService } from '../dist/application/photo-service.js';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { D1PhotoMetadataStore } from '../dist/infrastructure/d1/d1-photo-metadata-store.js';
import { D1GeocodingCache } from '../dist/infrastructure/d1/d1-geocoding-cache.js';
import { D1RequestLimits } from '../dist/infrastructure/d1/d1-request-limits.js';
import { R2PhotoStore, photoMetadataLookup } from '../dist/infrastructure/media/r2-photo-store.js';
import { NominatimGeocoding } from '../dist/infrastructure/geocoding/nominatim-geocoding.js';
import { mapConfiguration } from '../dist/infrastructure/geocoding/map-configuration.js';
import { createNodeServer } from '../dist/infrastructure/node-server.js';
import { WorkerClock } from '../dist/infrastructure/clock/worker-clock.js';
import { composeBackground } from '../dist/infrastructure/cloudflare/background-composition.js';
import { CloudflareImageProcessor } from '../dist/infrastructure/media/cloudflare-image-processor.js';
import { LocalImages } from './f5-local-images.mjs';
import { Diagnostics } from '../dist/application/diagnostics.js';
import { D1Diagnostics } from '../dist/infrastructure/d1/d1-diagnostics.js';
import { diagnosticPorts } from '../dist/infrastructure/diagnostic-ports.js';
import { TestLegalRetention } from './f5-legal-retention.mjs';
import {syntheticPng} from './f5-image-fixture.mjs';
import {pack,unpack} from '../dist/infrastructure/d1/d1-codec.js';
import {diagnosticContext} from '../dist/infrastructure/diagnostic-context.js';
import {D1RecipientLocales} from '../dist/infrastructure/d1/d1-recipient-locales.js';
import { processBarriers } from './f5-process-barriers.mjs';
import { LocalTextSafety } from '../dist/infrastructure/text-safety/local-text-safety.js';

if (process.env.NODE_ENV !== 'test' || process.env.HELPY_F5_TEST_ONLY !== 'true') throw new Error('Controlled localTest entrypoint only');
const temporary = !process.env.HELPY_F5_STORAGE;
const directory = process.env.HELPY_F5_STORAGE ?? await mkdtemp(path.join(tmpdir(), 'helpy-f5-address-stand-'));
await mkdir(directory, { recursive: true, mode: 0o700 });
const db = new LocalDatabase(path.join(directory, 'state.sqlite'), { f5: true });
// A logical archive deliberately excludes fixture credentials. Admission to a
// restored test contour requires the exact active snapshot, not an implicit reset.
const restoredSnapshot = process.env.HELPY_F5_RESTORED_SNAPSHOT;
const admissionRow = db.sqlite.prepare("SELECT value_payload FROM infrastructure_settings WHERE setting_key='transfer:admission'").get();
const restoredAdmission = admissionRow ? unpack(admissionRow.value_payload) : null;
if (restoredSnapshot || restoredAdmission) {
  if (!/^[a-f0-9]{64}$/.test(restoredSnapshot ?? '') || restoredAdmission?.state !== 'active' || restoredAdmission.snapshotId !== restoredSnapshot || !/^[a-f0-9]{32}$/.test(restoredAdmission.targetId) || db.sqlite.prepare("SELECT 1 FROM infrastructure_settings WHERE setting_key='transfer:retired'").get()) {
    throw new Error('Exact active restored test snapshot required');
  }
}
const administrativeNamespace = restoredAdmission ? `restored-admin-${restoredAdmission.targetId}` : 'integration-admin-v1';
const diagnostics=new Diagnostics(new D1Diagnostics(db),()=>Date.now(),()=>crypto.randomUUID().replaceAll('-',''),async value=>Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))).toString('hex'),16,diagnosticContext());
const repository = new D1AtomicRepository(db,32,diagnostics), h = harness();
// The legacy harness remains unchanged for deterministic automated regressions.
if (process.env.HELPY_F5_MANUAL_ACCEPTANCE === 'true') {
  h.ports.translation.detect = detectManualLanguage;
}
h.clock.value=new WorkerClock().now();
if (db.sqlite.prepare('SELECT revision FROM repository_meta').get().revision === 0) {
  const scoped=jobId=>{const item=scope(h.fixture);return {...item,photos:Object.fromEntries(Object.entries(item.photos).map(([key,ids])=>[key,ids.map(id=>`${jobId}:${id}`)]))};};
  const draft = { items: [scope(h.fixture)], cep: 1000n, publicAddress: 'Synthetic district, Synthetic Road', address: 'Synthetic district, Synthetic Road',point: { latitude: 13.7, longitude: 100.5 }, details:{building:'SYNTHETIC BUILDING'} };
  await h.ok('client:client', { type: 'new_job', id: 'address-draft', draft: { ...draft,items:[scoped('address-draft')], address: 'LEGACY PRIVATE ADDRESS SYNTHETIC' } });
  // An intentional pre-R50 read fixture, not a bypass for new HTTP commands.
  delete h.repository.state.jobs['address-draft'].draft.details;
  await h.ok('client:client', { type: 'new_job', id: 'address-working', draft: { ...draft,items:[scoped('address-working')], point: { latitude: 13.7563, longitude: 100.5018 },
    details: { building: 'SYNTHETIC PRIVATE BUILDING', floor: '10', unit: '101' }, address: 'SYNTHETIC PRIVATE FULL ADDRESS' } });
  await h.ok('client:client', { type: 'publish_job', jobId: 'address-working' }); await h.assigned('cash', 'address-working');
  await h.published('conversation-job','washer','install_connect',[scoped('conversation-job')]);
  for (const master of ['master', 'master2']) { await h.offer('conversation-job', master); await h.bilateral('conversation-job', master); }
  await h.published('support-basis','washer','install_connect',[scoped('support-basis')]);await h.completed('cash', 'support-basis');
  await h.ok('master:master', { type: 'request_repayment', id: 'support-repayment', amount: 100n, confirmed: true });
  await h.ok('admin', { type: 'support', id: 'fixture-support', userId: 'master', userRole: 'master', basis: 'repayment', basisId: 'support-repayment' });
  await h.ok('admin', { type: 'message', id: 'support-welcome', chatId: 'fixture-support', original: 'Synthetic support welcome', photoIds: [], sender: 'helpy' });
  await h.ok('admin',{type:'publish_policy',expectedVersion:h.config.version,policy:{...h.config,version:'r60-policy-2',effectiveAt:h.clock.value,repaymentRoutes:['promptpay','cash','bank_transfer','wallet','card']}});
  const seeded = await repository.transact('seed-address-stand', 'controlled-fixture', 'initial-fixtures', 'return', state => { Object.assign(state, h.repository.state); return { ok: true, value: null }; });
  if (!seeded.ok) throw new Error('Unable to initialize controlled address stand');
}
// Keep deterministic fixture seeding; real contact checks on manual HTTP traffic.
if (process.env.HELPY_F5_MANUAL_ACCEPTANCE === 'true') h.ports.textSafety = new LocalTextSafety();
const clock = new WorkerClock();
if (process.env.HELPY_F5_TEST_NOW) {
  const now = Number(process.env.HELPY_F5_TEST_NOW);
  if (!Number.isSafeInteger(now) || now < 0) throw new Error('Invalid controlled clock');
  clock.now = () => now;
}
const issuedAt = clock.now();
const sessionSeconds = process.env.HELPY_F5_MANUAL_ACCEPTANCE === 'true' ? null : 3600;
const expires = at => sessionSeconds === null ? null : at + sessionSeconds;
const authorityConfiguration = { superadminId: 'super', seats: 2, sessionSeconds, admissionSeconds: 300, attemptLimit: 3, attemptWindow: 60 };
const authority = new TestAdministrativeAuthority({ ...authorityConfiguration, repository, clock, users: Object.keys((await repository.read()).users),
  sessionStore: new PersistentFixtureSessions(db, 'address-stand-v1', sessionSeconds),
  administrativeStore: new PersistentAdministrativeState(db, administrativeNamespace, authorityConfiguration, clock) });
const fixtureSessions = { client: { token: await authority.issueSession('client', 'client'), expiresAt: expires(issuedAt) },
  master: { token: await authority.issueSession('master', 'master'), expiresAt: expires(issuedAt) } };
const metadata = new D1PhotoMetadataStore(repository,clock), objects = new R2PhotoStore(await persistentBucket(path.join(directory, 'objects')));
processBarriers(db, objects, directory);
const admittedAuth={async authenticate(token){try{const rows=await db.batch([db.prepare("SELECT setting_key,value_payload FROM infrastructure_settings WHERE setting_key IN('transfer:retired','transfer:admission')")]);if(rows.some(result=>!result.success)||rows[0].results.some(row=>row.setting_key==='transfer:retired'||unpack(row.value_payload).state!=='active'))return {ok:false,error:{code:'Unauthorized',detail:'Unauthorized'}};}catch{return {ok:false,error:{code:'Unauthorized',detail:'Unauthorized'}};}return authority.authenticate(token);},verifyClaim:proof=>authority.verifyClaim(proof)};
admittedAuth.notificationEmail=id=>authority.notificationEmail(id);
admittedAuth.revokedJournal=token=>authority.revokedJournal(token);
const payments = await persistentPayments(path.join(directory, 'payments'));
const notifications=await persistentNotifications(path.join(directory,'notifications'));
const emailNotifications=await persistentNotifications(path.join(directory,'email-notifications'),{providerId:'controlled-local-email-v1',kind:'email',channel:'test-email'});
const notificationPort={supportedChannels:[...notifications.supportedChannels,...emailNotifications.supportedChannels],capability:channel=>(channel==='test-email'?emailNotifications:notifications).capability(channel),deliver:(delivery,payload)=>(delivery.channel==='test-email'?emailNotifications:notifications).deliver(delivery,payload),reconcile:delivery=>(delivery.channel==='test-email'?emailNotifications:notifications).reconcile(delivery)};
const recipientLocales=new D1RecipientLocales(db);
const legalRetention=new TestLegalRetention(db,clock);
const ports = diagnosticPorts({ ...h.ports, clock, repository, auth: admittedAuth, directory: authority,legalRetention, payments: payments.port,recipientLocales, translationWork: translationWork('controlled-translation-v1'), notifications:notificationPort, photos: photoMetadataLookup(metadata, objects) },diagnostics);
if (process.env.HELPY_F5_SUPPORT_PHOTOS === 'true') ports.supportAttachments = { photosAllowed() { return true; } };
const digest = async bytes => Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex');
const images = new CloudflareImageProcessor(new LocalImages());
const photoService=new PhotoApplicationService(repository,admittedAuth,metadata,objects,images,digest,clock,ports.supportAttachments,diagnostics);
const mediaReady=db.sqlite.prepare("SELECT value_payload FROM infrastructure_settings WHERE setting_key='fixture:media-ready'").get();
if(!restoredAdmission && (!mediaReady||unpack(mediaReady.value_payload)!==2)){
  const converted=new Map(),fixtureImages={async process(source,mime,limit){
    const key=JSON.stringify([mime,limit,await digest(source)]),cached=converted.get(key);if(cached)return {ok:true,value:cached.slice()};
    const result=await images.process(source,mime,limit);if(result.ok){if(converted.size>=4)converted.clear();converted.set(key,result.value.slice());}return result;
  }};
  const fixturePhotos=new PhotoApplicationService(repository,admittedAuth,metadata,objects,fixtureImages,digest,clock,ports.supportAttachments,diagnostics);
  const state=await repository.read();
  for(const userId of ['master','master2'])if(state.users[userId]?.photoId===`photo:${userId}`&&!await metadata.find(`photo:${userId}`)){
    const token=await authority.issueSession(userId,'master'),stored=await fixturePhotos.store(token,`fixture-profile:${userId}`,`photo:${userId}`,{kind:'profile',id:userId},'image/png',syntheticPng);
    if(!stored.ok)throw new Error('Controlled fixture media initialization failed');
  }
  for(const job of Object.values(state.jobs)){
    const ids=job.snapshot?.photoIds??job.draft?.items.flatMap(item=>Object.values(item.photos).flat())??[];
    for(const id of new Set(ids))if(!await metadata.find(id)){
      const stored=await fixturePhotos.store(fixtureSessions.client.token,`fixture-job:${id}`,id,{kind:'job',id:job.id},'image/png',syntheticPng);if(!stored.ok)throw new Error('Controlled fixture job media initialization failed');
    }
  }
  await db.batch([db.prepare("INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES('fixture:media-ready',?,1) ON CONFLICT(setting_key) DO UPDATE SET value_payload=excluded.value_payload,revision=infrastructure_settings.revision+1").bind(pack(2))]);
}
if (process.env.HELPY_F5_TRANSLATION_OUTAGE === 'true') h.setTranslatorFailure(true);
const app = { ports, diagnostics,recipientLocales,core: new DomainCore(ports), administrativeAccess: authority, background: composeBackground(ports, db, 32, payments.executionKey,{metadata,objects},recipientLocales), mapConfiguration: mapConfiguration({MAP_INITIAL_LATITUDE:'12.9236',MAP_INITIAL_LONGITUDE:'100.8825',MAP_INITIAL_ZOOM:'13'}),
  photos: photoService,
  geocoding: new NominatimGeocoding('https://nominatim.openstreetmap.org/reverse',
    new D1RequestLimits(db, { geocoding: { requests: 1, windowMs: 1000, concurrent: 1, minSpacingMs: 1000 } }), new D1GeocodingCache(db), 60000,
       process.env.HELPY_F5_REAL_GEOCODING==='true'?fetch:async url => {const target=new URL(url),thai=target.searchParams.get('accept-language')==='th';if(target.pathname.endsWith('/search'))return Response.json([{lat:'12.9236',lon:'100.8825',address:{road:thai?'ถนนทดสอบ':'Synthetic Pattaya Road',city:thai?'พัทยาทดสอบ':'Synthetic Pattaya'}}]);const latitude = Number(target.searchParams.get('lat'));
       if(thai)return Response.json({address:{road:'ถนนทดสอบ',city:'พัทยาทดสอบ'}});
      return Response.json({ address: latitude < 13 ? { suburb: 'Synthetic Pattaya district', road: 'Synthetic Pattaya Road' } : { suburb: 'Synthetic district', road: 'Synthetic Road' } }); }) };
// Real local acceptance and Worker use the same coordinate-based street lookup.
// Synthetic fixtures retain their deterministic single-provider responses.
if (process.env.HELPY_F5_REAL_GEOCODING === 'true') {
  app.geocoding.search = app.geocoding.searchWithNearbyStreet.bind(app.geocoding);
  app.geocoding.reverse = app.geocoding.reverseWithNearbyStreet.bind(app.geocoding);
}
const server = createNodeServer(app), application = server.listeners('request')[0]; server.removeAllListeners('request'); let dropNext = false;
server.on('request', (request, response) => {
  if (!['/api/v1/test/expire-session','/api/v1/test/administrative-proof','/api/v1/test/session','/api/v1/test/admin-access','/api/v1/test/background','/api/v1/test/payments','/api/v1/test/notifications','/api/v1/test/retention','/api/v1/test/revoke-session','/api/v1/test/drop-next-response','/api/v1/test/operation-count'].includes(request.url)) {
    if (request.url === '/api/v1/commands' || request.url === '/api/v1/admin/access' || request.method === 'PUT' && request.url?.startsWith('/api/v1/photos/')) {
      const end = response.end.bind(response);
      response.end = (...args) => { if (dropNext && response.statusCode === 200) { dropNext = false; response.destroy(); return response; } return end(...args); };
    }
    application(request, response); return;
  }
  void (async () => {
    if (request.method !== 'POST' || !['127.0.0.1', '::1'].includes(request.socket.remoteAddress)) { response.writeHead(401); response.end(); return; }
    let bytes = 0; const chunks = [];
    for await (const chunk of request) { bytes += chunk.byteLength; if (bytes > 4096) throw new Error('Fixture request too large'); chunks.push(chunk); }
    const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid fixture envelope');
    let value;
    if(request.url==='/api/v1/test/administrative-proof'){
      const token=/^Bearer (.+)$/.exec(request.headers.authorization??'')?.[1];if(!token||!(await authority.authenticate(token)).ok||!['totp','email'].includes(input.kind)||Object.keys(input).some(key=>!['kind','address'].includes(key)))throw new Error('Confirmed fixture identity required');
      value={proof:authority.controlledProof(token,input.kind,input.address??'')};
    }else if (request.url === '/api/v1/test/session') {
      if (!input || Object.keys(input).length !== 1 || !['client', 'master','master2','stranger', 'superadmin', 'employee-catalog', 'employee-policy'].includes(input.fixture)) throw new Error('Invalid fixture identity');
      if(['master2','stranger'].includes(input.fixture)){
        value={token:await authority.issueSession(input.fixture,input.fixture==='master2'?'master':'client'),expiresAt:expires(clock.now())};
      }else if (!['client', 'master'].includes(input.fixture)) {
        const issued = clock.now(), userId = input.fixture === 'superadmin' ? 'super' : input.fixture;
        value = { token: await authority.issueSession(userId, 'admin'), expiresAt: expires(issued) };
      } else {
      const current = await authority.authenticate(fixtureSessions[input.fixture].token);
      if (!current.ok) {
        if (current.error.code !== 'Unauthorized') throw new Error('Fixture authority unavailable');
        const renewedAt = clock.now();
        fixtureSessions[input.fixture] = { token: await authority.issueSession(input.fixture, input.fixture), expiresAt: expires(renewedAt) };
      }
      value = fixtureSessions[input.fixture];
      }
    } else if (request.url === '/api/v1/test/admin-access') {
      if (typeof request.headers.authorization !== 'string' || !request.headers.authorization.startsWith('Bearer ')) throw new Error('Confirmed Superadmin session required');
      const token = request.headers.authorization.slice(7);
      if (input.action === 'assign' && Object.keys(input).length === 3 && ['employee-catalog', 'employee-policy'].includes(input.userId)) await authority.assignEmployee(token, input.userId, input.permissions);
      else if (input.action === 'settings_secret' && Object.keys(input).length === 3 && ['employee-catalog', 'employee-policy'].includes(input.userId)) await authority.setSettingsSecret(token, input.userId, input.secret);
      else if (input.action === 'revoke' && Object.keys(input).length === 2) await authority.revokeEmployee(token, input.userId);
      else if (input.action === 'revoke_settings' && Object.keys(input).length === 2) await authority.revokeSettingsAccess(token, input.userId);
      else if (input.action === 'seats' && Object.keys(input).length === 2) await authority.setSeats(token, input.seats);
      else throw new Error('Invalid fixture action');
      value = { applied: true };
    } else if(request.url==='/api/v1/test/notifications'){
      if(input.action==='configure'&&Object.keys(input).length===3&&['delivered','failed','unknown'].includes(input.status)&&typeof input.dropNextReply==='boolean'){notifications.control.status=input.status;notifications.control.dropNextReply=input.dropNextReply;}
      else if(input.action==='confirm'&&Object.keys(input).length===3&&typeof input.deliveryId==='string'&&['delivered','failed'].includes(input.status)){
        const delivery=(await repository.read()).deliveries[input.deliveryId];if(!delivery)throw new Error('Unknown controlled delivery');const result=await notifications.confirm(delivery,input.status);if(!result.ok)throw new Error('Controlled channel result refused');
      }else throw new Error('Invalid controlled notification action');value={applied:true};
    } else if(request.url==='/api/v1/test/retention'){
      let result;
      if(input.action==='hold'&&Object.keys(input).length===4&&typeof input.factId==='string'&&typeof input.hold==='boolean'&&(input.notBefore===null||Number.isSafeInteger(input.notBefore)))result=legalRetention.setRestrictions(input.factId,input.hold,input.notBefore);
      else if(input.action==='grant'&&Object.keys(input).length===3&&typeof input.photoId==='string'&&['completed_evidence','abandoned_upload'].includes(input.basis))result=legalRetention.grant(input.photoId,input.basis);
      else if(input.action==='extend'&&Object.keys(input).length===3&&typeof input.factId==='string'&&typeof input.policyVersion==='string')result=legalRetention.extend(input.factId,input.policyVersion);
      else throw new Error('Invalid controlled retention action');
      if(!result.ok)throw new Error('Controlled retention action refused');value={applied:true};
    } else if (request.url === '/api/v1/test/payments') {
      if (input.action === 'configure' && Object.keys(input).length === 3 && ['pending','unknown','success','failed'].includes(input.initialStatus) && typeof input.dropNextReply === 'boolean') {
        payments.control.initialStatus = input.initialStatus; payments.control.dropNextReply = input.dropNextReply;
      } else if (input.action === 'outcome' && Object.keys(input).length === 4 && typeof input.operationId === 'string') {
        const result = await payments.setOutcome(input.operationId, input.status, input.anomaly); if (!result.ok) throw new Error('Controlled observation rejected');
      } else throw new Error('Invalid controlled payment action');
      value = { applied: true };
    } else if (request.url === '/api/v1/test/background') {
      if (Object.keys(input).length !== 0) throw new Error('Invalid background trigger');
      value = await app.background.tick();
    } else if (request.url === '/api/v1/test/expire-session') {
      if(Object.keys(input).length!==0||typeof request.headers.authorization!=='string'||!request.headers.authorization.startsWith('Bearer '))throw new Error('Invalid test expiration');
      value={expired:await authority.expireSession(request.headers.authorization.slice(7))};
    } else if (request.url === '/api/v1/test/revoke-session') {
      if (!input || Object.keys(input).length !== 0 || typeof request.headers.authorization !== 'string' || !request.headers.authorization.startsWith('Bearer ')) throw new Error('Invalid test revocation');
      value = { revoked: await authority.revokeSession(request.headers.authorization.slice(7)) };
    } else if (request.url === '/api/v1/test/drop-next-response') {
      if (!input || Object.keys(input).length !== 0) throw new Error('Invalid test action'); dropNext = true; value = { armed: true };
    } else {
      if (!input || Object.keys(input).length !== 1 || typeof input.operationId !== 'string') throw new Error('Invalid test operation');
      value = { events: (await repository.read()).events.filter(event => event.operationId === input.operationId && event.type === 'operation:edit_draft').length };
    }
    response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'private, no-store' });
    response.end(JSON.stringify({ ok: true, value }));
  })().catch(() => { if (!response.headersSent) response.writeHead(400, { 'content-type': 'application/json', 'cache-control': 'no-store' }); response.end(JSON.stringify({ ok: false, error: { code: 'BadRequest' } })); });
});
server.listen(Number(process.env.PORT ?? 0), '127.0.0.1', () => process.stdout.write(JSON.stringify({ port: server.address().port }) + '\n'));
let stopping = false;
async function stop() {
  if (stopping) return; stopping = true; server.closeAllConnections(); await new Promise(resolve => server.close(resolve));await diagnostics.settled(); db.close();
  if (temporary) await rm(directory, { recursive: true, force: true });
}
process.once('SIGTERM', () => { void stop(); }); process.once('SIGINT', () => { void stop(); });
