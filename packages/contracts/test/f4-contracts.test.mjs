import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { isApiQueryValue, isModel, isApiCommand, uiText, languages } from '../dist/src/index.js';
test('F4 shared published fixtures validate every nested catalogue model; malformed/extra/private data is rejected', async () => {
  const fixtures = JSON.parse(await readFile(new URL('../fixtures/f4-api.json', import.meta.url), 'utf8'));
  for (const value of Object.values(fixtures)) assert.equal(isApiQueryValue(value), true);
  assert.equal(isModel(fixtures.admin_catalog.current, 'CatalogRevision'), true);
  const malformed = [
    value => { value.catalog.texts[0].editions.ru = 42; },
    value => { value.catalog.scenarios[0].form.questions[0].required = 'yes'; },
    value => { value.catalog.scenarios[0].form.questions[0].secret = 'no'; },
    value => { value.catalog.texts[0].approvedBy = 'private'; },
    value => { value.catalog.categories[0].architecture = 'unknown'; },
    value => { value.catalog.version = 0; },
     value => { value.catalog.sequence = -1; },
    value => { value.catalog.categories[0].order = -1; },
    value => { value.catalog.entities[0].order = -1; },
    value => { value.catalog.bindings[0].order = -1; },
    value => { value.catalog.scenarios.find(scenario => scenario.form.tables.length).form.tables[0].minimumRows = -1; },
    value => { const table = value.catalog.scenarios.find(scenario => scenario.form.tables.length).form.tables[0]; table.minimumRows = table.initialRows + 1; },
    value => { const table = value.catalog.scenarios.find(scenario => scenario.form.tables.length).form.tables[0]; table.fixedRows = table.initialRows + 1; },
    value => { value.catalog.scenarios.find(scenario => scenario.form.photos.length).form.photos[0].minimum = -1; },
  ];
  for (const mutate of malformed) { const value = structuredClone(fixtures.public_catalog); mutate(value); assert.equal(isApiQueryValue(value), false); }
  const job = structuredClone(fixtures.public_jobs); job.jobs[0].address = 'private'; assert.equal(isApiQueryValue(job), false);
  const draft = structuredClone(fixtures.admin_catalog.current); draft.status = 'draft'; draft.texts[0].editions.ru.revision = '1';
  assert.equal(isApiCommand({ type: 'save_catalog', draft, expectedSequence: null }), false);
});
test('F4 common static catalogue has complete, semantically documented UI resources', async () => {
  const catalog = JSON.parse(await readFile(new URL('../lib/src/catalog.json', import.meta.url), 'utf8'));
  const audit = (await Promise.all(['../../../docs/f4/F4_LOCALIZATION_AUDIT.md', '../../../docs/f5/F5_LOCALIZATION_AUDIT.md'].map(file => readFile(new URL(file, import.meta.url), 'utf8')))).join('\n');
  for (const key of Object.keys(catalog.ui.en)) assert.match(audit, new RegExp(`\\b${key}\\b`), `Missing semantic audit for ${key}`);
  for (const language of languages) {
    assert.deepEqual(Object.keys(catalog.ui[language]).sort(), Object.keys(catalog.ui.en).sort());
    for (const key of Object.keys(catalog.ui.en)) assert.ok(uiText(language, key).trim());
  }
});

test('O-D04 owner-approved HELPY service-order terminology is exact in TH/RU/EN', () => {
  const approved = {
    jobsTitle: ['งานที่เปิดรับ', 'Доступные заказы', 'Available jobs'],
    noJobs: ['ไม่มีงาน', 'Нет заказов', 'No jobs'],
    professional: ['ผู้ให้บริการ', 'Мастер', 'Service provider'],
    respond: ['เสนอรับงาน', 'Откликнуться', 'Respond'],
    orderForm: ['แบบฟอร์มงาน', 'Форма заказа', 'Job form'],
    submitOrder: ['สร้างงาน', 'Создать заказ', 'Create job'],
    information: ['รายละเอียดงาน', 'Информация о заказе', 'Job details'],
  };
  for (const [key, expected] of Object.entries(approved)) assert.deepEqual(languages.map(language => uiText(language, key)), expected);
});
