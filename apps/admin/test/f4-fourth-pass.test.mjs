import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { JSDOM } from 'jsdom';

import {
  draftDisplayProjection,
  catalogDisplayProjection,
} from '@helpy/contracts';

import { harness } from '../../backend/test/f2-harness.mjs';
import {
  validateCatalog,
  publishedText,
} from '../../backend/dist/domain/catalog.js';

import {
  createNodeServer,
} from '../../backend/dist/infrastructure/node-server.js';

import {
  CatalogWorkspace,
} from '../src/application/catalog-workspace.ts';

import {
  BrowserApi,
} from '../src/infrastructure/browser-api.ts';

import {
  LanguageSettings,
} from '../src/application/language-settings.ts';

import {
  mountAdmin,
} from '../src/presentation/mount-admin.ts';

const draft = () => ({
  ...structuredClone(harness().fixture),
  version: 2,
  status: 'draft',
});

async function mounted(t, drafts, state = {}) {
  const dom = new JSDOM('<section></section>', {
    url: 'http://localhost/',
  });

  const root = dom.window.document.querySelector('section');

  const workspace = new CatalogWorkspace({
    open() {},
    async query() {
      return {
        type: 'admin_catalog',
        current: state.current ?? null,
        drafts: structuredClone(state.drafts ?? drafts),
      };
    },
  });

  await workspace.connect('admin');

  const dispose = mountAdmin(
    root,
    new LanguageSettings({
      read: () => 'en',
      write() {},
    }),
    workspace,
  );

  t.after(() => {
    dispose();
    dom.window.close();
  });

  [...root.querySelectorAll('button')]
    .find(button => button.textContent.includes('2 / 1'))
    .click();

  return { dom, root, workspace };
}

function edit(dom, root, value) {
  const input = root.querySelector('textarea[lang=en]');
  input.value = value;
  input.dispatchEvent(
    new dom.window.Event('input', { bubbles: true }),
  );
  return input;
}

async function realServer(t) {
  const h = harness();

  const server = createNodeServer({
    core: h.core,
    ports: h.ports,
    photos: {},
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  t.after(() => {
    server.closeAllConnections();
    server.close();
  });

  const origin = `http://127.0.0.1:${server.address().port}`;

  return () => new BrowserApi(
    (url, init) => fetch(origin + url, init),
  );
}

test('D01: edited translation must not display Approved', async t => {
  const source = draft();
  source.texts[0].editions.en.approvedBy = 'admin';

  const { dom, root } = await mounted(t, [source]);

  const input = root.querySelector('textarea[lang=en]');
  const before = input.parentElement.querySelector('span').textContent;

  edit(dom, root, 'INDEPENDENT MODIFIED TRANSLATION');

  const after = root
    .querySelector('textarea[lang=en]')
    .parentElement.querySelector('span').textContent;

  assert.equal(root.querySelector('#catalog-configuration'), null);
  console.log({ before, after });

  assert.notEqual(after, before);
});

for (const action of ['select', 'create']) {
  test(`D02: unsaved input protected during ${action}`, async t => {
    const source = draft();
    const other = { ...structuredClone(source), version: 3 };

    const { dom, root } = await mounted(t, [source, other]);

    edit(dom, root, 'INDEPENDENT UNSAVED TEXT');

    const control = action === 'create'
      ? root.querySelector('[data-action=createDraft]')
      : [...root.querySelectorAll('button')]
          .find(button => button.textContent.includes('3 / 1'));

    if (action === 'create') assert.equal(control, null);
    else { assert.equal(control.disabled, true); if (!control.disabled) control.click(); }

    assert.equal(
      root.querySelector('textarea[lang=en]').value,
      'INDEPENDENT UNSAVED TEXT',
    );
  });
}

test('D03a: concurrent creation reports conflict before preview', async t => {
  const api = await realServer(t);

  const first = new CatalogWorkspace(api());
  const second = new CatalogWorkspace(api());

  await first.connect('admin');
  await second.connect('admin');

  const mine = first.candidate();
  const theirs = second.candidate();

  mine.texts[0].editions.en.text = 'FIRST ADMIN';
  theirs.texts[0].editions.en.text = 'SECOND ADMIN';

  await second.save(theirs, theirs);
  assert.equal(second.status, 'saved');

  await first.refresh();

  const eligible = first.previewable(mine);

  console.log({
    previewable: eligible,
    status: first.status,
    server: first.drafts[0].texts[0].editions.en.text,
  });

  await first.save(mine, mine);

  assert.equal(first.status, 'conflict');
  assert.equal(
    first.drafts[0].texts[0].editions.en.text,
    'SECOND ADMIN',
  );

  assert.equal(eligible, false);
});

test('D03b: removed draft is not editable after later publication', async t => {
  const source = draft();
  const state = { drafts: [source] };

  const { root, workspace } = await mounted(t, [source], state);

  state.drafts = [];
  state.current = {
    ...structuredClone(source),
    version: 3,
    sequence: 4,
    status: 'published',
  };

  await workspace.refresh();

  assert.equal(workspace.drafts.length, 0);

  const save = root.querySelector('[data-action=saveDraft]');

  console.log({
    published: workspace.current.version,
    drafts: workspace.drafts.length,
    editable: Boolean(save && !save.disabled),
  });

  assert.ok(!save || save.disabled);
});

for (const location of ['question', 'table']) {
  for (const kind of ['text', 'boolean', 'integer', 'dimensions']) {
    test(`D04 projection parity ${location}/${kind}`, () => {
      const source = structuredClone(harness().fixture);

      const form = source.scenarios.find(scenario =>
        location === 'question'
          ? scenario.form.questions.length
          : scenario.form.tables.length
      ).form;

      const fields = location === 'question'
        ? form.questions
        : form.tables[0].columns;

      fields.push({
        id: 'independent-' + kind,
        textId: fields[0].textId,
        kind,
        required: false,
        choices: [{
          id: 'obsolete',
          textId: 'absent-old-choice',
        }],
      });

      assert.equal(validateCatalog(source, true).ok, true);

      const publicProjection = catalogDisplayProjection(
        source,
        (id, locale) => publishedText(source, id, locale),
      );

      assert.ok(publicProjection);

      assert.ok(draftDisplayProjection(source));
    });
  }
}

test('D04 real HTTP: successful publication remains publicly readable', async t => {
  const api = await realServer(t);
  const workspace = new CatalogWorkspace(api());

  await workspace.connect('admin');

  const source = workspace.candidate();

  const question = source.scenarios
    .flatMap(scenario => scenario.form.questions)
    .find(field => field.kind === 'text');

  question.choices = [{
    id: 'obsolete',
    textId: 'absent-old-choice',
  }];

  await workspace.save(source, source);
  console.log('save:', workspace.status);
  assert.equal(workspace.status, 'saved');

  const saved = workspace.drafts[0];
  const key = `${saved.id}:${saved.version}`;

  await workspace.execute({
    type: 'approve_content_set',
    key,
    sequence: saved.sequence,
    revisions: saved.texts.map(text => ({
      textId: text.id,
      revision: text.revision,
    })),
    confirmed: true,
  });

  console.log('approval:', workspace.status);
  assert.equal(workspace.status, 'saved');

  await workspace.execute({
    type: 'publish_catalog',
    key,
    sequence: workspace.drafts[0].sequence,
  });

  console.log('publication:', workspace.status);
  assert.equal(workspace.status, 'saved');

  const response = await api().query({
    type: 'public_catalog',
  });

  assert.equal(response.catalog.version, source.version);
});

test('Fourth D04: obsolete choices are stripped only for inactive kinds', () => {
  for (const location of ['question', 'table']) {
    for (const kind of ['text', 'boolean', 'integer', 'dimensions']) {
      const source = structuredClone(harness().fixture);
      const form = source.scenarios.find(scenario => location === 'question'
        ? scenario.form.questions.length : scenario.form.tables.length).form;
      const fields = location === 'question' ? form.questions : form.tables[0].columns;
      const field = { id: 'obsolete-test', textId: fields[0].textId, kind,
        required: false, choices: [{ id: 'old', textId: 'missing' }, { id: 'old', textId: 'missing' }] };
      fields.push(field);
      const before = structuredClone(source);
      const preview = draftDisplayProjection(source);
      const published = catalogDisplayProjection(source, (id, locale) => publishedText(source, id, locale));
      for (const projection of [preview, published]) {
        const questions = projection.scenarios.flatMap(item => [
          ...item.form.questions, ...item.form.tables.flatMap(table => table.columns),
        ]);
        assert.equal(questions.find(item => item.id === field.id).choices, undefined);
      }
      assert.deepEqual(source, before);
      field.kind = 'choice';
      assert.throws(() => draftDisplayProjection(source));
      assert.throws(() => catalogDisplayProjection(source, (id, locale) => publishedText(source, id, locale)));
    }
  }
});

test('Fourth D02: local changes have an explicit cancellation path', async t => {
  const source = draft();
  const { dom, root } = await mounted(t, [source]);
  edit(dom, root, 'UNSAVED');
  assert.ok(root.querySelector('[data-editor-heading]').textContent);
  assert.equal(root.querySelector('[data-action=createDraft]'), null);
  const cancel = root.querySelector('[data-action=reloadServer]');
  assert.ok(cancel);
  dom.window.confirm = () => true;
  cancel.click();
  assert.equal(root.querySelector('textarea[lang=en]').value, source.texts[0].editions.en.text);
  assert.equal(root.querySelector('[data-action=createDraft]'), null);
  root.querySelector('[data-action=cancel]').click();
  assert.equal(root.querySelector('[data-action=createDraft]').disabled, false);
});

test('UX: text editor follows selected object rather than an unrelated category', async t => {
  const source = draft();
  const { root } = await mounted(t, [source]);
  const tabs = root.querySelectorAll('.editor-tabs button');
  tabs[1].click();
  const entity = source.entities[0];
  const picker = root.querySelector('.context-texts select');
  assert.ok(picker);
  assert.deepEqual(new Set([...picker.options].map(item => item.value)), new Set([entity.title, entity.description]));
  assert.equal(root.querySelector('[data-action=createDraft]'), null);
});

test('UX: category and service navigation constrain the next object list', async t => {
  const source = draft();
  const { root } = await mounted(t, [source]);
  const category = source.categories[0];
  const services = source.entities.filter(item => item.categoryId === category.id);
  const next = [...root.querySelectorAll('.catalog-editor > button')].find(button => button.textContent.includes('→'));
  assert.ok(next);
  next.click();
  assert.equal(root.querySelectorAll('.catalog-editor .object-list button').length, services.length);
  if (services.length) {
    const service = services[0];
    [...root.querySelectorAll('.catalog-editor > button')].find(button => button.textContent.includes('→')).click();
    assert.equal(root.querySelectorAll('.catalog-editor .object-list button').length, source.scenarios.filter(item => item.entityId === service.id).length);
    assert.equal(root.querySelectorAll('.editor-context button').length, 2);
    [...root.querySelectorAll('.editor-context button')].at(-1).click();
    assert.equal(root.querySelectorAll('.catalog-editor .object-list button').length, services.length);
  }
  assert.equal(root.querySelector('.technical-details'), null);
});
