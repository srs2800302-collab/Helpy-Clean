import { languages, languageName, modelFields, uiText, type CatalogRevision, type Language, type UiKey } from '@helpy/contracts';

export interface EditorSelection { category?: string | undefined; entity?: string | undefined; scenario?: string | undefined; collection?: keyof Pick<CatalogRevision, 'categories' | 'entities' | 'scenarios' | 'blocks' | 'bindings' | 'texts'>; id?: string | undefined; textIds?: string[] | undefined; opened?: Set<string> | undefined; focusTextId?: string | undefined; textLabels?: Record<string, string> | undefined }

export function mountCatalogEditor(parent: HTMLElement, draft: CatalogRevision, language: Language, selection: EditorSelection, disabled: boolean, change: (value: CatalogRevision, redraw: boolean) => void, registerTextRefresh?: (refresh: () => void) => void): CatalogRevision {
  const document = parent.ownerDocument, t = (key: UiKey) => uiText(language, key);
  draft = structuredClone(draft);
  const textRefreshers: (() => void)[] = [];
  registerTextRefresh?.(() => textRefreshers.forEach(refresh => refresh()));
  const value = draft as unknown as Record<string, unknown>;
  const labels: Record<string, UiKey> = { categories: 'categories', entities: 'services', scenarios: 'scenarios', blocks: 'content', bindings: 'rules', texts: 'text', title: 'name', description: 'itemDescription', enabled: 'enabled', order: 'order', form: 'orderForm', questions: 'questions', photos: 'photos', tables: 'tables', when: 'conditions', routes: 'routes', stops: 'rules', required: 'requiredField', minimumRows: 'minimumRows', initialRows: 'tables', fixedRows: 'fixedRows', columns: 'questions', editions: 'text', text: 'text', revision: 'version', sequence: 'sequence' };
  const element = <K extends keyof HTMLElementTagNameMap>(name: K, text?: string): HTMLElementTagNameMap[K] => { const node = document.createElement(name); if (text) node.textContent = text; return node; };
  Object.assign(labels, { architecture: 'structure', kind: 'fieldType', choices: 'options', minimum: 'minimum', maximum: 'maximum', formats: 'formats', equals: 'conditions', initialRows: 'initialRows', meaning: 'meaning', roles: 'customer', role: 'customer', action: 'scenarios', target: 'routes', linkedCategories: 'linkedServices', scenarioIds: 'scenarios' });
  const references: Record<string, UiKey> = { categoryId: 'categories', entityId: 'services', scenarioId: 'scenarios', textId: 'text', blockId: 'content', questionId: 'questions', blockRevision: 'version' };
  const name = (key: string) => key === 'id' ? 'ID' : ['role', 'roles'].includes(key) ? `${t('customer')} / ${t('professional')}` : references[key] ? t(references[key]) : labels[key] ? t(labels[key]) : key;
  const architectureNames: Record<string, UiKey> = {
    scenario_first: 'architectureActionFirst', terminal: 'architectureTerminal',
    equipment: 'architectureEquipment', repeatable_points: 'architectureRepeatable',
    structured: 'architectureStructured', equipment_list: 'architectureEquipmentList',
  };
  const optionName = (key: string) => (architectureNames[key] ? t(architectureNames[key]) : undefined) ?? (({ client: t('customer'), master: t('professional'), text: t('text'), string: t('text'), boolean: t('boolean'), integer: t('integer'), number: t('integer'), choice: t('options'), dimensions: `${t('width')} / ${t('height')} / ${t('depth')}` } as Record<string, string>)[key] ?? key);
  const unnamed = t('untitled');
  const label = (id: string) => {
    const text = draft.texts.find(item => item.id === id);
    return text ? text.editions[language]?.text || unnamed : t('invalidInput');
  };
  const commit = (redraw = false) => change(value as unknown as CatalogRevision, redraw);
  // Keep the active group compact and retain its state across redraws.
  const openDisclosure = (path: string) => {
    const opened = selection.opened ??= new Set<string>();
    const group = path.slice(0, path.lastIndexOf('/'));
    for (const previous of opened) {
      if (previous !== path && previous.slice(0, previous.lastIndexOf('/')) === group) opened.delete(previous);
    }
    opened.add(path);
  };
  const disclosure = (node: HTMLDetailsElement, path: string) => {
    node.open = selection.opened?.has(path) ?? false;
    node.querySelector('summary')?.addEventListener('click', event => {
      event.preventDefault();
      if (node.open) { node.open = false; selection.opened?.delete(path); return; }
      for (const sibling of node.parentElement?.children ?? []) {
        if (sibling !== node && sibling instanceof document.defaultView!.HTMLDetailsElement && sibling.className === node.className) sibling.open = false;
      }
      openDisclosure(path); node.open = true;
      const focus = node.dataset.textId;
      if (focus) { selection.focusTextId = focus; change(draft, true); }
    });
  };
  const tabs = element('nav'); tabs.className = 'editor-tabs'; parent.append(tabs);
  const schemas = { categories: 'CatalogCategory', entities: 'CatalogEntity', scenarios: 'CatalogScenario', blocks: 'CatalogBlock', bindings: 'CatalogBinding', texts: 'CatalogText' } as const;
  const collection = selection.collection ?? 'categories';
  for (const key of Object.keys(schemas) as (keyof typeof schemas)[]) {
    const button = element('button', name(key)); button.type = 'button'; button.disabled = disabled; button.setAttribute('aria-pressed', String(key === collection));
    button.addEventListener('click', () => {
      if (selected && collection === 'categories' && ['entities', 'scenarios', 'bindings'].includes(key)) {
        selection.category = selected.id; selection.entity = undefined; selection.scenario = undefined;
      }
      if (selected && collection === 'entities' && 'categoryId' in selected && ['scenarios', 'bindings'].includes(key)) {
        selection.category = selected.categoryId; selection.entity = selected.id; selection.scenario = undefined;
      }
      selection.collection = key; selection.id = undefined; selection.opened = new Set(); selection.focusTextId = undefined; change(draft, true); }); tabs.append(button);
  }
  const rulesFor = (category?: string, entity?: string, scenario?: string) =>
    draft.bindings.filter(binding => (!binding.categoryId || binding.categoryId === category) &&
      (!binding.entityId || binding.entityId === entity) && (!binding.scenarioId || binding.scenarioId === scenario));
  const allItems = collection === 'bindings' && selection.category
    ? rulesFor(selection.category, selection.entity, selection.scenario)
    : draft[collection];
  const sameBinding = (a: CatalogRevision['bindings'][number], b: CatalogRevision['bindings'][number]) =>
    a.blockId === b.blockId && a.blockRevision === b.blockRevision && a.categoryId === b.categoryId &&
    a.entityId === b.entityId && a.scenarioId === b.scenarioId && a.order === b.order;
  const bothLabel = { ru: 'Клиент и мастер', en: 'Client and master', th: 'ลูกค้าและช่าง' }[language];
  const partner = (binding: CatalogRevision['bindings'][number]) => {
    const matches = draft.bindings.filter(other => sameBinding(binding, other));
    return matches.length === 2 ? matches.find(other => other.role !== binding.role) : undefined;
  };
  const items = allItems.filter(item =>
    collection === 'entities' && selection.category ? 'categoryId' in item && item.categoryId === selection.category :
    collection === 'scenarios' && selection.entity ? 'entityId' in item && item.entityId === selection.entity :
    collection === 'scenarios' && selection.category ? 'entityId' in item && draft.entities.some(entity => entity.id === item.entityId && entity.categoryId === selection.category) : true);
  const context = element('div'); context.className = 'editor-context';
  const navigate = (next: NonNullable<EditorSelection['collection']>, id?: string) => {
    selection.collection = next; selection.id = id; selection.opened = new Set(); selection.focusTextId = undefined; change(draft, true);
  };
  if (selection.category && ['entities', 'scenarios', 'bindings'].includes(collection)) {
    const category = draft.categories.find(item => item.id === selection.category);
    if (category) {
      const back = element('button', label(category.title)); textRefreshers.push(() => { back.textContent = label(category.title); }); back.type = 'button'; back.disabled = disabled;
      back.onclick = () => { selection.category = undefined; selection.entity = undefined; selection.scenario = undefined; navigate('categories', category.id); };
      context.append(back);
    }
  }
  if (selection.entity && ['scenarios', 'bindings'].includes(collection)) {
    const entity = draft.entities.find(item => item.id === selection.entity);
    if (entity) {
      const back = element('button', label(entity.title)); textRefreshers.push(() => { back.textContent = label(entity.title); }); back.type = 'button'; back.disabled = disabled;
      back.onclick = () => { selection.entity = undefined; selection.scenario = undefined; navigate('entities', entity.id); }; context.append(back);
    }
  }
  if (selection.scenario && collection === 'bindings') {
    const scenario = draft.scenarios.find(item => item.id === selection.scenario);
    if (scenario) {
      const back = element('button', label(scenario.title)); textRefreshers.push(() => { back.textContent = label(scenario.title); }); back.type = 'button'; back.disabled = disabled;
      back.onclick = () => { selection.scenario = undefined; navigate('scenarios', scenario.id); };
      context.append(back);
    }
  }
  parent.append(context);
  if (selection.category && ['entities', 'scenarios', 'bindings'].includes(collection)) {
    const all = element('button', t('unrestricted')); all.type = 'button'; all.disabled = disabled;
    all.onclick = () => { selection.category = undefined; selection.entity = undefined; selection.scenario = undefined; navigate(collection); };
    parent.append(all);
  }
  const selected = items.find(item => item.id === selection.id) ?? items[0];
  const paired = selected && 'blockId' in selected ? partner(selected) : undefined;
  const itemLabel = (item: typeof items[number]): string => {
    if ('title' in item) return label(item.title);
    if ('textId' in item) return label(item.textId);
    if ('blockId' in item) { const block = draft.blocks.find(block => block.id === item.blockId && block.revision === item.blockRevision); const category = draft.categories.find(category => category.id === item.categoryId);
      const entity = draft.entities.find(entity => entity.id === item.entityId);
      const scenario = draft.scenarios.find(scenario => scenario.id === item.scenarioId);
      const scope = scenario ? label(scenario.title) : entity ? label(entity.title) : category ? label(category.title) : t('generalRule');
      return `${block ? label(block.textId) : t('invalidInput')} · ${partner(item) ? bothLabel : optionName(item.role)} · ${scope}`; }
    if ('editions' in item) {
      const contexts: string[] = [];
      for (const [key, objects] of Object.entries({ categories: draft.categories, entities: draft.entities, scenarios: draft.scenarios, blocks: draft.blocks })) {
        for (const object of objects) {
          const references = (node: unknown): boolean => !!node && typeof node === 'object' && Object.entries(node).some(([property, entry]) =>
            ['title', 'description', 'textId'].includes(property) && entry === item.id || references(entry));
          if (references(object)) contexts.push(name(key) + ' · ' + ('title' in object ? label(object.title) : label(object.textId)));
        }
      }
      const approved = languages.filter(locale => item.editions[locale]?.approvedBy).length;
      return [item.editions[language]?.text || unnamed, ...contexts, approved === languages.length ? t('approved') : t('notApproved')].join(' · ');
    }
    return t('invalidInput');
  };
  const chooser = element('section'); chooser.className = ['blocks', 'bindings', 'texts'].includes(collection) ? 'object-list long-list' : 'object-list'; chooser.setAttribute('aria-label', name(collection));
  if (['blocks', 'bindings', 'texts'].includes(collection)) {
    const search = element('input'); search.type = 'search'; search.placeholder = t('search'); search.setAttribute('aria-label', t('search'));
    search.addEventListener('input', () => { for (const row of chooser.querySelectorAll('button')) row.hidden = !row.textContent?.toLocaleLowerCase().includes(search.value.toLocaleLowerCase()); });
    parent.append(search);
  }
  for (const item of items) {
    if ('blockId' in item && partner(item) && item.role === 'master' && item.id !== selected?.id) continue;
    if ('blockId' in item && item.role === 'client' && partner(item)?.id === selected?.id) continue;
    const button = element('button', itemLabel(item)); textRefreshers.push(() => { button.textContent = itemLabel(item); }); button.type = 'button'; button.disabled = disabled;
    button.setAttribute('aria-pressed', String(item.id === selected?.id));
    button.addEventListener('click', () => { selection.id = item.id;
      if (collection === 'categories') { selection.category = item.id; selection.entity = undefined; selection.scenario = undefined; }
      if (collection === 'entities' && 'categoryId' in item) { selection.category = item.categoryId; selection.entity = item.id; selection.scenario = undefined; }
      if (collection === 'scenarios' && 'entityId' in item) { selection.entity = item.entityId; selection.category = draft.entities.find(entity => entity.id === item.entityId)?.categoryId; selection.scenario = item.id; }
      selection.opened = new Set(); selection.focusTextId = undefined; change(draft, true); }); chooser.append(button);
  }
  parent.append(chooser);
  if (selected && collection === 'categories') {
    const related = draft.entities.filter(item => item.categoryId === selected.id);
    const button = element('button', `${t('services')} (${related.length}) →`); button.type = 'button'; button.disabled = disabled;
    button.onclick = () => { selection.category = selected.id; selection.entity = undefined; selection.scenario = undefined; navigate('entities'); }; parent.append(button);
  }
  if (selected && collection === 'entities' && 'categoryId' in selected) {
    const related = draft.scenarios.filter(item => item.entityId === selected.id);
    const button = element('button', `${t('scenarios')} (${related.length}) →`); button.type = 'button'; button.disabled = disabled;
    button.onclick = () => { selection.category = selected.categoryId; selection.entity = selected.id; navigate('scenarios'); }; parent.append(button);
  }
  if (selected && ['categories', 'entities', 'scenarios'].includes(collection)) {
    const scenario = collection === 'scenarios' && 'entityId' in selected ? selected : undefined;
    const entity = collection === 'entities' && 'categoryId' in selected ? selected
      : scenario ? draft.entities.find(item => item.id === scenario.entityId) : undefined;
    const category = collection === 'categories' ? selected.id : entity?.categoryId;
    if (category) {
      const related = rulesFor(category, entity?.id, scenario?.id);
      const button = element('button', `${t('rules')} (${related.length})`); button.type = 'button'; button.disabled = disabled;
      button.onclick = () => { selection.category = category; selection.entity = entity?.id; selection.scenario = scenario?.id; navigate('bindings'); };
      parent.append(button);
    }
  }
  const textIds = new Set<string>();
  const contextualLabels: Record<string, string> = {};
  const titleLabel = t('name');
  const descriptionLabel = t('itemDescription');
  const recordText = (id: string, caption: string) => { textIds.add(id); contextualLabels[id] ??= caption; };
  function collect(node: unknown, context = ''): void {
    if (Array.isArray(node)) { node.forEach((item, index) => collect(item, `${context} ${index + 1}`)); return; }
    if (!node || typeof node !== 'object') return;
    for (const [key, entry] of Object.entries(node)) {
      if (['title', 'description', 'textId'].includes(key) && typeof entry === 'string') {
        recordText(entry, key === 'title' ? titleLabel : key === 'description' ? descriptionLabel : context || t('text'));
      } else if (typeof entry === 'object') collect(entry, [context, labels[key] ? t(labels[key]) : ''].filter(Boolean).join(' · '));
    }
  }
  if (selected) {
    collect(selected);
    if ('editions' in selected) recordText(selected.id, t('text'));
    if ('blockId' in selected) { const block = draft.blocks.find(block => block.id === selected.blockId && block.revision === selected.blockRevision); if (block) recordText(block.textId, t('content')); }
  }
  selection.textIds = [...textIds]; selection.textLabels = contextualLabels;
  const createText = (): string => {
    const id = crypto.randomUUID();
    (value.texts as unknown[]).push({ id, revision: 1, meaning: 1, editions: Object.fromEntries(languages.map(locale => [locale, { text: '', revision: 1, approvedBy: null }])) });
    return id;
  };
  const initial = (kind: string): unknown => {
    if (kind.startsWith('optional:')) return initial(kind.slice(9));
    if (kind.endsWith('?')) return null;
    if (kind === '@CatalogPhoto') return { ...Object.fromEntries(Object.entries(modelFields.CatalogPhoto).filter(([, type]) => !type.startsWith('optional:')).map(([key, type]) => [key, key === 'id' ? crypto.randomUUID() : key === 'textId' ? createText() : initial(type)])), formats: ['image/webp'] };
    if (kind.startsWith('@')) return Object.fromEntries(Object.entries(modelFields[kind.slice(1) as keyof typeof modelFields]).filter(([, type]) => !type.startsWith('optional:')).map(([key, type]) => [key, key === 'id' || key === 'action' ? crypto.randomUUID() : ['title', 'description', 'textId'].includes(key) ? createText() : initial(type)]));
    if (kind.startsWith('list:')) return [];
    if (kind.startsWith('map:')) return Object.fromEntries(languages.map(locale => [locale, initial(kind.slice(4))]));
    if (kind.startsWith('enum:')) return kind.slice(5).split('|')[0];
    return kind === 'boolean' ? false : kind === 'number' ? 1 : '';
  };
  const add = element('button', `${t('add')} / ${name(collection)}`); add.type = 'button'; add.disabled = disabled || collection === 'bindings' && !draft.blocks.some(block => block.enabled && block.roles.length);
  add.addEventListener('click', () => { const item = initial(`@${schemas[collection]}`) as Record<string, unknown>; if (collection === 'entities') item.categoryId = selection.category ?? draft.categories[0]?.id ?? ''; if (collection === 'scenarios') {
      item.entityId = selection.entity ?? draft.entities[0]?.id ?? '';
      const owner = draft.entities.find(entity => entity.id === item.entityId);
      if (owner) (owner.scenarioIds as string[]).push(String(item.id));
    }
    if (collection === 'bindings') {
      const block = draft.blocks.find(block => block.enabled && block.roles.length);
      if (!block) return;
      item.blockId = block.id; item.blockRevision = block.revision; item.role = block.roles[0];
      if (selection.category) item.categoryId = selection.category;
      if (selection.entity) item.entityId = selection.entity;
      if (selection.scenario) item.scenarioId = selection.scenario;
    }
    (value[collection] as unknown[]).push(item); selection.id = String(item.id); commit(true); }); parent.append(add);
  if (!selected) return draft;
  const index = draft[collection].findIndex(item => item.id === selected.id), item = (value[collection] as Record<string, unknown>[])[index]!;
  const routeTargets = draft.scenarios.flatMap(scenario => scenario.form.routes.map(route => route.target));
  const referenced = collection === 'categories'
    ? draft.entities.some(entity => entity.categoryId === selected.id) || draft.bindings.some(binding => binding.categoryId === selected.id) || routeTargets.some(target => target.categoryId === selected.id) || draft.scenarios.some(scenario => scenario.form.linkedCategories.includes(selected.id))
    : collection === 'entities'
      ? draft.scenarios.some(scenario => scenario.entityId === selected.id) || draft.bindings.some(binding => binding.entityId === selected.id) || routeTargets.some(target => target.entityId === selected.id)
    : collection === 'scenarios'
      ? draft.bindings.some(binding => binding.scenarioId === selected.id) || routeTargets.some(target => target.scenarioId === selected.id)
    : collection === 'blocks' ? draft.bindings.some(binding => binding.blockId === selected.id)
    : collection === 'texts' ? [...draft.categories, ...draft.entities, ...draft.scenarios, ...draft.blocks].some(object => {
        const references = new Set<string>();
        const visit = (node: unknown): void => {
          if (!node || typeof node !== 'object') return;
          for (const [key, entry] of Object.entries(node)) {
            if (['title', 'description', 'textId'].includes(key) && typeof entry === 'string') references.add(entry);
            else if (typeof entry === 'object') visit(entry);
          }
        };
        visit(object); return references.has(selected.id);
      }) : false;
  const remove = element('button', t('remove')); remove.type = 'button'; remove.disabled = disabled || referenced;
  if (referenced) {
    const reason = t('linkedItemsFirst');
    remove.title = reason; parent.append(element('p', reason));
  }
  remove.addEventListener('click', () => {
    if (referenced) return;
    if (collection === 'scenarios') for (const entity of draft.entities) {
      if (entity.scenarioIds.includes(selected.id)) (entity as {scenarioIds: readonly string[]}).scenarioIds = entity.scenarioIds.filter(id => id !== selected.id);
    }
    if (paired && collection === 'bindings') {
      const bindings = value.bindings as CatalogRevision['bindings'][number][];
      const otherIndex = bindings.findIndex(binding => binding.id === paired.id);
      if (otherIndex >= 0) bindings.splice(otherIndex, 1);
    }
    const records = value[collection] as {id: string}[];
    records.splice(records.findIndex(record => record.id === selected.id), 1); selection.id = undefined; commit(true);
  }); parent.append(remove);

  const numericChecks: (() => void)[] = [];
  const summaries: (() => void)[] = [];
  const conditionRecords = new Map<string, Record<string, unknown>>();
  function field(parent: HTMLElement, key: string, kind: string, get: () => unknown, set: (next: unknown) => void, path = key, owner?: Record<string, unknown>): void {
    const wrapper = element('fieldset'); wrapper.append(element('legend', name(key))); parent.append(wrapper);
    if (key === 'id' || key === 'revision' || key === 'blockRevision' || key === 'meaning') wrapper.className = 'technical-field';
    if (kind.startsWith('list:') || kind === '@CatalogForm') wrapper.classList.add('collection-field');
    const optionalScope = collection === 'bindings' && kind === 'optional:string' &&
      ['categoryId', 'entityId', 'scenarioId'].includes(key);
    const optionalList = kind.startsWith('optional:list:');
    if (optionalScope) kind = 'string';
    if (optionalList) { kind = kind.slice(9); wrapper.classList.add('collection-field'); }
    if (kind.startsWith('optional:')) {
      const requiredKind = kind.slice(9);
      const toggle = element('input'); toggle.type = 'checkbox'; toggle.setAttribute('aria-label', name(key)); toggle.checked = get() !== undefined; toggle.disabled = disabled;
      toggle.addEventListener('change', () => { set(toggle.checked ? initial(requiredKind) : undefined); commit(true); }); wrapper.append(toggle);
      if (get() === undefined) return; kind = requiredKind;
    }
    if (collection === 'bindings' && key === 'role' && path === 'bindings/role' && selected && 'blockId' in selected) {
      const input = element('select'); input.setAttribute('aria-label', name(key)); input.disabled = disabled;
      const allowed = draft.blocks.find(block => block.id === selected.blockId && block.revision === selected.blockRevision)?.roles ?? [];
      for (const [role, caption] of [['client', optionName('client')], ['master', optionName('master')], ['both', bothLabel]]) {
        const option = element('option', caption); option.value = role!;
        if (role === 'both' ? allowed.length !== 2 : !allowed.some(value => value === role)) continue;
        if (role === 'both' && !paired && draft.bindings.some(other => other.role !== selected.role && sameBinding(selected, other))) option.disabled = true;
        input.append(option);
      }
      input.value = paired ? 'both' : selected.role;
      input.onchange = () => {
        const bindings = value.bindings as CatalogRevision['bindings'][number][];
        if (input.value === 'both') {
          if (!paired && !bindings.some(other => other.role !== selected.role && sameBinding(selected, other))) bindings.push({ ...selected, id: crypto.randomUUID(), role: selected.role === 'client' ? 'master' : 'client' });
        } else {
          if (paired) bindings.splice(bindings.findIndex(binding => binding.id === paired.id), 1);
          set(input.value);
        }
        commit(true);
      };
      wrapper.append(input); return;
    }
    if (key === 'roles' && kind === 'list:enum:client|master') {
      for (const role of ['client', 'master']) {
        const caption = element('label', optionName(role)), toggle = element('input');
        toggle.type = 'checkbox'; toggle.checked = (get() as string[]).includes(role); toggle.disabled = disabled || toggle.checked && (get() as string[]).length === 1;
        toggle.addEventListener('change', () => {
          const roles = new Set(get() as string[]);
          if (toggle.checked) roles.add(role); else {
            if (roles.size === 1) { toggle.checked = true; return; }
            const bindings = value.bindings as CatalogRevision['bindings'][number][];
            const removed = bindings.filter(binding => selected && binding.blockId === selected.id && 'revision' in selected && binding.blockRevision === selected.revision && binding.role === role);
            if (removed.some(binding => !bindings.some(other => other.role !== binding.role && sameBinding(binding, other))) &&
                !document.defaultView!.confirm(t('removeRoleRules'))) { toggle.checked = true; return; }
            for (const binding of removed) bindings.splice(bindings.findIndex(other => other.id === binding.id), 1);
            roles.delete(role);
          }
          set([...roles]); commit(true);
        }); caption.prepend(toggle); wrapper.append(caption);
      }
      return;
    }
    const tableMatch = path.match(/\/tables\/(\d+)\/columns(?:\/|$)/);
    const allQuestions = selected && 'form' in selected
      ? tableMatch ? selected.form.tables[Number(tableMatch[1])]?.columns ?? [] : selected.form.questions
      : [];
    const dependentMatch = path.match(/\/(?:questions|columns)\/(\d+)\/when(?:\/|$)/);
    const questions = dependentMatch ? allQuestions.slice(0, Number(dependentMatch[1])) : allQuestions;
    const routeMatch = path.match(/\/routes\/(\d+)\/target\//);
    const sourceForm = selected && 'form' in selected ? selected.form : undefined;
    const scope = routeMatch ? sourceForm?.routes[Number(routeMatch[1])]?.target
      : 'blockId' in item ? item : undefined;
    const scopedCategory = scope && 'categoryId' in scope && typeof scope.categoryId === 'string' ? scope.categoryId : undefined;
    const scopedEntity = scope && 'entityId' in scope && typeof scope.entityId === 'string' ? scope.entityId : path.includes('/scenarioIds/') && collection === 'entities' ? selected?.id : undefined;
    const referenceOptions = key === 'blockId' ? draft.blocks.filter(block => block.enabled && selected && 'role' in selected && block.roles.includes(selected.role) && (!paired || block.roles.includes(paired.role))).map(item => ({ id: item.id, text: label(item.textId) }))
      : key === 'questionId' && sourceForm ? questions.map(item => ({ id: item.id, text: label(item.textId) }))
      : (key === 'categoryId' || path.includes('/linkedCategories/')) ? draft.categories.map(item => ({ id: item.id, text: label(item.title) }))
      : key === 'entityId' ? draft.entities.filter(entity => !scopedCategory || entity.categoryId === scopedCategory).map(item => ({ id: item.id, text: label(item.title) }))
      : (key === 'scenarioId' || path.includes('/scenarioIds/')) ? draft.scenarios.filter(scenario => (!scopedEntity || scenario.entityId === scopedEntity) && (!scopedCategory || draft.entities.some(entity => entity.id === scenario.entityId && entity.categoryId === scopedCategory))).map(item => ({ id: item.id, text: label(item.title) }))
      : ['title', 'description', 'textId'].includes(key) ? draft.texts.map(item => ({ id: item.id, text: item.editions[language]?.text || unnamed }))
      : undefined;
    if (referenceOptions && kind === 'string') {
      const controls: HTMLElement = wrapper;
      if (['title', 'description', 'textId'].includes(key)) {
        const id = String(get() ?? '');
        const editText = element('button', label(id));
        textRefreshers.push(() => { editText.textContent = label(id); });
        editText.type = 'button'; editText.className = 'text-reference';
        editText.disabled = disabled || !draft.texts.some(text => text.id === id);
        editText.onclick = () => { selection.focusTextId = id; change(draft, true); };
        wrapper.append(editText);
        return;
      }
      const input = element('select'); input.setAttribute('aria-label', name(key)); input.disabled = disabled;
      const empty = element('option', optionalScope ? t('unrestricted') : '…'); empty.value = ''; input.append(empty);
      for (const entry of referenceOptions) { const option = element('option', entry.text); option.value = entry.id; input.append(option); }
      if (typeof get() === 'string' && get() && !referenceOptions.some(entry => entry.id === get())) { const option = element('option', t('invalidInput')); option.value = String(get()); input.append(option); }
      input.value = String(get() ?? '');
      input.addEventListener('change', () => {
        if (collection === 'scenarios' && key === 'entityId' && path === 'scenarios/entityId') {
          const previous = draft.entities.find(entity => entity.id === item.entityId);
          const next = draft.entities.find(entity => entity.id === input.value);
          if (next && previous?.id !== next.id) {
            if (previous) (previous as {scenarioIds: readonly string[]}).scenarioIds = previous.scenarioIds.filter(id => id !== selected?.id);
            if (!next.scenarioIds.includes(String(item.id))) (next.scenarioIds as string[]).push(String(item.id));
          }
        }
        if (key === 'questionId' && input.value !== get()) {
          const conditionPath = path.slice(0, path.lastIndexOf('/'));
          const condition = conditionRecords.get(conditionPath);
          if (condition) condition.equals = '';
        }
        set(optionalScope && input.value === '' ? undefined : input.value);
        if (collection === 'entities' && key === 'categoryId' && path === 'entities/categoryId' && selection.category && input.value) {
          selection.category = input.value; selection.id = selected?.id;
        }
        if (collection === 'scenarios' && key === 'entityId' && path === 'scenarios/entityId' && selection.entity && input.value) {
          selection.entity = input.value; selection.id = selected?.id;
          selection.category = draft.entities.find(entity => entity.id === input.value)?.categoryId;
        }
        if (collection === 'bindings' && key === 'blockId') {
          const block = draft.blocks.find(block => block.id === input.value);
          if (block) { item.blockRevision = block.revision; if (paired) (paired as {blockRevision: number}).blockRevision = block.revision; }
        }
        commit(true);
      }); controls.append(input); return;
    }
    if (kind === 'scalar') {
      const scalarType = element('select'); scalarType.setAttribute('aria-label', t('fieldType')); scalarType.disabled = disabled;
      for (const type of ['string', 'boolean', 'number']) { const option = element('option', optionName(type)); option.value = type; scalarType.append(option); }
      scalarType.value = typeof get(); scalarType.addEventListener('change', () => { set(initial(scalarType.value)); commit(true); }); wrapper.append(scalarType); kind = typeof get();
    }
    if (kind.startsWith('@')) {
      if (kind === '@CatalogCondition') conditionRecords.set(path, get() as Record<string, unknown>);
      for (const [property, type] of Object.entries(modelFields[kind.slice(1) as keyof typeof modelFields])) {
        if (['editions', 'approvedBy'].includes(property)) continue;
        if (property === 'choices' && kind === '@CatalogQuestion' && (get() as Record<string, unknown>).kind !== 'choice') continue;
        const technical = ['id', 'revision', 'blockRevision', 'meaning', 'action', 'scenarioIds'].includes(property);
        if (technical) continue;
        let targetWrapper: HTMLElement = wrapper;
        if (kind === '@CatalogForm' && type.startsWith('list:')) {
          const section = element('details'); section.className = 'form-section';
          const list = (get() as Record<string, unknown>)[property];
          section.append(element('summary', `${name(property)} (${Array.isArray(list) ? list.length : 0})`));
          const sectionPath = `${path}/sections/${property}`;
          disclosure(section, sectionPath);
          wrapper.append(section); targetWrapper = section;
        }
        if (kind === '@CatalogCondition' && property === 'equals') {
          const condition = get() as Record<string, unknown>;
          const question = questions.find(item => item.id === condition.questionId);
          if (question?.kind === 'choice' && question.choices?.length) {
            const group = element('fieldset'); group.append(element('legend', name(property)));
            const select = element('select'); select.setAttribute('aria-label', name(property)); select.disabled = disabled;
            const blank = element('option', '…'); blank.value = ''; select.append(blank);
            for (const choice of question.choices) { const option = element('option', label(choice.textId)); option.value = choice.id; select.append(option); }
            select.value = String(condition.equals ?? '');
            select.addEventListener('change', () => { condition.equals = select.value; commit(); });
            group.append(select); targetWrapper.append(group); continue;
          }
          if (question?.kind === 'boolean') {
            const group = element('fieldset'); group.append(element('legend', name(property)));
            const select = element('select'); select.setAttribute('aria-label', name(property)); select.disabled = disabled;
            for (const [answer, caption] of [['', '…'], ['true', t('yes')], ['false', t('no')]] as const) {
              const option = element('option', caption); option.value = answer; select.append(option);
            }
            select.value = typeof condition.equals === 'boolean' ? String(condition.equals) : '';
            select.addEventListener('change', () => { condition.equals = select.value === '' ? '' : select.value === 'true'; commit(); });
            group.append(select); targetWrapper.append(group); continue;
          }
          if (question && ['integer', 'text'].includes(question.kind)) {
            const answerType = question.kind === 'integer' ? 'number' : question.kind === 'text' ? 'string' : 'boolean';
            field(targetWrapper, property, answerType, () => condition.equals, next => { condition.equals = next; }, `${path}/${property}`, get() as Record<string, unknown>);
            continue;
          }
        }
        field(targetWrapper, property, type, () => (get() as Record<string, unknown>)[property], next => { const target = get() as Record<string, unknown>; if (next === undefined) delete target[property]; else target[property] = next;
          if (paired && kind === '@CatalogBinding' && property !== 'role') {
            const counterpart = paired as unknown as Record<string, unknown>;
            if (next === undefined) delete counterpart[property]; else counterpart[property] = next;
            if (property === 'blockId') counterpart.blockRevision = target.blockRevision;
          }
        }, `${path}/${property}`, get() as Record<string, unknown>);
      }
    } else if (kind.startsWith('list:')) {
      const list = (get() ?? []) as unknown[];
      list.forEach((entry, position) => {
        const row = element('details'); row.className = 'collection-item';
        const record = entry && typeof entry === 'object' ? entry as Record<string, unknown> : undefined;
        const title = () => record && typeof record.textId === 'string' ? label(record.textId)
          : record && typeof record.questionId === 'string' && selected && 'form' in selected
            ? label(questions.find(question => question.id === record.questionId)?.textId ?? record.questionId)
          : typeof entry === 'string' && key === 'scenarioIds' ? label(draft.scenarios.find(scenario => scenario.id === entry)?.title ?? entry)
          : typeof entry === 'string' && key === 'linkedCategories' ? label(draft.categories.find(category => category.id === entry)?.title ?? entry)
          : typeof entry === 'string' ? optionName(entry) : String(position + 1);
        const summary = element('summary');
        const updateSummary = () => { summary.textContent = title() + (record && typeof record.kind === 'string' ? ` · ${optionName(record.kind)}${record.required === true ? ` · ${t('requiredField')}` : ''}` : record && typeof record.minimum === 'number' ? ` · ${t('minimum')} ${record.minimum}${typeof record.maximum === 'number' ? ` / ${t('maximum')} ${record.maximum}` : ''}` : record && 'equals' in record ? ` = ${typeof record.equals === 'boolean' ? t(record.equals ? 'yes' : 'no') : String(record.equals)}` : ''); };
        summaries.push(updateSummary); textRefreshers.push(updateSummary); updateSummary();
        row.append(summary); wrapper.append(row);
        const rowPath = `${path}/${position}`;
        disclosure(row, rowPath);
        if (record && typeof record.textId === 'string') row.dataset.textId = record.textId;
        field(row, String(position + 1), kind.slice(5), () => list[position], next => { list[position] = next; }, rowPath);
        const remove = element('button', `${t('remove')} ${position + 1}`); remove.type = 'button'; remove.disabled = disabled;
        const dependent = record && typeof record.id === 'string' && sourceForm &&
          (key === 'questions' || key === 'columns') &&
          (key === 'columns' ? allQuestions : [...sourceForm.questions, ...sourceForm.photos, ...sourceForm.routes, ...sourceForm.stops])
            .some(candidate => candidate.when?.some(condition => condition.questionId === record.id));
        if (dependent) { remove.disabled = true; remove.title = t('linkedItemsFirst'); row.append(element('p', t('linkedItemsFirst'))); }
        remove.addEventListener('click', () => {
          if (dependent) return;
          list.splice(position, 1);
          if (optionalList) set(list.length ? list : undefined);
          for (const previous of selection.opened ?? []) if (previous.startsWith(`${path}/`)) selection.opened?.delete(previous);
          commit(true);
        }); row.append(remove);
      });
      const add = element('button', t('add')); add.type = 'button'; add.disabled = disabled;
      add.addEventListener('click', () => { list.push(initial(kind.slice(5))); if (optionalList) set(list); openDisclosure(`${path}/${list.length - 1}`); commit(true); }); wrapper.append(add);
    } else if (kind.startsWith('map:')) {
      for (const locale of languages) field(wrapper, languageName(locale), kind.slice(4), () => (get() as Record<string, unknown>)[locale] ?? initial(kind.slice(4)), next => { (get() as Record<string, unknown>)[locale] = next; });
    } else {
      const input = kind.startsWith('enum:') ? element('select') : kind === 'string' || kind === 'scalar' ? element('textarea') : element('input');
      if (input.tagName === 'SELECT') for (const choice of kind.slice(5).split('|')) { const option = element('option', optionName(choice)); option.value = choice; input.append(option); }
      if (input instanceof document.defaultView!.HTMLInputElement) { input.type = kind === 'boolean' ? 'checkbox' : kind === 'number' ? 'number' : 'text'; if (kind === 'boolean') input.checked = get() === true; }
      input.setAttribute('aria-label', name(key)); input.value = get() == null ? '' : String(get()); input.disabled = disabled || collection === 'blocks' && key === 'enabled' && referenced;
      if (kind === 'number' && input instanceof document.defaultView!.HTMLInputElement) {
        input.min = key === 'equals' ? '1' : '0'; input.step = '1'; input.required = true;
        const error = element('p', t('invalidInput')); error.className = 'numeric-error'; error.setAttribute('role', 'alert');
        const validate = () => {
          const n = input.valueAsNumber;
          const valid = Number.isSafeInteger(n) && n >= Number(input.min) &&
            (!owner || (key !== 'minimum' || owner.maximum === undefined || n <= Number(owner.maximum)) && (key !== 'maximum' || n >= Number(owner.minimum)) &&
              (key !== 'minimumRows' || n <= Number(owner.initialRows)) && (key !== 'initialRows' || n >= Number(owner.minimumRows) && (owner.fixedRows === undefined || n === owner.fixedRows)) &&
              (key !== 'fixedRows' || n === owner.initialRows));
          input.setAttribute('aria-invalid', String(!valid)); error.hidden = valid;
        };
        numericChecks.push(validate); validate(); wrapper.append(input, error);
        input.addEventListener('input', () => { set(input.valueAsNumber); numericChecks.forEach(check => check()); summaries.forEach(update => update()); commit(); });
        return;
      }
      input.addEventListener('input', () => { set(kind === 'boolean' ? (input as HTMLInputElement).checked : kind === 'number' ? Number(input.value) : kind.endsWith('?') && !input.value ? null : input.value); commit(key === 'kind'); }); wrapper.append(input);
    }
  }
  field(parent, collection, `@${schemas[collection]}`, () => item, () => {});
  return draft;
}
