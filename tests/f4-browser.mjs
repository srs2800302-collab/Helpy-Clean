import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { stripVTControlCharacters } from 'node:util';
import { languages, uiText, text, languageName } from '@helpy/contracts';

const root = path.resolve(import.meta.dirname, '..'), output = process.env.HELPY_BROWSER_EVIDENCE
  ? path.resolve(process.env.HELPY_BROWSER_EVIDENCE) : path.join(root, 'docs/f4/evidence/browser');
await mkdir(output, { recursive: !process.env.HELPY_BROWSER_EVIDENCE });
const temporary = await mkdtemp(path.join(tmpdir(), 'helpy-f4-browser-'));
const children = [];
const report = { operations: [], apiRequests: [], resources: [], failures: [], targetEvents: [], status: 'RUNNING' };
let socket, debugFrame, previewTargetId;
function launch(command, args, env = {}) {
  const child = spawn(command, args, { cwd: root, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] }); children.push(child); return child;
}
function waitOutput(child, pattern) {
  return new Promise((resolve, reject) => {
    let output = ''; const timer = setTimeout(() => reject(new Error(`Process startup timeout: ${output}`)), 20000);
    const receive = chunk => { output += chunk; const match = pattern.exec(stripVTControlCharacters(output)); if (match) { clearTimeout(timer); resolve(match); } };
    child.stdout.on('data', receive); child.stderr.on('data', receive); child.once('exit', code => { clearTimeout(timer); reject(new Error(`Process exited ${code}: ${output}`)); });
  });
}
try {
  const backend = launch(process.execPath, ['apps/backend/test/f4-preview.mjs'], { NODE_ENV: 'test', HELPY_F4_TEST_ONLY: 'true', PORT: '0' });
  const ready = JSON.parse((await waitOutput(backend, /(\{"port":.+\})/))[1]);
  const admin = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'preview', '--host', '127.0.0.1', '--port', '4187', '--strictPort'], { cwd: path.join(root, 'apps/admin'), env: { ...process.env, HELPY_LOCAL_TEST: 'true', HELPY_BACKEND_URL: `http://127.0.0.1:${ready.port}` }, stdio: ['ignore', 'pipe', 'pipe'] }); children.push(admin);
  await waitOutput(admin, /http:\/\/127\.0\.0\.1:4187/);
  const chrome = launch(process.env.CHROME_EXECUTABLE ?? 'google-chrome', ['--headless=new', '--disable-gpu', '--no-first-run', '--password-store=basic', '--remote-debugging-port=0', `--user-data-dir=${temporary}`, 'about:blank']);
  const address = (await waitOutput(chrome, /DevTools listening on (ws:\/\/[^\s]+)/))[1];
  socket = new WebSocket(address); await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Browser socket open timeout')), 20000);
    socket.onopen = () => { clearTimeout(timer); resolve(); };
    socket.onerror = () => { clearTimeout(timer); reject(new Error('Browser socket unavailable')); };
  });
   let id = 0; const pending = new Map(), autoSessions = new Map();
  socket.onmessage = event => { const message = JSON.parse(event.data); if (message.id) { const task = pending.get(message.id); if (!task) return; clearTimeout(task.timer); pending.delete(message.id); if (message.error) { task.origin.message = `Browser protocol ${task.method}: ${JSON.stringify(message.error)}`; task.reject(task.origin); } else task.resolve(message.result); }
    else if (message.method === 'Target.attachedToTarget') { report.targetEvents.push({ type: 'attached', targetId: message.params.targetInfo.targetId, sessionId: message.params.sessionId }); autoSessions.set(message.params.targetInfo.targetId, message.params.sessionId); void (async () => { await call('Network.enable', {}, message.params.sessionId); if (message.params.waitingForDebugger) await call('Runtime.runIfWaitingForDebugger', {}, message.params.sessionId); })().catch(error => report.failures.push({ attachError: error.message })); }
    else if (message.method === 'Target.detachedFromTarget') { report.targetEvents.push({ type: 'detached', ...message.params }); if (autoSessions.get(message.params.targetId) === message.params.sessionId) autoSessions.delete(message.params.targetId); }
    else if (message.method === 'Network.requestWillBeSent') { report.resources.push({ id: message.params.requestId, url: message.params.request.url, timestamp: message.params.timestamp }); if (message.params.request.url.includes('/api/')) report.apiRequests.push(message.params.request.url); }
    else if (message.method === 'Network.loadingFinished') { const resource = report.resources.findLast(item => item.id === message.params.requestId); if (resource) resource.encodedDataLength = message.params.encodedDataLength; }
    else if (message.method === 'Network.requestServedFromCache') { const resource = report.resources.findLast(item => item.id === message.params.requestId); if (resource) resource.cached = true; }
    else if (message.method === 'Network.responseReceived') { const resource = report.resources.findLast(item => item.id === message.params.requestId); if (resource) { resource.fromDiskCache = message.params.response.fromDiskCache; resource.cacheControl = message.params.response.headers['Cache-Control'] ?? message.params.response.headers['cache-control']; } }
    else if (message.method === 'Network.loadingFailed') report.failures.push(message.params); };
  socket.onclose = () => { for (const task of pending.values()) { clearTimeout(task.timer); task.reject(new Error('Browser socket closed')); } pending.clear(); };
  const call = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const current = ++id;
    const timer = setTimeout(() => { pending.delete(current); reject(new Error(`Browser protocol timeout: ${method}`)); }, 30000);
    pending.set(current, { resolve, reject, timer, method, origin: new Error(`Browser protocol ${method}`) });
    try { socket.send(JSON.stringify({ id: current, method, params, ...(sessionId ? { sessionId } : {}) })); }
    catch (error) { clearTimeout(timer); pending.delete(current); reject(error); }
  });
  const target = await call('Target.createTarget', { url: 'about:blank' }), attached = await call('Target.attachToTarget', { targetId: target.targetId, flatten: true }), session = attached.sessionId;
  const evaluate = async expression => { const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, session); if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails)); return result.result.value; };
   const wait = async expression => { for (let attempt = 0; attempt < 1000; attempt++) { if (await evaluate(expression)) return; await new Promise(resolve => setTimeout(resolve, 50)); } throw new Error(`Browser condition failed: ${expression}`); };
  await call('Network.enable', {}, session); await call('Page.enable', {}, session); await call('Page.navigate', { url: 'http://127.0.0.1:4187' }, session);
  await wait('document.querySelector("#session-token") !== null');
  assert.equal(await evaluate('document.querySelectorAll("[data-action=publish]").length'), 0);
   report.operations.push({ operation: 'Открыть редактор', conditions: 'Без сессии', dependencies: 'Chrome, Admin, Backend AuthenticationPort', expected: 'Редактор недоступен', actual: 'Доступна только форма сессии', status: 'PASS' });
   for (const token of ['invalid', ready.tokens.client, ready.tokens.master]) {
     await evaluate(`document.querySelector('#session-token').value=${JSON.stringify(token)}; document.querySelector('form').requestSubmit();`);
     await wait(`document.body.textContent.includes(${JSON.stringify(uiText('en', 'accessDenied'))})`);
     assert.equal(await evaluate('document.querySelectorAll("[data-action=publish]").length'), 0);
   }
   await evaluate(`document.querySelector('#session-token').value=${JSON.stringify(ready.tokens.admin)}; document.querySelector('form').requestSubmit();`);
   await wait('document.querySelector("[data-action=createDraft]") !== null');
   const initial = (await (await fetch(`http://127.0.0.1:${ready.port}/api/v1/queries`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: { type: 'public_catalog' } }) })).json()).value.catalog;
  for (const source of languages) for (const target of languages.filter(locale => locale !== source)) {
    await evaluate(`document.querySelector('.language-picker').open=true; document.querySelector('#interface-language').value=${JSON.stringify(source)}; document.querySelector('#interface-language').dispatchEvent(new Event('change'));`);
    await evaluate(`document.querySelector('.language-picker').open=true; document.querySelector('#interface-language').value=${JSON.stringify(target)}; document.querySelector('#interface-language').dispatchEvent(new Event('change'));`);
    assert.equal(await evaluate('document.querySelector("h1").textContent'), uiText(target, 'catalogTitle'));
     assert.equal(await evaluate('localStorage.getItem("helpy.admin.language")'), target);
     const name = initial.texts.find(text => text.id === initial.categories[0].title).editions[target];
     assert.equal(await evaluate(`document.body.textContent.includes(${JSON.stringify(name)})`), true);
     report.operations.push({ operation: `${source} -> ${target}`, conditions: 'Активная сессия, уже загруженный каталог', dependencies: 'Chrome, LanguageSettings, localStorage', expected: 'Немедленная перерисовка и сохранение без перевода', actual: 'Статический заголовок, динамический контент и localStorage проверены', status: 'PASS' });
  }
   assert.ok(!report.apiRequests.some(url => url.includes('/translations/')));
   assert.ok(!report.resources.some(item => /\/preview\/|flutter|canvaskit/i.test(item.url)), 'Admin must not load any Flutter preview resources before preview');
   assert.ok(!report.resources.some(item => /\.(?:woff2?|ttf|otf)(?:$|\?)/i.test(item.url) && !item.url.startsWith('http://127.0.0.1:4187/assets/')), 'Admin fonts must be local static assets');
   await evaluate('document.querySelector("[data-action=createDraft]").click();');
   assert.equal(await evaluate('document.querySelector("[data-action=createDraft]") === null'), true, 'Do not offer a second draft while editing');
   if (process.argv.includes('--preview')) {
     await call('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'iframe', exclude: false }] }, session);
     const resizeHost = (width, height) => call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, session);
     await resizeHost(780, 493);
     const started = performance.now();
     await evaluate('document.querySelector("[data-action=preview]").click();');
     await wait('document.querySelector(".flutter-preview").dataset.ready === "true"');
     report.previewColdReadyMs = performance.now() - started;
     report.previewColdBytes = report.resources.filter(item => item.url.includes('/preview/')).reduce((sum, item) => sum + (item.encodedDataLength ?? 0), 0);
     report.previewHostLayouts = [];
     for (const [width, height] of [[780, 493], [1280, 900], [360, 640]]) {
       await resizeHost(width, height);
       const layout = await evaluate(`(() => {
         const rect = selector => document.querySelector(selector).getBoundingClientRect().toJSON();
         return { width: innerWidth, height: innerHeight, panel: rect('.flutter-preview'), frame: rect('.flutter-preview iframe'), viewport: rect('.preview-viewport'), controls: rect('.preview-controls'), globe: rect('.language-picker') };
       })()`);
       report.previewHostLayouts.push(layout);
       const detail = JSON.stringify(layout);
       assert.ok(layout.panel.top >= 0 && layout.panel.bottom <= layout.height && layout.panel.left >= 0 && layout.panel.right <= layout.width, detail);
       assert.ok(layout.frame.top >= 0 && layout.frame.top < layout.height && layout.frame.left < layout.width && layout.frame.right > 0, detail);
       assert.ok(layout.controls.width > 0 && layout.controls.height > 0, detail);
       assert.equal(await evaluate('document.querySelector(".draft-toolbar .preview-controls select") !== null && document.querySelector(".flutter-preview .preview-controls") === null'), true);
       if (width > 760) assert.ok(layout.globe.right <= layout.panel.left, detail);
     }
     await resizeHost(780, 493);
      const targets = await call('Target.getTargets'); const iframeTarget = targets.targetInfos.find(item => item.type === 'iframe' && item.url.includes('/preview/'));
      previewTargetId = iframeTarget?.targetId;
     let previewSession = session, contextId;
      // A retained engine needs its own debugger session, not the parent's
      // auto-attachment, which Chrome may detach independently of the target.
      if (iframeTarget) previewSession = (await call('Target.attachToTarget', { targetId: iframeTarget.targetId, flatten: true })).sessionId;
     else { const frames = await call('Page.getFrameTree', {}, session); const child = frames.frameTree.childFrames.find(item => item.frame.url.includes('/preview/')); contextId = (await call('Page.createIsolatedWorld', { frameId: child.frame.id, worldName: 'acceptance' }, session)).executionContextId; }
     const frameEvaluate = async expression => { const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, ...(contextId ? { contextId } : {}) }, previewSession); if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails)); return result.result.value; };
     debugFrame = frameEvaluate;
     await call('Network.enable', {}, previewSession);
     report.previewSemantics = await frameEvaluate('[...document.querySelectorAll("flt-semantics")].map(node=>({role:node.getAttribute("role"),label:node.getAttribute("aria-label"),text:node.textContent})).filter(item=>item.role||item.label)');
     const click = async (label, role) => {
       let clicked = false;
       for (let attempt = 0; attempt < 100 && !clicked; attempt++) {
         clicked = await frameEvaluate(`(()=>{const n=[...document.querySelectorAll('flt-semantics')].find(n=>${role ? `n.getAttribute('role')===${JSON.stringify(role)}&&` : "n.getAttribute('role')&&!['group','dialog','menu'].includes(n.getAttribute('role'))&&"}(n.getAttribute('aria-label')||n.textContent||'').includes(${JSON.stringify(label)}));if(!n)return false;n.click();return true})()`);
         if (!clicked) await new Promise(resolve => setTimeout(resolve, 50));
       }
       assert.equal(clicked, true, `Missing Flutter action: ${label}`);
       await new Promise(resolve => setTimeout(resolve, 250));
     };
     const dynamic = (id, locale = 'en') => initial.texts.find(item => item.id === id).editions[locale];
     const conditional = initial.scenarios.find(item => item.form.questions.some(question => question.when?.some(condition => condition.equals === true)));
     assert.ok(conditional, 'Fixture must exercise an actual dependent field');
     const entity = initial.entities.find(item => item.id === conditional.entityId), category = initial.categories.find(item => item.id === entity.categoryId);
     await click(dynamic(category.title), 'button');
     const categoryEntities = initial.entities.filter(item => item.categoryId === category.id && item.enabled && initial.scenarios.some(action => action.entityId === item.id));
     const entityActions = initial.scenarios.filter(item => item.entityId === entity.id);
     if (categoryEntities.length > 1) await click(dynamic(entity.title));
     if (entityActions.length > 1) await click(dynamic(conditional.title));
     const dependent = conditional.form.questions.find(question => question.when?.some(condition => condition.equals === true));
     const control = conditional.form.questions.find(question => question.id === dependent.when.find(condition => condition.equals === true).questionId);
     const hasLabel = label => frameEvaluate(`[...document.querySelectorAll('flt-semantics')].some(n=>(n.getAttribute('aria-label')||n.textContent||'').includes(${JSON.stringify(label)}))`);
     assert.equal(await hasLabel(dynamic(dependent.textId)), false);
     const answerLabel = (locale, answer) => `${dynamic(control.textId, locale)}${control.required ? ' *' : ''}: ${uiText(locale, answer ? 'yes' : 'no')}`;
     await click(answerLabel('en', false), 'button');
     assert.equal(await hasLabel(dynamic(dependent.textId)), false, 'Explicit No must not enable the dependent field');
     await click(answerLabel('en', true), 'button');
     assert.equal(await hasLabel(dynamic(dependent.textId)), true, 'Dependent field must appear after choosing Yes');
     for (const source of languages) for (const target of languages.filter(locale => locale !== source)) {
       for (const locale of [source, target]) {
         const current = await frameEvaluate('document.documentElement.lang');
          if (current !== locale) { await click(text(current, 'language'), 'button'); await click(languageName(locale)); }
          for (let attempt = 0; attempt < 100; attempt++) {
            if (await frameEvaluate('document.documentElement.lang') === locale && await hasLabel(dynamic(dependent.textId, locale))) break;
            await new Promise(resolve => setTimeout(resolve, 50));
          }
       }
       assert.equal(await hasLabel(dynamic(dependent.textId, target)), true);
       assert.equal(await frameEvaluate(`[...document.querySelectorAll('flt-semantics')].some(n=>(n.getAttribute('aria-label')||n.textContent||'')===${JSON.stringify(answerLabel(target, true))} && n.getAttribute('role')==='button' && ['aria-selected','aria-pressed','aria-checked','aria-current'].some(a=>n.getAttribute(a)==='true'))`), true, 'Yes must remain selected after changing language');
     }
     assert.equal(await evaluate('document.documentElement.lang'), 'ru', 'Preview language must not change Admin language');
     await click(answerLabel('ru', false), 'button');
     assert.equal(await hasLabel(dynamic(dependent.textId, 'ru')), false);
     const commands = report.apiRequests.filter(url => url.endsWith('/commands')).length;
     // An incomplete mandatory form must not initiate an order. Photo access
     // still exercises the real anonymous authentication boundary without upload.
     assert.equal(await frameEvaluate(`[...document.querySelectorAll('flt-semantics')].some(n=>(n.getAttribute('aria-label')||n.textContent||'')===${JSON.stringify(uiText('ru', 'postOrder'))} && n.getAttribute('aria-disabled')!=='true' && n.getAttribute('role')==='button' && n.tabIndex>=0)`), false);
     assert.equal(await hasLabel(uiText('ru', 'registrationRequired')), false);
     const photo = conditional.form.photos.find(item => item.minimum > 0 && !(item.when?.length));
     assert.ok(photo);
     await click(dynamic(photo.textId, 'ru'));
     assert.equal(await hasLabel(uiText('ru', 'registrationRequired')), true);
     await click(uiText('ru', 'cancel'), 'button');
     assert.equal(report.apiRequests.filter(url => url.endsWith('/commands')).length, commands, 'Preview protected action must not issue a real command');
     report.operations.push({ operation: 'R11 real Web navigation, dependent field and all six language directions', conditions: 'Same running engine, saved catalogue projection, explicit boolean answer', dependencies: 'Shared CatalogCubit, LanguageCubit, LanguageMenu, CatalogForm', expected: 'Immediate localized field visibility; retained answer; hidden answer cleared by common Cubit', actual: 'Real semantics actions and assertions completed in Chrome; Admin remained RU', status: 'PASS' });
     assert.equal(await frameEvaluate('(()=>{try{return parent.document.body.textContent.length>0}catch{return false}})()'), false, 'Opaque preview must not read Admin DOM');
     assert.equal(await frameEvaluate('(()=>{try{localStorage.setItem("draft","no");return true}catch{return false}})()'), false, 'Preview must not have durable storage');
     for (const [width, height] of [[390,844],[320,568]]) {
       await evaluate(`(()=>{const control=document.querySelector('.preview-controls select');control.value='${width}:${height}';control.dispatchEvent(new Event('change'));})()`);
       await wait(`document.querySelector('.flutter-preview iframe').clientWidth === ${width} && document.querySelector('.flutter-preview iframe').clientHeight === ${height}`);
       assert.equal(await evaluate('document.querySelector(".draft-toolbar .preview-controls select") !== null'), true);
       await new Promise(resolve => setTimeout(resolve, 500));
       assert.equal(await frameEvaluate('document.documentElement.scrollWidth <= innerWidth'), true);
     assert.equal(await frameEvaluate('innerWidth'), width);
     assert.equal(await frameEvaluate('innerHeight'), height);
       const screenshot = await call('Page.captureScreenshot', { format: 'png' }, session); await writeFile(path.join(output, `preview-${width}.png`), Buffer.from(screenshot.data, 'base64'));
     }
     report.operations.push({ operation: 'R11 isolated lazy Flutter preview', conditions: 'Authenticated Admin, unsaved draft, real Flutter engine', dependencies: 'Chrome, iframe sandbox, CSP, CatalogCubit, shared widgets', expected: 'UI-ready acknowledgement; no parent DOM or storage; both mobile widths', actual: { coldReadyMs: report.previewColdReadyMs, bytes: report.previewColdBytes }, status: 'PASS' });
     report.engineEntrypointsBeforeEdit = report.resources.filter(item => /\/main\.dart[^/]*\.js$/.test(item.url)).length;
   }
  const changedTextId = initial.categories[0].title;
  await evaluate(`(()=>{const picker=document.querySelector('.context-texts select');picker.value=${JSON.stringify(changedTextId)};picker.dispatchEvent(new Event('change'));})()`);
  assert.equal(await evaluate('document.querySelector(".context-texts select").value'), changedTextId);
   for (const locale of languages) await evaluate(`(() => { const input=document.querySelector('textarea[lang=${locale}]'); input.value='TEST ONLY ${locale}: F4 browser edit'; input.dispatchEvent(new Event('input')); })()`);
   await evaluate(`globalThis.nativeFetch=window.fetch; window.fetch=async(...args)=>{ const response=await nativeFetch(...args); if(String(args[0]).endsWith('/commands')) await new Promise(resolve=>globalThis.releaseCommand=resolve); return response; };`);
   await evaluate('document.querySelector("[data-action=saveDraft]").click();');
   await wait('typeof globalThis.releaseCommand === "function"');
   assert.equal(await evaluate('document.querySelector("#catalog-configuration") === null && [...document.querySelectorAll("textarea[lang]")].length === 3 && [...document.querySelectorAll("textarea[lang]")].every(input=>input.disabled)'), true);
   assert.equal(await evaluate('document.querySelector("[data-action=refresh]").disabled'), true);
   await evaluate('window.fetch=nativeFetch; releaseCommand();');
   await wait('document.querySelector("#approval-confirmation") !== null && !document.querySelector("#approval-confirmation").disabled');
   assert.equal(await evaluate('document.querySelector("[data-action=approveSet]").disabled'), true);
   if (process.argv.includes('--preview')) {
     await wait('document.querySelector(".flutter-preview").dataset.ready === "true"');
     assert.equal(report.resources.filter(item => /\/main\.dart[^/]*\.js$/.test(item.url)).length, report.engineEntrypointsBeforeEdit, 'Edits/save must not reload the engine');
     const before = await (await fetch(`http://127.0.0.1:${ready.port}/api/v1/queries`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: { type: 'public_catalog' } }) })).json();
     assert.equal(before.value.catalog.version, initial.version, 'Draft must not reach Mobile before publication');
     await evaluate('document.querySelector("[data-action=preview]").click()');
     await wait('document.querySelector(".flutter-preview").hidden && !document.querySelector(".flutter-preview").dataset.snapshot');
     assert.equal(await debugFrame('document.querySelector("flt-semantics-host").innerHTML.includes("TEST ONLY")'), false, 'A retained engine must not retain rendered draft content or draft navigation');
     const start = performance.now(), offset = report.resources.length;
     await evaluate('document.querySelector("[data-action=preview]").click()');
     await wait('document.querySelector(".flutter-preview").dataset.ready === "true"');
     report.previewWarmReadyMs = performance.now() - start;
     report.previewWarmBytes = report.resources.slice(offset).filter(item => item.url.includes('/preview/')).reduce((sum, item) => sum + (item.encodedDataLength ?? 0), 0);
     assert.equal(report.previewWarmBytes, 0, 'A cleared reusable engine must not transfer immutable resources again');
     assert.ok(report.resources.filter(item => /\/preview\/.*\.(?:js|wasm|ttf|otf)$/.test(item.url)).every(item => item.cacheControl?.includes('immutable')), 'Versioned engine and font resources must have immutable cache headers');
     assert.equal(report.resources.filter(item => /\/main\.dart[^/]*\.js$/.test(item.url)).length, report.engineEntrypointsBeforeEdit, 'Closing/reopening must reuse only the cleared engine');
     const warmTarget = (await call('Target.getTargets')).targetInfos.find(item => item.type === 'iframe' && item.url.includes('/preview/'));
     assert.ok(warmTarget);
      if (previewTargetId) assert.equal(warmTarget.targetId, previewTargetId, 'A retained engine must keep its target');
      await debugFrame('setTimeout(()=>location.assign("about:blank"),0);true');
     await wait('document.querySelector(".flutter-preview iframe") === null');
     assert.equal(await evaluate('document.querySelector("[data-action=saveDraft]").disabled'), false);
     report.operations.push({ operation: 'R11 repeated preview, immutable cache and iframe navigation', conditions: 'Explicit close/reopen of saved draft, then navigation of child document', dependencies: 'MessagePort tied to initial document, iframe load guard, Vite immutable headers', expected: 'Cached resources; navigation destroys preview; editor stays usable', actual: { warmReadyMs: report.previewWarmReadyMs, warmBytes: report.previewWarmBytes }, status: 'PASS' });
   }
   await evaluate('document.querySelector("#approval-confirmation").click(); document.querySelector("[data-action=approveSet]").click();');
  await wait(`document.querySelector('[data-editor-heading]').textContent.includes(${JSON.stringify(uiText('ru', 'sequence') + ' 2')}) && !document.querySelector('[data-action=publish]').disabled`);
  await evaluate('document.querySelector("[data-action=publish]").click();');
  await wait('document.querySelector("dialog[open]") !== null');
  await evaluate('document.querySelector("dialog [data-action=cancel]").click();');
  assert.equal(await evaluate('document.querySelector("dialog") === null && document.querySelector("[data-action=publish]") !== null'), true);
  await evaluate('document.querySelector("[data-action=publish]").click(); document.querySelector("dialog [data-action=publish]").click();');
  await wait('document.querySelector("#catalog-configuration") === null && document.querySelector("[data-action=createDraft]") !== null');
   const publicRead = await fetch(`http://127.0.0.1:${ready.port}/api/v1/queries`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: { type: 'public_catalog' } }) });
   const published = (await publicRead.json()).value.catalog;
  assert.equal(published.version, 3);
  for (const locale of languages) assert.equal(published.texts.find(text => text.id === changedTextId).editions[locale], `TEST ONLY ${locale}: F4 browser edit`);
   report.operations.push({ operation: 'Правка TH/RU/EN, save/approve/publish', conditions: 'Задержан ответ сохранения; ввод явно заблокирован', dependencies: 'Реальный Chrome, Admin, Node Backend, прежний DomainCore', expected: 'Нет потери данных; опубликована редакция 3', actual: 'Блокировка ввода, последовательности и все три опубликованных текста проверены через HTTP', status: 'PASS' });
   if (process.argv.includes('--mobile')) {
   const mobile = spawnSync('flutter', ['test', '--no-pub', '--reporter', 'expanded', `--dart-define=HELPY_BROWSER_API=http://127.0.0.1:${ready.port}`, 'test/f4_browser_mobile_test.dart'], { cwd: path.join(root, 'apps/mobile'), env: process.env, encoding: 'utf8', timeout: 180000, maxBuffer: 16 * 1024 * 1024 });
   await writeFile(path.join(output, 'mobile.stdout.log'), mobile.stdout ?? '');
   await writeFile(path.join(output, 'mobile.stderr.log'), (mobile.stderr ?? '') + (mobile.error?.message ?? ''));
   assert.equal(mobile.status, 0);
   assert.match(mobile.stdout, /\+1: All tests passed!/);
   report.operations.push({ operation: 'Admin -> Backend -> Mobile', conditions: 'Тот же Backend после реальной публикации в Chrome', dependencies: 'Chrome UI, HTTP, Dart CatalogApi, CatalogCubit', expected: 'Mobile получает TH/RU/EN редакции 3 без пересборки; карточка заказа остаётся на редакции 2', actual: 'Отдельный Flutter-тест общего процесса Backend подтвердил каталог 3, три текста и snapshot-карточку 2', status: 'PASS' });
   }
  for (const [name, width, height] of [['desktop', 1280, 900], ['mobile', 360, 800]]) {
    await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: name === 'mobile' }, session);
    assert.equal(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true);
    const screenshot = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, session);
    await writeFile(path.join(output, `${name}.png`), Buffer.from(screenshot.data, 'base64'));
  }
   report.status = 'PASS';
   if (process.argv.includes('--preview')) {
     assert.ok(!report.resources.some(item => !item.url.startsWith('http://127.0.0.1:4187/')), 'Preview must have no external CanvasKit/font requests');
     assert.equal(report.failures.length, 0);
     assert.equal(await evaluate('document.querySelector(".flutter-preview iframe") === null'), true, 'Published draft preview must be cleared');
   }
} catch (error) { report.status = 'FAIL'; report.failure = error.message; report.stack = error.stack; if (debugFrame) { try { report.previewFailureDom = await debugFrame('document.documentElement.outerHTML'); } catch {} } process.exitCode = 1; }
finally {
  socket?.close();
  await Promise.all(children.reverse().map(child => new Promise(resolve => {
    if (child.exitCode !== null || child.signalCode !== null) { resolve(); return; }
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    child.once('exit', () => { clearTimeout(timer); resolve(); }); child.kill('SIGTERM');
  })));
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  await rm(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  console.log(`F4 browser: ${report.status}${report.failure ? `: ${report.failure}` : ''}`);
}
