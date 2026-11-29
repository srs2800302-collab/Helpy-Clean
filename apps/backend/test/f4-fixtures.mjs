import { writeFile } from 'node:fs/promises';
import { harness } from './f2-harness.mjs';
import { query } from '../dist/application/queries.js';
import { encodeWire } from '@helpy/contracts';
const h = harness();
const draft = { ...structuredClone(h.fixture), version: 2, sequence: 1, status: 'draft', texts: h.fixture.texts.map(text => ({ ...text, editions: Object.fromEntries(Object.entries(text.editions).map(([locale, edition]) => [locale, { ...edition, approvedBy: null }])) })) };
await h.ok('admin', { type: 'save_catalog', draft, expectedSequence: null });
await h.ok('admin', { type: 'approve_content_set', key: 'test-catalog:2', sequence: 1, confirmed: true, revisions: draft.texts.map(text => ({ textId: text.id, revision: text.revision })) });
await h.ok('admin', { type: 'publish_catalog', key: 'test-catalog:2', sequence: 2 });
await h.published();
const values = {};
for (const type of ['public_catalog', 'public_jobs', 'admin_catalog']) {
  const result = await query(h.repository, h.ports.auth, h.clock, type === 'admin_catalog' ? 'admin' : '', { type });
  if (!result.ok) throw new Error(result.error.code);
  values[type] = encodeWire(result.value);
}
await writeFile(new URL('../../../packages/contracts/fixtures/f4-api.json', import.meta.url), JSON.stringify(values, null, 2) + '\n');
