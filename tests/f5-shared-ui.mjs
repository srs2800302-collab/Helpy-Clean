import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'vite';
import { uiText, text, codeText } from '@helpy/contracts';
import { startStand } from '../apps/backend/test/f5-stand.mjs';
import { LocalDatabase } from '../apps/backend/test/f3-d1-harness.mjs';
import { scope } from '../apps/backend/test/f2-fixtures.mjs';
import { syntheticPng } from '../apps/backend/test/f5-image-fixture.mjs';
import { BrowserApi } from '../apps/admin/src/infrastructure/browser-api.ts';
import { D1AtomicRepository } from '../apps/backend/dist/infrastructure/d1/d1-atomic-repository.js';
import { pack, unpack } from '../apps/backend/dist/infrastructure/d1/d1-codec.js';

// Device qualification, deliberately not part of portable CI. Only implemented
// product screens are driven; subsequent-stage commands use the typed API.
const root = path.resolve(import.meta.dirname, '..'), output = path.resolve(process.argv[2] ?? '');
if (!process.argv[2] || !process.env.HELPY_ADB_SERIAL) throw new Error('Usage: HELPY_ADB_SERIAL=<device> node tests/f5-shared-ui.mjs <new-evidence-directory>');
await mkdir(output);
const resumed = process.env.HELPY_F5_UI_RESUME ? JSON.parse(await readFile(path.resolve(process.env.HELPY_F5_UI_RESUME, 'report.json'), 'utf8')) : null;
const temporary = resumed?.workingDirectory ?? await mkdtemp(path.join(tmpdir(), 'helpy-f5-shared-ui-'));
if (path.dirname(temporary) !== path.resolve(tmpdir()) || !path.basename(temporary).startsWith('helpy-f5-shared-ui-')) throw new Error('Invalid isolated working directory');
const report = { ...(resumed ?? {}), status: 'RUNNING', started: new Date().toISOString(), stages: resumed?.stages ?? [], browserCommands: resumed?.browserCommands ?? [], workingDirectory: temporary };
for (const stage of report.stages) stage.apkSha256 ??= resumed?.apkSha256;
delete report.failure; delete report.failedStage; delete report.finished; delete report.exitCode; delete report.transportFailure;
if (resumed) report.previousEvidence = path.resolve(process.env.HELPY_F5_UI_RESUME);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const pkg = 'org.helpy.helpy_mobile.localtest', serial = process.env.HELPY_ADB_SERIAL;
const adb = (...args) => execFileSync(process.env.ADB ?? 'adb', ['-s', serial, ...args], { timeout: 30000, maxBuffer: 256 * 1024 * 1024 });
const shell = (...args) => adb('shell', ...args).toString();
const english = key => uiText('en', key);
let stand, vite, chrome, socket, evaluate, call, session, currentStage;
function nodes() {
  shell('uiautomator', 'dump', '/sdcard/helpy-f5-shared-ui.xml');
  return [...shell('cat', '/sdcard/helpy-f5-shared-ui.xml').matchAll(/<node\b[^>]*>/g)].map(([source]) => {
    const node = Object.fromEntries([...source.matchAll(/([a-z-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value.replaceAll('&amp;', '&').replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>')]));
    return { ...node, label: node['content-desc'] || node.text || '', rect: [...node.bounds.matchAll(/\d+/g)].map(match => Number(match[0])) };
  });
}
function tapNode(node) { assert.ok(node, 'Native control missing'); const [l, t, r, b] = node.rect; shell('input', 'tap', String(Math.round((l + r) / 2)), String(Math.round((t + b) / 2))); }
function tap(label, exact = true) { const state = nodes(); tapNode(state.find(node => node.clickable === 'true' && (exact ? node.label === label : node.label.includes(label))) ?? state.find(node => exact ? node.label === label : node.label.includes(label))); }
function input(value) { assert.match(value, /^[a-zA-Z0-9 :._-]+$/); shell('input', 'text', value.replaceAll(' ', '%s')); }
const back = () => shell('input', 'keyevent', '4');
async function nativeWait(condition, label) { for (let i = 0; i < 10; i++) { const state = nodes(); if (condition(state)) return state; await delay(500); } throw new Error('Native condition failed: ' + label); }
async function nativeCapture(name) {
  const state = nodes();
  if (!state.some(node => node.package === pkg)) { await writeFile(path.join(output, name + '.ui.json'), JSON.stringify({ externalActivity: true, packages: [...new Set(state.map(node => node.package))] }) + '\n'); return; }
  await writeFile(path.join(output, name + '.png'), adb('exec-out', 'screencap', '-p'));
  await writeFile(path.join(output, name + '.ui.json'), JSON.stringify(nodes().filter(node => node.label || node.class === 'android.widget.EditText').map(node => ({ label: node.password === 'true' ? '[masked]' : node.label, bounds: node.bounds, clickable: node.clickable, class: node.class, resourceId: node['resource-id'], package: node.package })), null, 2) + '\n');
}
async function browserWait(expression) { for (let i = 0; i < 400; i++) { if (await evaluate(expression)) return; await delay(100); } throw new Error('Browser condition failed: ' + expression); }
async function click(selector) { await browserWait(`!!document.querySelector(${JSON.stringify(selector)})&&!document.querySelector(${JSON.stringify(selector)}).disabled`); await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`); }
async function browserCapture(name) { const shot = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, session); await writeFile(path.join(output, name + '.png'), Buffer.from(shot.data, 'base64')); await writeFile(path.join(output, name + '.txt'), await evaluate('document.body.innerText')); }
async function inspect(name) {
  const db = new LocalDatabase(path.join(temporary, 'backend/state.sqlite'), { openExisting: true, f5: true });
  try { assert.equal(db.sqlite.prepare('PRAGMA integrity_check').get().integrity_check, 'ok'); assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
    const state = await new D1AtomicRepository(db).read();
    await writeFile(path.join(output, name + '.state.json'), pack({ state, receipts: db.sqlite.prepare('SELECT * FROM operation_receipts ORDER BY operation_id,chunk_index').all() }) + '\n'); return state;
  } finally { db.close(); }
}
async function stage(name, action) { currentStage = name; if (report.stages.some(value => value.name === name && value.status === 'PASS')) { console.log(name + ': retained prior proof'); return; } await action(); report.stages.push({ name, status: 'PASS', apkSha256: report.apkSha256, at: new Date().toISOString() }); await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n'); console.log(name + ': PASS'); }
try {
  assert.equal(shell('getprop', 'ro.build.version.sdk').trim(), '35', 'This continuation is qualified on Redmi API35 only');
  const installed = shell('pm', 'path', pkg).trim().replace(/^package:/, ''); assert.ok(installed.startsWith('/data/app/'));
  report.apkSha256 = hash(adb('exec-out', 'cat', installed)); report.device = { serial, api: 35, model: shell('getprop', 'ro.product.model').trim() };
  if (resumed?.apkSha256 && resumed.apkSha256 !== report.apkSha256) report.apkTransition = { previous: resumed.apkSha256, current: report.apkSha256, mobileDelta: 'FinancialRecordCard expansion/scroll PageStorage keys only; preceding unchanged mechanisms retain their original APK bindings' };
  stand = await startStand(path.join(temporary, 'backend'), { port: 3000 });
  adb('reverse', 'tcp:3000', 'tcp:3000');
  // Synchronous ADB inspection suspends this driver's event loop. Give its
  // observation client fresh sockets, rather than reuse a timed-out idle pool.
  const observationFetch = (url, options) => new Promise((resolve, reject) => {
    const request = httpRequest(new URL(stand.origin + url), { method: options.method, headers: options.headers, signal: options.signal, agent: false }, response => {
      resolve(new Response(Readable.toWeb(response), { status: response.statusCode, headers: Object.fromEntries(Object.entries(response.headers).filter(([, value]) => value !== undefined).map(([key, value]) => [key, Array.isArray(value) ? value.join(', ') : value])) }));
    });
    request.once('error', error => { report.transportFailure = { message: error.message, code: error.code, path: url }; reject(error); }); request.end(options.body);
  });
  stand.control = async (route, input, token) => {
    const response = await observationFetch('/api/v1/test/' + route, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, signal: AbortSignal.timeout(60000), body: JSON.stringify(input) });
    const value = await response.json(); assert.equal(response.status, 200); assert.equal(value.ok, true); return value.value;
  };
  const api = async fixture => { const client = new BrowserApi(observationFetch, 30000); if (fixture) client.open((await stand.control('session', { fixture })).token); return client; };
  const [admin, client, master, other, publicApi] = await Promise.all(['superadmin', 'client', 'master', 'master2', null].map(api));
  const command = (client, id, command) => client.command({ operationId: id, command });
  const before = await inspect('initial'), oldSnapshot = before.jobs['conversation-job'].snapshot;
  let browserPort = resumed?.browserPort ?? 0;
  if (resumed && !browserPort) {
    const history = new DatabaseSync(path.join(temporary, 'chrome/Default/History'), { readOnly: true });
    try { const row = history.prepare("SELECT url FROM urls WHERE url LIKE 'http://127.0.0.1:%' ORDER BY last_visit_time DESC LIMIT 1").get(); if (row) browserPort = Number(new URL(row.url).port); }
    finally { history.close(); }
  }
  const local = process.env.HELPY_LOCAL_TEST, endpoint = process.env.HELPY_BACKEND_URL;
  process.env.HELPY_LOCAL_TEST = 'true'; process.env.HELPY_BACKEND_URL = stand.origin;
  try { vite = await createServer({ root: path.join(root, 'apps/admin'), configFile: path.join(root, 'apps/admin/vite.config.ts'), server: { host: '127.0.0.1', port: browserPort, strictPort: true } }); }
  finally { if (local === undefined) delete process.env.HELPY_LOCAL_TEST; else process.env.HELPY_LOCAL_TEST = local; if (endpoint === undefined) delete process.env.HELPY_BACKEND_URL; else process.env.HELPY_BACKEND_URL = endpoint; }
  await vite.listen(); const browserOrigin = `http://127.0.0.1:${vite.httpServer.address().port}`;
  report.browserPort = vite.httpServer.address().port;
  chrome = spawn(process.env.CHROME_EXECUTABLE ?? 'google-chrome', ['--headless=new', '--disable-gpu', '--no-first-run', '--password-store=basic', '--window-size=1600,1000', '--remote-debugging-port=0', '--user-data-dir=' + path.join(temporary, 'chrome'), 'about:blank'], { detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
  const debug = await new Promise((resolve, reject) => { let buffer = ''; const timer = setTimeout(() => reject(new Error('Chrome startup timeout')), 20000); chrome.stderr.on('data', bytes => { buffer += bytes; const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(buffer); if (match) { clearTimeout(timer); resolve(match[1]); } }); chrome.once('error', reject); });
  socket = new WebSocket(debug); await once(socket, 'open'); let sequence = 0; const pending = new Map();
  socket.onmessage = event => { const message = JSON.parse(event.data), task = pending.get(message.id); if (task) { clearTimeout(task.timer); pending.delete(message.id); if (message.error) task.reject(new Error(JSON.stringify(message.error))); else task.resolve(message.result); }
    if (message.method === 'Network.requestWillBeSent' && message.params.request.url === browserOrigin + '/api/v1/commands') { const envelope = JSON.parse(message.params.request.postData); report.browserCommands.push({ operationId: envelope.operationId, type: envelope.command.type, resource: envelope.command.jobId ?? envelope.command.requestId ?? envelope.command.chatId ?? envelope.command.key ?? envelope.command.policy?.version ?? envelope.command.draft?.version ?? null }); } };
  call = (method, params = {}, sessionId) => new Promise((resolve, reject) => { const id = ++sequence, timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, 30000); pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
  const target = await call('Target.createTarget', { url: 'about:blank' }); session = (await call('Target.attachToTarget', { targetId: target.targetId, flatten: true })).sessionId;
  await call('Target.activateTarget', { targetId: target.targetId }); await call('Page.bringToFront', {}, session);
  evaluate = async expression => { const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, session); if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails)); return result.result.value; };
  await call('Network.enable', {}, session); await call('Page.enable', {}, session); await call('Page.navigate', { url: browserOrigin }, session);
  await browserWait('!!document.querySelector("#session-token")');
  await evaluate(`document.querySelector('#session-token').value=${JSON.stringify((await stand.control('session', { fixture: 'superadmin' })).token)};document.querySelector('form').requestSubmit()`);
  let published = (await publicApi.query({ type: 'public_catalog' })).catalog, policy = await client.query({ type: 'configuration' });
  await stage('INT-02-admin-publication', async () => {
    await click('[data-action=createDraft]');
    const textId = before.published[before.current].categories[0].title;
    await evaluate(`(()=>{const input=document.querySelector('.context-texts select');input.value=${JSON.stringify(textId)};input.dispatchEvent(new Event('change'));})()`);
    for (const locale of ['th', 'ru', 'en']) await evaluate(`(()=>{const input=document.querySelector('textarea[lang=${locale}]');input.value='SYNTHETIC R3 ${locale} UI PUBLICATION';input.dispatchEvent(new Event('input'));})()`);
    await click('[data-action=saveDraft]'); await click('#approval-confirmation'); await click('[data-action=approveSet]');
    await click('[data-action=publish]'); await click('dialog [data-action=publish]'); await browserWait('!!document.querySelector("[data-action=createDraft]")');
    published = (await publicApi.query({ type: 'public_catalog' })).catalog;
    for (const locale of ['th', 'ru', 'en']) assert.equal(published.texts.find(item => item.id === textId).editions[locale], `SYNTHETIC R3 ${locale} UI PUBLICATION`);
    await click('[data-action=systemSettings]'); await browserWait('!!document.querySelector("[data-policy-field=supportRequestPhotoLimit]")');
    await evaluate(`(()=>{const field=document.querySelector('[data-policy-field=supportRequestPhotoLimit]');field.value='4';field.dispatchEvent(new Event('input'));const at=document.querySelector('[data-policy-field=effectiveAt]');at.value=new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,19);at.dispatchEvent(new Event('input'));window.confirm=()=>true;document.querySelector('.system-settings-form').requestSubmit();})()`);
    await browserWait('document.querySelectorAll("[data-policy-setting]").length===29');
    for (let i = 0; i < 100; i++) { policy = await client.query({ type: 'configuration' }); if (policy.supportRequestPhotoLimit === 4) break; await delay(100); }
    assert.equal(policy.supportRequestPhotoLimit, 4); assert.deepEqual((await inspect('published')).jobs['conversation-job'].snapshot, oldSnapshot);
    await browserCapture('admin-policy'); report.catalogKey = published.key; report.policyVersion = policy.version;
  });
  shell('am', 'force-stop', pkg);
  const pickerComponent = shell('cmd', 'package', 'resolve-activity', '--brief', '-a', 'android.provider.action.PICK_IMAGES', '-t', 'image/*').trim().split('\n').at(-1);
  assert.match(pickerComponent, /^[a-zA-Z0-9_.]+\/[a-zA-Z0-9_.$]+$/, 'Android Photo Picker must resolve on API35');
  const pickerPackage = pickerComponent.split('/')[0];
  const isPickerNode = node => node.package === pickerPackage && pickerPackage !== pkg;
  const isSystemPicker = state => state.some(isPickerNode);
  for (let i = 0; i < 4 && (isSystemPicker(nodes()) || nodes().some(node => node.package?.includes('documentsui'))); i++) { back(); await delay(400); }
  shell('am', 'start', '-W', '-f', '0x10008000', '-n', pkg + '/org.helpy.helpy_mobile.MainActivity'); await delay(1500);
  await nativeWait(state => state.some(node => node.package === pkg), 'localTest foreground after previous picker cancellation');
  async function language(locale) { tapNode(nodes().find(node => ['th', 'ru', 'en'].some(current => node.label === text(current, 'language')))); await delay(200); tap({ th: 'ไทย', ru: 'Русский', en: 'English' }[locale]); await delay(300); }
  async function connect(role) {
    await nativeWait(state => state.some(node => node.label === english('localWorkspace')), 'workbench before attaching a credential');
    const existing = nodes(); if (existing.some(node => node.label.startsWith(english('confirmedSession') + ': ' + role + ' /'))) return;
    if (existing.some(node => node.label === english('disconnect'))) { tap(english('disconnect')); await delay(500); }
    const field = (await nativeWait(state => state.some(node => node.class === 'android.widget.EditText' && node.password === 'true'), 'masked session field')).find(node => node.class === 'android.widget.EditText' && node.password === 'true');
    tapNode(field); input((await stand.control('session', { fixture: role })).token); back(); tap(english('connect'));
    await nativeWait(state => state.some(node => node.label.includes(english('confirmedSession') + ': ' + role)), 'confirmed ' + role);
  }
  async function openWorkbench() {
    for (let i = 0; i < 8; i++) {
      const state = nodes();
      if (state.some(node => node.label.startsWith(english('confirmedSession') + ':'))) return;
      if (state.some(node => node.label === english('localWorkspace') && node.clickable === 'true')) { tap(english('localWorkspace')); return; }
      if (state.some(node => node.label === english('settings') && node.clickable === 'true')) { tap(english('settings')); tap(english('localWorkspace')); return; }
      back(); await delay(600);
    }
    throw new Error('Cannot open the real localTest workbench');
  }
  async function enterSupportFromSettings() {
    tap(english('contactHelpy'));
    await nativeWait(state => state.some(node => node.label === english('supportTitle')), 'support desk');
  }
  async function openSupportForm(form = true) {
    back(); await delay(500); await enterSupportFromSettings();
    if (form) await nativeWait(state => state.some(node => node.class === 'android.widget.EditText'), 'support reason');
  }
  async function returnFromSupportSubmission(role) {
    const settings = state => state.some(node => node.label === english('contactHelpy') && node.clickable === 'true') && !state.some(node => node.label === english('supportTitle'));
    const state = await nativeWait(state => settings(state) || state.some(node => node.label === english('mutationUncertain')), 'support submission return or uncertain result');
    if (!settings(state)) {
      await nativeCapture('support-uncertain-' + role);
      tap(english('retry'));
      await nativeWait(settings, 'confirmed support submission returned to settings');
      report['supportReplay-' + role] = true;
    }
    await nativeCapture('support-return-' + role);
    await enterSupportFromSettings();
    await nativeWait(state => state.some(node => node.class === 'android.widget.EditText'), 'new support form on reentry');
  }
  async function revealSupportAction(key) {
    const label = english(key);
    for (let i = 0; i < 12; i++) {
      const state = nodes();
      if (state.some(node => node.label === label && node.clickable === 'true')) return;
      const [l, t, r, b] = state.find(node => node.package === pkg).rect;
      const x = String(Math.round((l + r) / 2));
      shell('input', 'swipe', x, String(Math.round(t + (b - t) * 0.8)), x, String(Math.round(t + (b - t) * 0.3)), '400');
      await delay(400);
    }
    throw new Error('Support action not visible: ' + label);
  }
  async function returnToWorkbench() { for (let i = 0; i < 6; i++) { if (nodes().some(node => node.label === english('confirmedSession') || node.label.startsWith(english('confirmedSession') + ':'))) return; back(); await delay(600); } throw new Error('Did not return to the confirmed workbench'); }
  async function openDialog(jobId) { tap(english('dialogs')); await nativeWait(state => state.some(node => node.label.includes(jobId)), 'dialog ' + jobId); tap(jobId, false); await nativeWait(state => state.some(node => node.label === english('temporaryChat') || node.label === english('workingChat')), 'chat mode'); }
  async function sendNative(value) {
    const state = await inspect('message-check'); if (Object.values(state.messages).some(message => message.original === value)) return;
    const ready = await nativeWait(state => state.some(node => node.class === 'android.widget.EditText'), 'message composer ready');
    tapNode(ready.find(node => node.class === 'android.widget.EditText')); shell('input', 'keycombination', 'KEYCODE_CTRL_LEFT', 'KEYCODE_A'); shell('input', 'keyevent', '67'); input(value); back(); await nativeWait(state => state.some(node => node.label === english('sendMessage') && node.clickable === 'true'), 'send enabled'); tap(english('sendMessage')); await delay(700);
    for (let i = 0; i < 100; i++) { if (Object.values((await inspect('message-confirmed')).messages).some(message => message.original === value)) return; await delay(200); }
    throw new Error('Mobile message not found in persistent Backend: ' + value);
  }
  const imageFile = path.join(temporary, 'helpy-f5-shared-ui.png'); await writeFile(imageFile, syntheticPng);
  shell('ls', '/sdcard/Download'); adb('push', imageFile, '/sdcard/Download/helpy-f5-shared-ui.png');
  shell('am', 'broadcast', '-a', 'android.intent.action.MEDIA_SCANNER_SCAN_FILE', '-d', 'file:///sdcard/Download/helpy-f5-shared-ui.png');
  async function pickNative() {
    tap(english('addPhoto'));
    const state = await nativeWait(isSystemPicker, 'Android Photo Picker');
    const exact = state.filter(node => isPickerNode(node) && node.label === 'helpy-f5-shared-ui.png');
    if (exact.length === 1) {
      tapNode(exact[0]);
      await delay(400);
    }
    // Android Photo Picker may expose dates instead of filenames. Never tap a
    // guessed thumbnail on a physical device containing private photos.
    if (isSystemPicker(nodes())) {
      if (process.env.HELPY_F5_PICKER_MANUAL !== 'true') {
        throw new Error('Photo Picker requires explicit synthetic-file selection: rerun/resume with HELPY_F5_PICKER_MANUAL=true; choose only Download/helpy-f5-shared-ui.png, then confirm Add if shown.');
      }
      console.log('PHOTO PICKER: select only Download/helpy-f5-shared-ui.png and confirm Add if shown.');
      const deadline = Date.now() + 120000;
      while (Date.now() < deadline) {
        const current = nodes();
        if (!isSystemPicker(current) && current.some(node => node.package === pkg)) break;
        await delay(500);
      }
    }
    await nativeWait(current => !isSystemPicker(current) && current.some(node => node.package === pkg), 'return from Android Photo Picker');
    await delay(1200);
  }
  function assertSyntheticPhoto(id, role, kind) {
    const db = new LocalDatabase(path.join(temporary, 'backend/state.sqlite'), { openExisting: true, f5: true });
    try {
      const row = db.sqlite.prepare('SELECT value_payload FROM infrastructure_settings WHERE setting_key=?').get('photo-lifecycle:' + hash(id));
      assert.ok(row, 'Selected photo has no durable registration');
      const record = unpack(row.value_payload), photo = record.photo;
      assert.equal(record.state, 'registered');
      assert.equal(photo.id, id);
      assert.equal(photo.businessRef.kind, kind);
      assert.equal(record.signatureDigest, hash(JSON.stringify(['photo_store', id, photo.ownerId, role, kind, photo.businessRef.id, 'image/png', hash(syntheticPng)])), 'Photo Picker returned a source other than the synthetic fixture');
    } finally { db.close(); }
  }
  await stage('INT-02-mobile-dynamic-catalog', async () => {
    // The catalog on this fresh process is already the UI-published revision.
    for (const locale of ['en', 'ru', 'th']) { await language(locale); await nativeWait(state => state.some(node => node.label.includes(`SYNTHETIC R3 ${locale} UI PUBLICATION`)), 'published ' + locale + ' catalog on Mobile'); await nativeCapture('mobile-catalog-' + locale); }
    await language('en'); await openWorkbench(); await connect('client');
    report.mobilePackage = pkg; report.mobileRebuilt = false;
  });
  if (resumed) { await language('en'); await openWorkbench(); }
  async function createJob(id) {
    if ((await inspect('job-existence')).jobs[id]?.state && (await client.query({ type: 'job', jobId: id })).job.state !== 'draft') return;
    const adminCatalog = (await admin.query({ type: 'admin_catalog' })).current, item = scope(adminCatalog, 'washer', 'install_connect', id), empty = structuredClone(item);
    for (const key of Object.keys(empty.photos)) empty.photos[key] = [];
    const draft = { items: [empty], cep: '1000', publicAddress: 'Synthetic public street', address: 'Synthetic R3 private address', point: { latitude: 13.7563, longitude: 100.5018 }, details: { building: 'Synthetic R3 building', floor: '7', unit: '701' } };
    await command(client, id + '-new', { type: 'new_job', id, draft });
    for (const photoId of Object.values(item.photos).flat()) await client.uploadPhoto(photoId, photoId + '-upload', { kind: 'job', id }, 'image/png', syntheticPng);
    await command(client, id + '-edit', { type: 'edit_draft', jobId: id, draft: { ...draft, items: [item] }, expectedDraftRevision: (await client.query({ type: 'job', jobId: id })).job.draftRevision });
    await command(client, id + '-publish', { type: 'publish_job', jobId: id });
    for (const [actor, masterId] of [[master, 'master'], [other, 'master2']]) await command(actor, id + '-' + masterId + '-offer', { type: 'initial_offer', jobId: id, id: id + '-' + masterId + '-offer-id', chatId: id + '-' + masterId + '-chat' });
    await command(other, id + '-discarded-message', { type: 'message', id: id + '-discarded-message-id', chatId: id + '-master2-chat', original: 'SYNTHETIC R3 discarded text ' + id, photoIds: [], sender: 'user' });
  }
  async function backgroundUntil(condition) { for (let i = 0; i < 64; i++) { if (await condition()) return; await stand.control('background', {}); } throw new Error('Common background transition did not converge'); }
  for (const method of ['cash', 'card']) await stage('INT-03-04-mobile-' + method, async () => {
    const id = 'r3-ui-' + method; let saved = (await inspect('resume-' + method)).jobs[id];
    if (saved?.state === 'completed') {
      assert.equal(saved.snapshot.catalogKey, published.key); assert.equal(saved.financial.policyVersion, policy.version);
      const state = await inspect('completed-' + method); if (method === 'cash') assert.equal(state.ledger['commission:' + id].change, 300n);
      report[method] = { jobId: id, chatId: saved.chatId, catalog: saved.snapshot.catalogKey, policy: saved.financial.policyVersion, commission: method === 'cash' ? '300' : null, payout: method === 'card' ? String(state.payouts[id].amount) : null, retainedEvidence: report.previousEvidence };
      await connect('client'); return;
    }
    if (!saved) { await createJob(id); saved = (await inspect('created-' + method)).jobs[id]; }
    if (saved.state === 'published') {
      await connect('client'); await openDialog(id); await sendNative('SYNTHETIC R3 client negotiation ' + method); await nativeCapture('client-temporary-' + method); await returnToWorkbench();
      await connect('master'); await openDialog(id); await sendNative('SYNTHETIC R3 master negotiation ' + method); await nativeCapture('master-temporary-' + method);
      await command(master, id + '-final', { type: 'final_application', jobId: id, masterId: 'master', confirmed: true, amount: '1000', recipientId: 'client' });
      await command(client, id + '-select', { type: 'select_master', jobId: id, masterId: 'master', confirmed: true, amount: '1000' });
      if (method === 'cash') await command(client, id + '-cash', { type: 'cash', jobId: id });
      else { await command(client, id + '-pay', { type: 'initiate_payment', jobId: id, id: id + '-incoming', route: 'card' }); await backgroundUntil(async () => (await client.query({ type: 'job', jobId: id })).job.state === 'assigned'); }
    } else { await connect('master'); await openDialog(id); }
    await nativeWait(state => state.some(node => node.label === english('workingChat')), 'working mode same mounted Mobile chat');
    if (!nodes().some(node => node.label === english('remove'))) await pickNative();
    const workingText = 'SYNTHETIC R3 working evidence ' + method;
    await sendNative(workingText);
    const workingMessage = Object.values((await inspect('working-photo-' + method)).messages).find(message => message.original === workingText);
    assert.ok(workingMessage); assert.equal(workingMessage.photoIds.length, 1);
    assertSyntheticPhoto(workingMessage.photoIds[0], 'master', 'chat');
    await nativeCapture('master-working-' + method); await returnToWorkbench();
    const addressField = nodes().filter(node => node.class === 'android.widget.EditText').at(-1); tapNode(addressField); shell('input', 'keycombination', 'KEYCODE_CTRL_LEFT', 'KEYCODE_A'); shell('input', 'keyevent', '67'); input(id); back(); tap(english('addressMap'));
    await nativeWait(state => state.some(node => node.label.includes('Synthetic R3 private address')), 'assigned address'); await nativeCapture('master-address-' + method); await returnToWorkbench();
    await command(client, id + '-accept', { type: 'accept_work', jobId: id, accepted: true, explanation: '' }); await command(master, id + '-complete', { type: 'complete', jobId: id });
    await command(client, id + '-review', { type: 'review', jobId: id, id: id + '-review-id', stars: 5, marks: [], comment: 'Synthetic R3 review' });
    if (method === 'card') await backgroundUntil(async () => (await master.query({ type: 'payout', jobId: id })).settled);
    tap(english('finance')); await delay(1000); await nativeCapture('master-finance-' + method); await returnToWorkbench();
    const state = await inspect('completed-' + method); assert.equal(state.jobs[id].state, 'completed'); assert.equal(state.jobs[id].snapshot.catalogKey, published.key); assert.equal(state.jobs[id].financial.policyVersion, policy.version);
    assert.equal(state.jobs[id].chatId, id + '-master-chat');
    if (state.messages[id + '-discarded-message-id']) { assert.ok(state.chatPurges[id + '-master2-chat']); assert.equal(state.messages[id + '-discarded-message-id'].original, null); }
    assert.ok(!(await other.query({ type: 'dialogs' })).dialogs.some(value => value.id === id + '-master2-chat'));
    await connect('client'); report[method] = { jobId: id, chatId: state.jobs[id].chatId, catalog: state.jobs[id].snapshot.catalogKey, policy: state.jobs[id].financial.policyVersion, commission: method === 'cash' ? String(state.ledger['commission:' + id].change) : null, payout: method === 'card' ? String(state.payouts[id].amount) : null };
  });
  for (const role of ['client', 'master']) await stage('INT-05-support-ui-' + role, async () => {
    await connect(role);
    const reason = 'SYNTHETIC R3 UI support ' + role;
    let request = (await admin.query({ type: 'support_requests' })).requests.find(value => value.reason === reason);
    const submittedHere = !request;
    await openSupportForm(submittedHere);
    if (submittedHere) {
      tapNode(nodes().find(node => node.class === 'android.widget.EditText')); input(reason); back();
      await pickNative(); await nativeCapture('support-form-' + role); tap(english('sendSupportRequest'));
    }
    for (let i = 0; i < 100; i++) { request = (await admin.query({ type: 'support_requests' })).requests.find(value => value.reason === reason); if (request) break; await delay(100); }
    assert.ok(request); assert.equal(request.photoIds.length, 1);
    assertSyntheticPhoto(request.photoIds[0], role, 'support_draft');
    if (submittedHere || nodes().some(node => node.label === english('mutationUncertain')) || !nodes().some(node => node.label === english('supportTitle'))) {
      await returnFromSupportSubmission(role);
    }
    assert.equal((await admin.query({ type: 'support_requests' })).requests.filter(value => value.reason === reason).length, 1);
    const actor = role === 'client' ? client : master, financialBefore = pack((await inspect('support-before-' + role)).ledger);
    await assert.rejects(command(actor, 'r3-user-open-' + role, { type: 'support', id: 'r3-illegal-support-' + role, userId: role, userRole: role, basis: 'contact', basisId: request.id }), error => error.code === 'Forbidden');
    const closed = request.chatId && (await actor.query({ type: 'dialogs' })).dialogs.find(value => value.id === request.chatId)?.mode === 'closed';
    if (!closed) {
    await click('[data-action=dialogs]'); if (await evaluate('!!document.querySelector(".conversation-heading")')) await click('.conversation-heading button');
    await click(request.chatId ? '[data-dialog="' + request.chatId + '"]' : '[data-open-support-request="' + request.id + '"]');
    await browserWait('!!document.querySelector("[data-conversation-text]")');
    request = (await admin.query({ type: 'support_requests' })).requests.find(value => value.id === request.id); assert.ok(request.chatId);
    await evaluate("document.querySelector('#interface-language').value='ru';document.querySelector('#interface-language').dispatchEvent(new Event('change'))");
    await browserWait(`document.body.textContent.includes(${JSON.stringify('ru:' + reason)})`); await browserCapture('admin-support-translation-' + role);
    await evaluate("document.querySelector('#interface-language').value='en';document.querySelector('#interface-language').dispatchEvent(new Event('change'))");
    await browserWait('!!document.querySelector(".photo-thumbnail img")'); await click('.photo-thumbnail'); await browserWait('!!document.querySelector("dialog.photo-viewer")'); await browserCapture('admin-support-photo-' + role); await click('[data-photo-close]');
    if (!(await admin.query({ type: 'chat_history', chatId: request.chatId })).messages.some(value => value.original === 'SYNTHETIC R3 HELPY reply ' + role)) {
      await evaluate(`(()=>{const input=document.querySelector('[data-conversation-text]');input.value='SYNTHETIC R3 HELPY reply ${role}';input.dispatchEvent(new Event('input'));})()`); await click('[data-send-message]');
    }
    await browserWait(`document.querySelector('[data-conversation-history]').textContent.includes('SYNTHETIC R3 HELPY reply ${role}')`);
    await revealSupportAction('openSupportChat'); tap(english('openSupportChat'));
    await nativeWait(state => state.some(node => node.label.includes('SYNTHETIC R3 HELPY reply ' + role)), 'same HELPY reply on Mobile');
    await sendNative('SYNTHETIC R3 Mobile support reply ' + role); await nativeCapture('mobile-support-chat-' + role);
    await click('[data-action=refresh]'); await browserWait(`document.querySelector('[data-conversation-history]').textContent.includes('SYNTHETIC R3 Mobile support reply ${role}')`); await browserCapture('admin-support-reply-' + role);
    tap(english('closeSupport')); await delay(300); tap(english('closeSupport')); await delay(700);
    for (let i = 0; i < 100; i++) { if ((await actor.query({ type: 'dialogs' })).dialogs.find(value => value.id === request.chatId).mode === 'closed') break; await delay(200); }
    assert.equal((await actor.query({ type: 'dialogs' })).dialogs.find(value => value.id === request.chatId).mode, 'closed');
    } else { back(); await delay(400); back(); await delay(400); }
    const withdrawnReason = 'SYNTHETIC R3 UI withdrawal ' + role;
    const previousWithdrawal = (await admin.query({ type: 'support_requests' })).requests.find(value => value.reason === withdrawnReason);
    await openWorkbench(); await openSupportForm(!previousWithdrawal);
    if (!previousWithdrawal) {
      tapNode(nodes().find(node => node.class === 'android.widget.EditText')); input(withdrawnReason); back(); tap(english('sendSupportRequest'));
      await returnFromSupportSubmission(role + '-withdrawal');
    } else if (nodes().some(node => node.label === english('mutationUncertain')) || !nodes().some(node => node.label === english('supportTitle'))) {
      await returnFromSupportSubmission(role + '-withdrawal');
    }
    if ((await admin.query({ type: 'support_requests' })).requests.find(value => value.reason === withdrawnReason)?.status !== 'withdrawn') { await revealSupportAction('withdrawSupportRequest'); tap(english('withdrawSupportRequest')); await delay(300); tap(english('withdrawSupportRequest')); await delay(600); }
    for (let i = 0; i < 100; i++) { if ((await admin.query({ type: 'support_requests' })).requests.find(value => value.reason === withdrawnReason)?.status === 'withdrawn') break; await delay(200); }
    const withdrawn = (await admin.query({ type: 'support_requests' })).requests.find(value => value.reason === withdrawnReason); assert.ok(withdrawn); assert.equal(withdrawn.status, 'withdrawn');
    const after = await inspect('support-after-' + role); assert.equal(pack(after.ledger), financialBefore);
    report['support-' + role] = { requestId: request.id, chatId: request.chatId, photoIds: request.photoIds, withdrawnId: withdrawn.id, status: 'closed', financialFactsUnchanged: true };
    back(); await delay(400); tap(english('localWorkspace'));
  });
  await stage('INT-04-resolution-settlement-admin-projection', async () => {
    const jobId = 'r3-ui-resolution', cancellationId = jobId + '-cancellation', caseId = 'case:' + cancellationId, photoId = jobId + '-photo', messageId = jobId + '-evidence';
    await createJob(jobId);
    await command(master, jobId + '-final', { type: 'final_application', jobId, masterId: 'master', confirmed: true, amount: '1000', recipientId: 'client' });
    await command(client, jobId + '-select', { type: 'select_master', jobId, masterId: 'master', confirmed: true, amount: '1000' });
    await command(client, jobId + '-pay', { type: 'initiate_payment', jobId, id: jobId + '-incoming', route: 'card' });
    await backgroundUntil(async () => (await client.query({ type: 'job', jobId })).job.state === 'assigned');
    await master.uploadPhoto(photoId, photoId + '-upload', { kind: 'chat', id: jobId + '-master-chat' }, 'image/png', syntheticPng);
    await command(master, messageId, { type: 'message', id: messageId, chatId: jobId + '-master-chat', original: 'Synthetic partial work evidence', photoIds: [photoId], sender: 'user' });
    await command(master, cancellationId, { type: 'cancel', jobId, id: cancellationId, reason: 'Synthetic partial cancellation', explanation: 'Synthetic performed work', evidence: [photoId], remainingWork: 'Synthetic unfinished work', classification: 'partial', confirmed: true });
    await command(client, jobId + '-response', { type: 'cancellation_response', jobId, workStopped: true, financialConsent: false, explanation: 'Synthetic disputed amount', remainingWork: 'Synthetic client remaining work', evidence: [] });
    await click('[data-action=platformInbox]');
    const inbox = await admin.query({ type: 'platform_inbox', cursor: null, limit: 50 }), event = inbox.events.find(value => value.type === 'resolution_opened' && value.resource?.id === jobId); assert.ok(event);
    const inspectionOperation = report.browserCommands.findLast(value => value.type === 'inspect_resolution')?.operationId;
    const recovery = inspectionOperation ? `[data-recovered-operation="${inspectionOperation}"] button` : null;
    if (recovery && await evaluate(`!!document.querySelector(${JSON.stringify(recovery)})`)) await click(recovery);
    else { await click(`[data-inbox-event="${event.id}"] [data-activity-action=reviewRequest]`); await click('[data-activity-action=inspectCase]'); }
    await browserWait(`!!document.querySelector('[data-resolution-inspection="${caseId}"]')||!!document.querySelector('[data-activity-action=retry]:not(:disabled)')`);
    await evaluate(`(()=>{const retry=document.querySelector('[data-activity-action=retry]:not(:disabled)');if(!document.querySelector('[data-resolution-inspection="${caseId}"]')&&retry)retry.click();})()`);
    await browserWait(`!!document.querySelector('[data-resolution-inspection="${caseId}"]')`); await browserCapture('admin-resolution-materials');
    for (const locale of ['th', 'ru', 'en']) {
      await evaluate(`document.querySelector('#interface-language').value='${locale}';document.querySelector('#interface-language').dispatchEvent(new Event('change'))`);
      assert.equal(await evaluate('document.body.textContent.includes("{count}")'), false);
      await browserCapture('admin-resolution-materials-' + locale);
    }
    assert.ok((await admin.query({ type: 'admin_audit', from: 0, to: Math.floor(Date.now() / 1000) + 60, operation: null, status: null, identifier: caseId, cursor: null, limit: 50 })).rows.some(value => value.type === 'resolution_inspected'));
    await command(admin, jobId + '-decision', { type: 'decide_resolution', caseId, decision: { id: jobId + '-decision-id', type: 'partial', reason: 'Synthetic reviewed partial work', evidence: [cancellationId, messageId], facts: { arrived: true, partialWork: true, voluntaryRefusalProven: false, acceptanceReviewed: false, historyReviewed: true }, shares: { clientRefund: '400', masterCompensation: '300' } } });
    await backgroundUntil(async () => { const state = await inspect('settlement-progress'); return Object.values(state.obligations).filter(value => value.jobId === jobId).every(value => value.settled); });
    const state = await inspect('settled'); assert.equal(state.jobs[jobId].state, 'cancelled');
    const obligations = Object.values(state.obligations).filter(value => value.jobId === jobId); assert.equal(obligations.length, 2);
    assert.equal(obligations.find(value => value.kind === 'refund').amount, 400n); assert.equal(obligations.find(value => value.kind === 'compensation').amount, 300n);
    report.resolution = { jobId, caseId, cancellationId, decisionId: jobId + '-decision-id', obligations: obligations.map(value => ({ id: value.id, kind: value.kind, amount: String(value.amount), settled: value.settled })) };
  });
  await stage('INT-01-05-finance-inbox-common-ids', async () => {
    await click('[data-action=finance]');
    await browserWait("!!document.querySelector('[data-master-search] button:not(:disabled)')");
    await evaluate(`document.querySelector('[data-master-search]').open=true;const input=document.querySelector('[data-activity-field=searchMaster]');input.value='master';input.dispatchEvent(new Event('input'))`);
    await click('[data-master-search] button');
    await click('[data-master-choice=master]'); await browserWait(`!!document.querySelector('[data-financial-history-record*="r3-ui-card"]')`);
    await evaluate("document.querySelector('[data-financial-history]').open=true");
    await browserCapture('admin-financial-shared-resources');
    const view = await master.query({ type: 'financial_overview', masterId: 'master', cursor: null, limit: 50 });
    for (const jobId of ['r3-ui-card', 'r3-ui-resolution']) assert.ok(view.records.some(value => value.id.includes(jobId)));
    async function financialPublicContext(view, jobs, role) {
      const expected = view.records.filter(record => record.jobId && jobs.includes(record.jobId));
      for (const jobId of jobs) assert.ok(expected.some(record => record.jobId === jobId), 'Missing authorized financial record: ' + jobId);
      const publicIds = new Set(view.records.flatMap(record => [record.jobId, record.receipt?.id]).filter(Boolean));
      const privateIds = view.records.flatMap(record => [record.id, ...record.attempts.map(attempt => attempt.id)]).filter(id => id && !publicIds.has(id));
      tap(english('finance')); await delay(800); const seen = new Set();
      for (let i = 0; i < 10; i++) {
        const state = nodes();
        assert.ok(!state.some(node => node.label.includes(english('technicalData'))), 'Technical section visible on Mobile');
        for (const id of privateIds) assert.ok(!state.some(node => node.label.includes(id)), 'Technical financial ID visible: ' + id);
        for (const record of expected) {
          const context = codeText('en', record.kind) + ' · ' + english('jobContext') + ' ' + record.jobId;
          if (state.some(node => node.label.includes(context))) seen.add(record.id);
        }
        await nativeCapture('mobile-financial-' + role + '-public-context-' + i);
        if (expected.every(record => seen.has(record.id))) break;
        shell('input', 'swipe', '550', '1850', '550', '650', '500'); await delay(400);
      }
      for (const record of expected) assert.ok(seen.has(record.id), 'Financial public context not rendered: ' + record.jobId + '/' + record.kind);
      await returnToWorkbench(); tap(english('notificationsTitle')); await delay(1000); await nativeCapture('mobile-inbox-' + role + '-shared-resources'); await returnToWorkbench();
      // Record IDs are evidence from the authorized API, not user-visible text.
      return expected.map(record => ({ serverRecordId: record.id, publicJobId: record.jobId, kind: record.kind, publicContextVisible: true }));
    }
    report.financialPublicContext = await financialPublicContext(view, ['r3-ui-card', 'r3-ui-resolution'], 'master');
    await connect('client');
    const refunds = await client.query({ type: 'financial_overview', masterId: null, cursor: null, limit: 50 });
    report.refundPublicContext = await financialPublicContext(refunds, ['r3-ui-resolution'], 'client');
    const final = await inspect('final'); assert.deepEqual(final.jobs['conversation-job'].snapshot, oldSnapshot);
    report.finalStateSha256 = hash(pack(final));
  });
  report.status = 'UI_CHAIN_PASSED_NOT_F5_ACCEPTANCE';
} catch (error) {
  report.status = 'FAIL'; report.failedStage = currentStage; report.failure = error.stack; process.exitCode = 1;
  try { await nativeCapture('failure-native'); if (evaluate) await browserCapture('failure-browser'); await inspect('failure'); } catch { /* Preserve the original mandatory failure. */ }
} finally {
  report.backendBeforeControlledStop = { exitCode: stand?.child.exitCode, signal: stand?.child.signalCode, stderr: stand?.errors() };
  report.finished = new Date().toISOString(); await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  socket?.close(); if (chrome?.pid) { try { process.kill(-chrome.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; } }
  await vite?.close(); await stand?.stop('SIGKILL');
  // Keep the actual SQLite/object files after a failed qualification so a
  // continuation can retain completed stages rather than seed or repeat them.
  if (report.status === 'UI_CHAIN_PASSED_NOT_F5_ACCEPTANCE' && process.env.HELPY_F5_KEEP_UI_STORAGE !== 'true') await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  if (report.status !== 'UI_CHAIN_PASSED_NOT_F5_ACCEPTANCE') process.exitCode = 1;
  report.exitCode = process.exitCode ?? 0; await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(report.status + ': ' + output);
}
