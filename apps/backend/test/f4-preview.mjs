import { randomUUID } from 'node:crypto';
import { harness, admin } from './f2-harness.mjs';
import { createNodeServer } from '../dist/infrastructure/node-server.js';

if (process.env.NODE_ENV !== 'test' || process.env.HELPY_F4_TEST_ONLY !== 'true') throw new Error('Controlled authentication is test-only');
const h = harness(); h.clock.now = () => Math.floor(Date.now() / 1000);
const draft = { ...structuredClone(h.fixture), version: 2, sequence: 1, status: 'draft', texts: h.fixture.texts.map(text => ({ ...text, editions: Object.fromEntries(Object.entries(text.editions).map(([locale, edition]) => [locale, { ...edition, approvedBy: null }])) })) };
await h.ok('admin', { type: 'save_catalog', draft, expectedSequence: null });
await h.ok('admin', { type: 'approve_content_set', key: 'test-catalog:2', sequence: 1, confirmed: true, revisions: draft.texts.map(text => ({ textId: text.id, revision: text.revision })) });
await h.ok('admin', { type: 'publish_catalog', key: 'test-catalog:2', sequence: 2 });
await h.published();
const tokens = Object.fromEntries(['admin', 'catalog', 'content_approval', 'client', 'master'].map(role => [role, randomUUID()]));
const principals = new Map(Object.entries(tokens).map(([role, token]) => [token, role === 'admin' ? admin : role === 'client' || role === 'master' ? { userId: role, role, permissions: [] } : { ...admin, permissions: [role] }]));
h.ports.auth.authenticate = async token => principals.has(token) ? { ok: true, value: structuredClone(principals.get(token)) } : { ok: false, error: { code: 'Unauthorized', detail: '' } };
const server = createNodeServer({ core: h.core, ports: h.ports, photos: {} });
server.listen(Number(process.env.PORT ?? 0), '127.0.0.1', () => console.log(JSON.stringify({ port: server.address().port, tokens, testOnly: true })));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { server.closeAllConnections(); server.close(); });
