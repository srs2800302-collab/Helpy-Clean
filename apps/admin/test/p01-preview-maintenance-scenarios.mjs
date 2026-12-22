import { FlutterPreview } from '../src/presentation/flutter-preview.ts';
import { CatalogWorkspace, ApiClientFailure } from '../src/application/catalog-workspace.ts';
import { catalog } from '../../backend/test/f2-fixtures.mjs';

const check = (condition, message) => { if (!condition) throw new Error(message); };
const equal = (actual, expected, message) => check(JSON.stringify(actual) === JSON.stringify(expected), `${message}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

// Deterministic clock for the same public preview/open/maintenance paths on
// both the baseline and the candidate. No production timer or API is patched.
async function fixture(document, run) {
  const originals = { now: Date.now, timeout: globalThis.setTimeout, interval: globalThis.setInterval, clearTimeout: globalThis.clearTimeout, clearInterval: globalThis.clearInterval, fetch: globalThis.fetch };
  let now = 0, sequence = 0;
  const timers = new Map();
  const schedule = (callback, delay = 0, period = null) => { const id = ++sequence; timers.set(id, { callback, at: now + delay, period }); return id; };
  Date.now = () => now;
  globalThis.setTimeout = (fn, delay, ...args) => schedule(() => fn(...args), delay);
  globalThis.setInterval = (fn, delay, ...args) => schedule(() => fn(...args), delay, delay);
  globalThis.clearTimeout = globalThis.clearInterval = id => { timers.delete(id); };
  globalThis.fetch = async () => Response.json({ version: '0123456789abcdef' });
  const host = document.createElement('section'); document.body.append(host);
  const calls = [], draft = { ...catalog({ version: 2, approved: false }), status: 'draft' };
  const data = { capabilities: { catalog: true }, draft, denied: false, failed: false, hold: null };
  const workspace = new CatalogWorkspace({
    open() {},
    async pendingCommands() { calls.push('journal'); return []; },
    async query(input) {
      calls.push(input.type);
      if (data.denied) throw new ApiClientFailure('api', 'Unauthorized');
      if (data.failed) throw new ApiClientFailure('network');
      if (data.hold) { const wait = data.hold; data.hold = null; await wait; }
      if (input.type === 'session') return { type: 'session', role: 'admin', capabilities: { ...data.capabilities }, accessGeneration: 'one' };
      if (input.type === 'admin_catalog') return { type: 'admin_catalog', current: null, drafts: [structuredClone(data.draft)] };
      throw new Error(input.type);
    },
  }, true);
  const preview = new FlutterPreview(host, workspace, undefined, undefined, true);
  async function advance(target, inclusive = true) {
    for (;;) {
      const due = [...timers].filter(([, value]) => inclusive ? value.at <= target : value.at < target).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
      if (!due) break;
      const [id, value] = due; now = value.at;
      if (value.period === null) timers.delete(id); else value.at += value.period;
      value.callback(); await settle();
    }
    now = target;
  }
  async function cycle(target) {
    await advance(target, false);
    // Same expression as mount-admin's maintenance access admission.
    const shared = preview.sharedAccessCheck?.() ?? null;
    await (shared ?? workspace.refresh(true, true)); await settle();
    await advance(target);
  }
  try {
    await workspace.connect('fixture'); await preview.open(draft, false, 'en');
    check(preview.visible && host.querySelector('iframe'), 'preview did not open');
    calls.length = 0;
    return await run({ preview, workspace, host, calls, data, draft, advance, cycle });
  } finally {
    preview.dispose(); host.remove(); timers.clear(); Date.now = originals.now;
    globalThis.setTimeout = originals.timeout; globalThis.setInterval = originals.interval;
    globalThis.clearTimeout = originals.clearTimeout; globalThis.clearInterval = originals.clearInterval; globalThis.fetch = originals.fetch;
  }
}

export const previewMaintenanceScenarios = {
  async steady(document, baseline = false) {
    return fixture(document, async ({ calls, cycle, preview, host }) => {
      // Stop before the independent sandbox readiness timeout; the real engine
      // acknowledgement is covered by the existing F4/Preview browser suite.
      for (const time of [5000, 10000, 15000, 20000]) await cycle(time);
      const counts = Object.fromEntries(['session','admin_catalog','journal'].map(type => [type, calls.filter(call => call === type).length]));
      // Include only two complete 10-second periods for before/after comparison.
      check(preview.visible && host.querySelector('iframe'), 'control reads closed a valid preview');
      equal(counts, baseline ? { session:6, admin_catalog:2, journal:2 } : { session:4, admin_catalog:2, journal:2 }, 'shared control calls');
      return counts;
    });
  },
  async bounded(document) {
    return fixture(document, async ({ calls, cycle, preview, host }) => {
      for (const time of [5000,10000,15000,20000]) await cycle(time);
      const counts = Object.fromEntries(['session','admin_catalog','journal'].map(type => [type, calls.filter(call => call === type).length]));
      equal(counts,{session:4,admin_catalog:2,journal:2}, '20-second steady-state requests');
      check(preview.visible && host.querySelector('iframe'),'valid preview closed');
      preview.close(); await cycle(25000); equal(calls.filter(call=>call==='admin_catalog').length,2,'closed preview performed control read');
      return counts;
    });
  },
  async fallback(document) {
    return fixture(document, async ({ calls, advance, preview, host }) => {
      await advance(9999); equal(calls, [], 'premature standalone check');
      await advance(10000); equal(calls, ['session','journal','admin_catalog'], 'deadline fallback');
      check(preview.visible && host.querySelector('iframe'), 'valid hidden preview lost');
      preview.close(); await advance(25000); equal(calls.length, 3, 'closed preview retained fallback');
    });
  },
  async denied(document) {
    for (const reason of ['denied','failed','catalogue','conflict']) {
      await fixture(document, async ({ data, advance, preview, host }) => {
        if (reason==='catalogue') data.capabilities.catalog=false;
        else if (reason==='conflict') data.draft={...data.draft,sequence:data.draft.sequence+1};
        else data[reason]=true;
        await advance(10000);
        check(!preview.visible && !host.querySelector('iframe'), `${reason}: unverified preview retained`);
      });
    }
  },
  async flight(document) {
    return fixture(document, async ({ data, advance, preview, host, calls, workspace, draft }) => {
      let release; data.hold=new Promise(resolve=>{release=resolve;});
      await advance(5000, false);
      const first=preview.sharedAccessCheck(), second=preview.sharedAccessCheck();
      check(first && first===second,'two control reads were issued'); await settle();
      equal(calls,['session'],'overlapping access checks');
      preview.close(); await preview.open(draft,false,'en');
      release(); await first; await settle();
      check(preview.visible && host.querySelector('iframe') && workspace.connected,'stale completion closed reopened preview');
    });
  },
  async busy(document) {
    return fixture(document, async ({ calls, advance, preview, host, workspace }) => {
      workspace.busy=true; await advance(5000,false);
      equal(preview.sharedAccessCheck(),null,'early check interrupted a mutation');
      check(preview.visible,'preview closed before required deadline');
      await advance(10000);
      equal(calls, [], 'busy workspace must not issue overlapping reads');
      check(preview.visible, 'valid preview closed solely because a save is in progress');
      workspace.busy=false; await advance(10250);
      equal(calls,['session','journal','admin_catalog'],'overdue verification immediately after mutation');
      check(preview.visible&&host.querySelector('iframe'),'preview did not survive successful verification');
    });
  },
};
