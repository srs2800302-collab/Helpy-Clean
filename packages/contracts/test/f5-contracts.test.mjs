import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { apiFailureCodes, commandFields, codeText, uiText, modelFields, isApiCommand, isApiQuery, isApiQueryValue, isModel } from '../dist/src/index.js';

test('F5 API-02 every protected F3 view validates its nested model rather than accepting an arbitrary object or array', async () => {
  const fixtures = JSON.parse(await readFile(new URL('../fixtures/f3-api.json', import.meta.url)));
  for (const fixture of fixtures.queryViews) {
    assert.equal(isApiQueryValue(fixture), true, fixture.type);
    for (const [field, value] of Object.entries(fixture)) {
      if (field === 'type' || value === null || typeof value !== 'object') continue;
      const malformed = { ...structuredClone(fixture), [field]: Array.isArray(value) ? [{}] : { unexpected: true } };
      assert.equal(isApiQueryValue(malformed), false, `${fixture.type}.${field}`);
    }
  }
});

test('F5 API-02 typed scope/message/finance schemas preserve exact money and refuse unknown fields and malformed leaves', () => {
  const scope = { id: 'i', categoryId: 'c', entityId: 'e', scenarioId: 's', answers: { dimensions: [60, 80], ready: false, count: 3 }, photos: { evidence: ['photo'] }, tables: { measurements: [{ width: 60 }] } };
  assert.equal(isModel(scope, 'ScopeItem'), true);
  for (const mutate of [value => { value.answers.dimensions = [60, 'bad']; }, value => { value.photos.evidence = [1]; }, value => { value.tables.measurements = [{ width: {} }]; }, value => { value.private = 'not in the contract'; }]) {
    const value = structuredClone(scope); mutate(value); assert.equal(isModel(value, 'ScopeItem'), false);
  }
  const message = { id: 'm', chatId: 'c', authorId: 'u', sender: 'user', original: 'original', originalLanguage: null, photoIds: [], at: 100 };
  for (const extra of [{ photoIds: [2] }, { sender: 'system' }, { at: 1.5 }, { secret: 'private' }]) {
    assert.equal(isApiQueryValue({ type: 'chat_history', messages: [{ ...message, ...extra }] }), false);
  }
  const debt = { outstandingDebt: '9007199254740993123456789', effectiveMasterDebtThreshold: '1000', cashAvailable: false, mode: 'noncash_only', currency: 'THB' };
  assert.equal(isApiQueryValue({ type: 'debt', view: debt }), true);
  for (const extra of [{ outstandingDebt: 1 }, { outstandingDebt: '1.5' }, { currency: 'USD' }, { cashAvailable: 'true' }]) {
    assert.equal(isApiQueryValue({ type: 'debt', view: { ...debt, ...extra } }), false);
  }
  assert.equal(isApiQueryValue({ type: 'reputation', summary: { workQuality: 4.5, reliability: 0.5, reviewsCount: 2, experience: 3, reviews: [] } }), true);
  assert.equal(isApiQueryValue({ type: 'contacts', contacts: { email: null, phone: 'synthetic' } }), true);
  assert.equal(isApiQueryValue({ type: 'contacts', contacts: { email: {} } }), false);
});

test('F5 API-02 nested command/query input is checked by the same schemas as its generated Dart DTO', async () => {
  const fixtures = JSON.parse(await readFile(new URL('../fixtures/f3-api.json', import.meta.url)));
  for (const command of fixtures.commands) {
    assert.equal(isApiCommand(command), true, command.type);
    for (const [key, value] of Object.entries(command)) {
      if (value === null || typeof value !== 'object') continue;
      const malformed = { ...structuredClone(command), [key]: Array.isArray(value) ? [{}] : { unexpected: true } };
      assert.equal(isApiCommand(malformed), false, `${command.type}.${key}`);
    }
  }
  assert.equal(isApiQuery({ type: 'information', catalogKey: 'key', targets: [{ categoryId: 'c' }], locale: 'ru' }), false);
  assert.equal(isApiQuery({ type: 'information', catalogKey: 'key', targets: [{ categoryId: 'c', entityId: 'e', scenarioId: 's' }], locale: 'ru' }), true);
});

test('R60 UX14: typed audit, diagnostics, resource, finance and delivery values are localized in every interface language',()=>{
  const models=['AuditRecordView','DiagnosticEntryView','FinancialRecordView','NotificationDeliveryView','SystemNotificationView','AdministrativeResource','RepaymentProjection','NotificationResourceView'];
  const codes=new Set([...apiFailureCodes,...Object.keys(commandFields).map(type=>'operation:'+type)]);
  for(const name of models)for(const kind of Object.values(modelFields[name]))if(kind.includes('enum:'))for(const code of kind.split('enum:')[1].replace(/\?$/,'').split('|'))codes.add(code);
  for(const language of ['th','ru','en'])for(const code of codes)assert.notEqual(codeText(language,code),uiText(language,'systemEvent'),language+':'+code);
});

test('R60 UX22: notification context is backwards compatible and validates optional labels and counterparts',()=>{
  const resource={kind:'job',id:'job',jobLabels:[{locale:'en',text:'Washer'}],counterpartId:'master',counterpartName:'Name',counterpartRole:'master',chatId:'chat'};
  assert.equal(isModel(resource,'NotificationResourceView'),true);
  assert.equal(isModel({kind:'job',id:'job'},'NotificationResourceView'),true);
  assert.equal(isModel({...resource,jobLabels:[{locale:'xx',text:'Washer'}]},'NotificationResourceView'),false);
  assert.equal(isModel({...resource,counterpartRole:'admin'},'NotificationResourceView'),false);
  assert.equal(isModel({...resource,address:'Private'},'NotificationResourceView'),false);
});
