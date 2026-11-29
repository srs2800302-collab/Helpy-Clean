import { isLanguage, isModel, languageName, languages, text, uiText, type CatalogRevision, type Language, type UiKey } from '@helpy/contracts';
import type { LanguageSettings } from '../application/language-settings.ts';
import { validDraft, type CatalogWorkspace } from '../application/catalog-workspace.ts';
import { mountCatalogEditor, type EditorSelection } from './catalog-editor.ts';
import { FlutterPreview } from './flutter-preview.ts';

export function mountAdmin(root: HTMLElement, settings: LanguageSettings, workspace?: CatalogWorkspace): () => void {
  const document = root.ownerDocument;
  const main = document.createElement('main');
  const brand = document.createElement('p');
  brand.className = 'brand';
  brand.textContent = 'Helpy';
  const title = document.createElement('h1');
  const description = document.createElement('p');
  description.className = 'description';
  const select = document.createElement('select');
  select.id = 'interface-language';
  for (const language of languages) {
    const option = document.createElement('option');
    option.value = language;
    option.lang = language;
    option.textContent = languageName(language);
    select.append(option);
  }
  const warning = document.createElement('p');
  warning.setAttribute('role', 'status');
  const picker = document.createElement('details'); picker.className = 'language-picker';
  const globe = document.createElement('summary');
  globe.innerHTML = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="12" cy="12" r="10"/><ellipse cx="12" cy="12" rx="4" ry="10"/><path d="M2 12h20M4 6h16M4 18h16"/></svg>';
  select.size = 3;
  picker.append(globe, select);
  select.setAttribute('aria-label', text(settings.language, 'language'));
  globe.id = 'interface-language-label';
  const content = document.createElement('section');
  main.append(brand, picker, title, description, warning, content);
  const previewHost = document.createElement('section'); previewHost.className = 'flutter-preview'; previewHost.hidden = true; main.append(previewHost);
  const previewControls = document.createElement('span');
  previewControls.className = 'preview-controls'; previewControls.hidden = true;
  const preview: FlutterPreview | null = workspace ? new FlutterPreview(previewHost, workspace, previewControls, () => {
    const control = content.querySelector<HTMLButtonElement>('[data-action="preview"]');
    if (control) control.textContent = uiText(settings.language, preview?.visible ? 'closePreview' : 'preview');
  }) : null;
  const editorSelection: EditorSelection = {};
  let textSelection = '';
  root.replaceChildren(main);

  function render(): void {
    const language = settings.language;
    document.documentElement.lang = language;
    document.title = text(language, 'adminTitle');
    title.textContent = workspace ? uiText(language, 'catalogTitle') : text(language, 'foundation');
    description.textContent = workspace ? text(language, 'adminTitle') : text(language, 'description');
    brand.textContent = workspace ? text(language, 'adminTitle') : 'Helpy';
    description.hidden = Boolean(workspace);
    select.setAttribute('aria-label', text(language, 'language'));
    select.value = language;
    globe.setAttribute('aria-label', text(language, 'language'));
    warning.textContent = settings.storageUnavailable ? text(language, 'preferenceUnavailable') : ''; warning.hidden = !settings.storageUnavailable;
  }
  function change(): void {
    if (isLanguage(select.value)) {
      settings.select(select.value);
      invalidateTranslation();
      render();
      preview?.setLanguage(settings.language);
      picker.open = false;
      renderWorkspace();
    }
  }
  select.addEventListener('change', change);
  select.addEventListener('click', () => { picker.open = false; });
  picker.addEventListener('keydown', event => { if (event.key === 'Escape') { picker.open = false; globe.focus(); } });
  const closeLanguageOutside = (event: MouseEvent) => { if (event.target instanceof document.defaultView!.Node && !picker.contains(event.target)) picker.open = false; };
  document.addEventListener('click', closeLanguageOutside);
  let selected: CatalogRevision | null = null;
  let structuredDraft: CatalogRevision | null = null;
  let editor = '';
  let dirty = false;
  let generation = 0;
  let translationOriginal = '', sourceLocale: Language = languages[0], targetLocale: Language = languages[1], translationSuggestion = '', translationFailed = false;
  let translating = false, translationFlight = 0;
  let refreshTranslationUi: (() => void) | null = null;
  let refreshEditorLabels: (() => void) | null = null;
  let suggestionTarget: { textId: string; locale: Language; fingerprint: string } | null = null;
  function invalidateTranslation(): void { generation++; translationSuggestion = ''; translationFailed = false; suggestionTarget = null; }
  function clearEditorContext(): void {
    translationOriginal = '';
    delete editorSelection.category; delete editorSelection.entity; delete editorSelection.scenario; delete editorSelection.collection;
    delete editorSelection.id; delete editorSelection.textIds; delete editorSelection.opened; delete editorSelection.focusTextId; delete editorSelection.textLabels;
    textSelection = '';
  }
  function resetSelection(next: CatalogRevision | null): void {
    if (selected) workspace?.discardCandidate(selected);
    invalidateTranslation();
    selected = next; structuredDraft = null; clearEditorContext();
    editor = next ? JSON.stringify(next, null, 2) : ''; dirty = false;
    preview?.close();
    renderWorkspace();
  }
  function normalizeApprovals(value: CatalogRevision): void {
    const baseline = selected;
    for (const item of value.texts) {
      const previous = baseline?.texts.find(text => text.id === item.id);
      const changed = !previous || item.meaning !== previous.meaning ||
        Object.keys({ ...previous.editions, ...item.editions }).some(locale => item.editions[locale]?.text !== previous.editions[locale]?.text);
      for (const [locale, edition] of Object.entries(item.editions)) {
        (item.editions as Record<string, typeof edition>)[locale] = {
          ...edition, approvedBy: changed ? null : previous?.editions[locale]?.approvedBy ?? null,
        };
      }
    }
  }
  function updateDraftActions(value: CatalogRevision): void {
    const valid = validDraft(value);
    for (const control of content.querySelectorAll<HTMLButtonElement>('[data-action="saveDraft"], [data-action="preview"]')) {
      control.disabled = control.dataset.action === 'preview' && preview?.visible ? false : !valid || workspace!.busy || workspace!.pending !== null || !selected || !workspace!.previewable(selected);
    }
    const error = content.querySelector<HTMLElement>('[data-draft-validation]');
    if (error) error.hidden = valid;
  }
  function edited(): void {
    dirty = true;
    if (structuredDraft) updateDraftActions(structuredDraft);
    const status = content.querySelector('[role="status"]'); if (status) status.textContent = '';
    try { const value: unknown = JSON.parse(editor); if (validDraft(value)) preview?.update(value, true); else preview?.close(); } catch { preview?.close(); }
    for (const control of content.querySelectorAll<HTMLButtonElement>('[data-action="approveText"], [data-action="approveSet"], [data-action="publish"], [data-action="createDraft"], [data-draft-select]')) control.disabled = true;
    const heading = content.querySelector('[data-editor-heading]');
    if (heading && selected) heading.textContent = `${uiText(settings.language, 'draft')} · ${uiText(settings.language, 'version')} ${selected.version} · ${uiText(settings.language, 'sequence')} ${selected.sequence} · ${uiText(settings.language, 'unsaved')}`;
    if (heading && !content.querySelector('[data-action="reloadServer"]') && workspace?.drafts.some(draft => draft.id === selected?.id && draft.version === selected?.version)) {
      const cancel = document.createElement('button'); cancel.type = 'button';
      const latest = workspace?.drafts.find(draft => draft.id === selected?.id && draft.version === selected?.version);
      cancel.dataset.action = latest ? 'reloadServer' : 'cancel';
      cancel.textContent = uiText(settings.language, latest ? 'reloadServer' : 'cancel');
      cancel.onclick = () => { if (document.defaultView!.confirm(uiText(settings.language, 'confirmReload'))) resetSelection(latest ?? null); };
      heading.before(cancel);
    }
    if (structuredDraft) for (const marker of content.querySelectorAll<HTMLElement>('[data-approval-locale]')) {
      const item = structuredDraft.texts.find(text => text.id === textSelection);
      marker.textContent = uiText(settings.language, item?.editions[marker.dataset.approvalLocale!]?.approvedBy ? 'approved' : 'notApproved');
    }
  }
  function renderWorkspace(): void {
    const panelScroll = [...content.querySelectorAll<HTMLElement>('.context-texts, .catalog-editor, .object-list')].map(node => node.scrollTop);
    const scroll = document.scrollingElement;
    const top = scroll?.scrollTop ?? 0;
    const active = document.activeElement;
    const field = active instanceof document.defaultView!.HTMLTextAreaElement && content.contains(active) ? active : null;
    const activeText = textSelection, activeDraft = selected?.id, activeVersion = selected?.version;
    const editorLang = field?.lang, translationField = field?.closest('.translation-assistant') !== null && field?.closest('.translation-assistant') !== undefined;
    const selectionRange = field ? [field.selectionStart, field.selectionEnd] as const : null;
    try { drawWorkspace(); } finally {
      [...content.querySelectorAll<HTMLElement>('.context-texts, .catalog-editor, .object-list')].forEach((node, i) => { node.scrollTop = panelScroll[i] ?? 0; });
      if (field && selectionRange && textSelection === activeText && selected?.id === activeDraft && selected?.version === activeVersion) {
        const next = translationField ? content.querySelector<HTMLTextAreaElement>('.translation-assistant textarea') : editorLang ? [...content.querySelectorAll<HTMLTextAreaElement>('textarea[lang]')].find(node => node.lang === editorLang) : undefined;
        if (next && !next.disabled && next.value === field.value) { next.focus({ preventScroll: true }); next.setSelectionRange(...selectionRange); }
      }
      if (scroll) scroll.scrollTop = top;
    }
  }
  function drawWorkspace(): void {
    if (!workspace) return;
    const language = settings.language, t = (key: UiKey) => uiText(language, key);
    const translationWasOpen = content.querySelector<HTMLDetailsElement>('.translation-disclosure')?.open ?? false;
    refreshTranslationUi = null; refreshEditorLabels = null;
    content.replaceChildren();
    const element = <K extends keyof HTMLElementTagNameMap>(name: K, label?: string): HTMLElementTagNameMap[K] => {
      const value = document.createElement(name); if (label) value.textContent = label; return value;
    };
    const button = (key: UiKey, action: () => void, parent: HTMLElement = content) => {
      const control = element('button', t(key)); control.type = 'button';
      control.disabled = key !== 'disconnect' && (workspace.busy || workspace.pending !== null && key !== 'retry') || dirty && ['approveText', 'approveSet', 'publish', 'createDraft'].includes(key);
      control.dataset.action = key;
      control.addEventListener('click', action); parent.append(control); return control;
    };
    const status = element('p', workspace.loading ? t('loading') : workspace.status ? t(workspace.status === 'saved' ? workspace.success ?? 'saved' : workspace.status) : '');
    status.setAttribute('role', 'status'); status.className = 'operation-status';
    status.dataset.state = workspace.status === 'saved' ? 'success' : workspace.status ? 'error' : 'neutral';
    const header = element('section'); header.className = 'workspace-header'; content.append(header);
    if (!workspace.connected) {
      const form = element('form'), token = element('input'), tokenLabel = element('label', t('sessionToken'));
      token.type = 'password'; token.autocomplete = 'off'; token.id = 'session-token'; tokenLabel.htmlFor = token.id;
      const connect = element('button', t('connect')); connect.type = 'submit';
      const toggle = element('button', t('showToken')); toggle.type = 'button';
      toggle.setAttribute('aria-pressed', 'false');
      toggle.onclick = () => { const show = token.type === 'password'; token.type = show ? 'text' : 'password'; toggle.textContent = t(show ? 'hideToken' : 'showToken'); toggle.setAttribute('aria-pressed', String(show)); };
      form.append(tokenLabel, token, toggle, connect); form.addEventListener('submit', event => { event.preventDefault(); generation++; selected = null; editor = ''; void workspace.connect(token.value); token.value = ''; });
      content.append(status, form); return;
    }
    button('disconnect', () => { if (dirty && !document.defaultView!.confirm(t('confirmSignOut'))) return; generation++; selected = null; editor = ''; workspace.disconnect(); }, header);
    button('refresh', () => { void workspace.refresh(); }, header);
    if (workspace.pending) button('retry', () => { void workspace.retry(); }, header);
    const published = element('p', `${t('published')} · ${workspace.current ? `${t('version')} ${workspace.current.version}` : t('noConfiguration')}`); content.append(published);

    if (workspace.current && !selected) {
      const overview = element('details'); overview.className = 'published-overview';
      overview.append(element('summary', `${t('categories')} (${workspace.current.categories.length})`));
      const list = element('ul');
      for (const category of workspace.current.categories) list.append(element('li', workspace.current.texts.find(text => text.id === category.title)?.editions[language]?.text ?? t('invalidInput')));
      overview.append(list); content.append(overview);
    }
    if (selected) content.append(element('p', t('finishDraft')));
    else button('createDraft', () => { if (dirty) return; invalidateTranslation(); selected = workspace.candidate(); clearEditorContext(); editor = JSON.stringify(selected, null, 2); dirty = true; renderWorkspace(); });
    if (workspace.drafts.length && !selected) content.append(element('h2', t('draft')));
    for (const draft of workspace.drafts) {
      const open = element('button', `${t('version')} ${draft.version} / ${draft.sequence}`); open.type = 'button';
      open.dataset.draftSelect = ''; open.disabled = workspace.busy || workspace.pending !== null || dirty;
      open.addEventListener('click', () => { if (dirty) return; invalidateTranslation(); selected = draft; clearEditorContext(); editor = JSON.stringify(draft, null, 2); dirty = false; renderWorkspace(); }); header.append(open);
    }
    header.append(status);
    if (!selected) return;
    const latest = workspace.drafts.find(draft => draft.id === selected!.id && draft.version === selected!.version);
    if (!dirty && !latest && !workspace.previewable(selected)) { selected = null; editor = ''; preview?.close(); return; }
    if (!dirty && (latest && latest.sequence !== selected.sequence || workspace.status === 'conflict')) {
      invalidateTranslation();
      selected = latest ?? null; editor = selected ? JSON.stringify(selected, null, 2) : ''; dirty = false; if (!selected) { preview?.close(); return; }
    }
    const eligible = workspace.previewable(selected);
    if (dirty && (!eligible || workspace.status === 'conflict')) {
      content.append(element('p', t('conflict')));
    }
    const toolbar = element('section'); toolbar.className = 'draft-toolbar'; content.append(toolbar);
    if (dirty && latest) button('reloadServer', () => { if (document.defaultView!.confirm(t('confirmReload'))) resetSelection(latest); }, toolbar);
    button('cancel', () => { if (!dirty || document.defaultView!.confirm(t('confirmDiscard'))) resetSelection(null); }, toolbar);
    const heading = element('h2', `${t('draft')} · ${t('version')} ${selected.version} · ${t('sequence')} ${selected.sequence} · ${t(dirty ? 'unsaved' : 'saved')}`); heading.dataset.editorHeading = ''; toolbar.prepend(heading);
    const save = button('saveDraft', () => { try { const value: unknown = JSON.parse(editor); if (validDraft(value)) void workspace.save(value, selected!); } catch { workspace.status = 'invalidInput'; renderWorkspace(); } }, toolbar); save.disabled ||= !eligible;
    let editable = selected;
    let validEditor = false;
    if (structuredDraft && JSON.stringify(structuredDraft, null, 2) === editor) { editable = structuredDraft; validEditor = true; }
    else try { const parsed: unknown = JSON.parse(editor); if (isModel(parsed, 'CatalogRevision')) { editable = parsed; validEditor = true; } } catch { /* Invalid typed state is rejected before preview or save. */ }
    if (!validEditor || editable.id !== selected.id || editable.version !== selected.version || editable.sequence !== selected.sequence || editable.status !== 'draft') { content.append(element('p', t('invalidInput'))); preview?.close(); return; }
    const previewButton = button('preview', () => { if (preview?.visible) preview.close(true); else if (validDraft(editable)) void preview?.open(editable, dirty, language); }, toolbar);
    previewButton.textContent = t(preview?.visible ? 'closePreview' : 'preview');
    previewButton.disabled ||= !eligible;
    toolbar.append(previewControls);
    const draftError = element('p', t('invalidInput')); draftError.dataset.draftValidation = ''; draftError.setAttribute('role', 'alert'); toolbar.append(draftError);
    updateDraftActions(editable);
    if (validDraft(editable)) preview?.update(editable, dirty); else preview?.close();
    const editorLayout = element('div'); editorLayout.className = 'editor-layout'; content.append(editorLayout);
    const structured = element('section'); structured.className = 'catalog-editor'; editorLayout.append(structured);
    const textPanel = element('section'); textPanel.className = 'context-texts'; editorLayout.append(textPanel);
    editable = mountCatalogEditor(structured, editable, language, editorSelection, workspace.busy || workspace.pending !== null, (value, redraw) => {
      normalizeApprovals(value);
      const serialized = JSON.stringify(value, null, 2);
      if (serialized !== editor) { invalidateTranslation(); refreshTranslationUi?.(); structuredDraft = editable = value; editor = serialized; edited(); }
      if (redraw) renderWorkspace();
    }, refresh => { refreshEditorLabels = refresh; });
    structuredDraft = editable;
    const textPicker = element('select'), textPickerLabel = element('label', t('text')); textPicker.disabled = workspace.busy || workspace.pending !== null;
    const contextualTexts = editable.texts.filter(item => editorSelection.textIds?.includes(item.id));
    for (const item of contextualTexts) { const option = element('option', [editorSelection.textLabels?.[item.id], item.editions[language]?.text].filter(Boolean).join(' — ') || t('text')); option.value = item.id; textPicker.append(option); }
    if (editorSelection.focusTextId && contextualTexts.some(item => item.id === editorSelection.focusTextId)) {
      if (textSelection !== editorSelection.focusTextId) { textSelection = editorSelection.focusTextId; invalidateTranslation(); translationOriginal = ''; }
      delete editorSelection.focusTextId;
    }
    if (!contextualTexts.some(item => item.id === textSelection)) { textSelection = contextualTexts[0]?.id ?? ''; invalidateTranslation(); translationOriginal = ''; }
    textPicker.value = textSelection; textPicker.addEventListener('change', () => { textSelection = textPicker.value; invalidateTranslation(); translationOriginal = ''; renderWorkspace(); }); textPickerLabel.append(textPicker); if (contextualTexts.length) textPanel.append(textPickerLabel);
    for (const item of editable.texts.filter(item => item.id === textSelection)) {
      const section = element('fieldset'); section.append(element('legend', editorSelection.textLabels?.[item.id] || t('text')));
      for (const locale of languages) {
        const edition = item.editions[locale], input = element('textarea'), label = element('label', languageName(locale));
        input.value = edition?.text ?? ''; input.lang = locale; input.rows = 2; const marker = element('span', edition?.approvedBy ? t('approved') : t('notApproved')); marker.dataset.approvalLocale = locale; label.append(input, marker); section.append(label);
        input.disabled = workspace.busy || workspace.pending !== null;
        input.addEventListener('input', () => {
          try { const text = editable.texts.find(text => text.id === item.id);
            if (text) { invalidateTranslation(); updateTranslationControls(); (text.editions as Record<string, unknown>)[locale] = { text: input.value, revision: text.revision, approvedBy: null }; normalizeApprovals(editable); structuredDraft = editable; editor = JSON.stringify(editable, null, 2); edited(); refreshEditorLabels?.(); for (const option of textPicker.options) { const entry = editable.texts.find(text => text.id === option.value); if (entry) option.textContent = [editorSelection.textLabels?.[entry.id], entry.editions[language]?.text].filter(Boolean).join(' — ') || t('text'); } }
          } catch { workspace.status = 'invalidInput'; }
        });
        if (latest) {
          const approve = button('approveText', () => { void workspace.execute({ type: 'approve_text', key: `${latest.id}:${latest.version}`, textId: item.id, locale, sequence: latest.sequence, revision: item.revision }); }, section);
          approve.disabled ||= !eligible || Boolean(edition?.approvedBy) || !edition?.text.trim() || edition?.revision !== item.revision;
        }
      }
      textPanel.append(section);
    }
    if (latest) {
      const confirmation = element('input'); confirmation.id = 'approval-confirmation'; confirmation.type = 'checkbox'; confirmation.disabled = workspace.busy || workspace.pending !== null;
      const label = element('label', t('confirmApproval')); label.prepend(confirmation); content.append(label);
      const ready = latest.texts.every(item => languages.every(locale => {
        const edition = item.editions[locale]; return Boolean(edition?.text.trim()) && edition?.revision === item.revision;
      }));
      const approved = ready && latest.texts.every(item => languages.every(locale => Boolean(item.editions[locale]?.approvedBy)));
      const blocked = !eligible || dirty || workspace.busy || workspace.pending !== null;
      confirmation.disabled ||= blocked || !ready || approved;
      const approveAll = button('approveSet', () => {
        if (!approveAll.disabled && confirmation.checked) void workspace.execute({ type: 'approve_content_set', key: `${latest.id}:${latest.version}`, sequence: latest.sequence,
          revisions: latest.texts.map(text => ({ textId: text.id, revision: text.revision })), confirmed: true });
      });
      const updateApproval = () => { approveAll.disabled = blocked || !ready || approved || !confirmation.checked; };
      confirmation.onchange = updateApproval; updateApproval();
      const publish = button('publish', () => {
        if (publish.disabled) return;
        const dialog = element('dialog'), message = element('p', t('confirmPublish').replace('{version}', String(latest.version)));
        dialog.append(message);
        const cancel = button('cancel', () => dialog.remove(), dialog); cancel.disabled = false;
        const accept = button('publish', () => {
          dialog.remove();
          if (!dirty && workspace.previewable(latest) && !workspace.busy && !workspace.pending) void workspace.execute({ type: 'publish_catalog', key: `${latest.id}:${latest.version}`, sequence: latest.sequence });
        }, dialog); accept.disabled = false;
        dialog.addEventListener('cancel', () => dialog.remove());
        content.append(dialog);
        if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.open = true;
        cancel.focus();
      });
      publish.disabled ||= blocked || !approved;
    }
    const translation = element('fieldset'); translation.className = 'translation-assistant';
    const original = element('textarea'), originalLabel = element('label', t('original')); originalLabel.append(original); translation.append(originalLabel);
    original.value = translationOriginal;
    const source = element('select'), target = element('select');
    for (const locale of languages) for (const control of [source, target]) { const option = element('option', languageName(locale)); option.value = locale; control.append(option); }
    source.value = sourceLocale; target.value = targetLocale;
    const preventSameLocale = () => {
      if (sourceLocale === targetLocale) { targetLocale = languages.find(locale => locale !== sourceLocale)!; target.value = targetLocale; }
      for (const option of target.options) option.disabled = option.value === sourceLocale;
    };
    preventSameLocale();
    const detectLocale = (value: string): Language | null => {
      const detected = [/[\u0e00-\u0e7f]/u.test(value) ? 'th' : null, /\p{Script=Cyrillic}/u.test(value) ? 'ru' : null, /\p{Script=Latin}/u.test(value) ? 'en' : null].filter(isLanguage);
      return detected.length === 1 ? detected[0]! : null;
    };
    original.oninput = () => {
      translationOriginal = original.value;
      const detected = detectLocale(original.value);
      if (detected) { sourceLocale = detected; source.value = detected; preventSameLocale(); }
      invalidateTranslation(); updateTranslationControls();
    };
    source.onchange = () => { if (isLanguage(source.value)) { sourceLocale = source.value; preventSameLocale(); invalidateTranslation(); updateTranslationControls(); } };
    target.onchange = () => { if (isLanguage(target.value)) { targetLocale = target.value; preventSameLocale(); invalidateTranslation(); updateTranslationControls(); } };
    const sourceLabel = element('label', t('sourceLanguage')), targetLabel = element('label', t('targetLanguage')); sourceLabel.append(source); targetLabel.append(target); translation.append(sourceLabel, targetLabel);
    const useSource = element('button', t('useSelectedText')); useSource.type = 'button'; useSource.disabled = workspace.busy || workspace.pending !== null;
    useSource.onclick = () => { translationOriginal = editable.texts.find(item => item.id === textSelection)?.editions[sourceLocale]?.text ?? ''; original.value = translationOriginal; invalidateTranslation(); updateTranslationControls(); };
    translation.append(useSource);
    const suggestion = element('p');
    const fingerprint = () => JSON.stringify(editable.texts.find(item => item.id === textSelection));
    const suggestionCurrent = () => Boolean(suggestionTarget && suggestionTarget.textId === textSelection && suggestionTarget.locale === targetLocale && suggestionTarget.fingerprint === fingerprint());
    const translate = button('translate', () => {
      if (translate.disabled) return;
      invalidateTranslation(); translating = true;
      const current = generation, flight = ++translationFlight, chosen = settings.language;
      const context = { textId: textSelection, locale: targetLocale, fingerprint: fingerprint() };
      updateTranslationControls();
      void workspace.api.translate(original.value.trim(), source.value, target.value).then(value => {
        if (generation === current && chosen === settings.language && workspace.connected && context.fingerprint === fingerprint()) {
          translationSuggestion = value; translationFailed = false; suggestionTarget = context;
        }
      }).catch(() => {
        if (generation === current && chosen === settings.language && workspace.connected) translationFailed = true;
      }).finally(() => {
        if (flight === translationFlight) { translating = false; refreshTranslationUi?.(); }
      });
    }, translation);
    const apply = button('applyTranslation', () => {
      if (apply.disabled || !suggestionCurrent()) return;
      const item = editable.texts.find(text => text.id === textSelection);
      if (!item || !translationSuggestion.trim()) return;
      const existing = item.editions[targetLocale]?.text ?? '';
      if (existing === translationSuggestion) return;
      if (existing.trim() && !document.defaultView!.confirm(t('confirmReplaceTranslation'))) return;
      (item.editions as Record<string, unknown>)[targetLocale] = { text: translationSuggestion, revision: item.revision, approvedBy: null };
      normalizeApprovals(editable); structuredDraft = editable; editor = JSON.stringify(editable, null, 2); invalidateTranslation(); edited(); renderWorkspace();
    }, translation);
    function updateTranslationControls(): void {
      translate.disabled = workspace!.busy || workspace!.pending !== null || translating || !original.value.trim() || sourceLocale === targetLocale;
      suggestion.textContent = translationFailed ? t('loadFailed') : translationSuggestion;
      apply.hidden = !translationSuggestion.trim() || !suggestionCurrent();
      apply.disabled = apply.hidden || translating || workspace!.busy || workspace!.pending !== null;
    }
    translation.append(element('p', t('candidate')), suggestion); refreshTranslationUi = updateTranslationControls; updateTranslationControls();
    if (contextualTexts.length) { const disclosure = element('details'); disclosure.className = 'translation-disclosure'; disclosure.append(element('summary', t('translationDraft')), translation); disclosure.open = translationWasOpen || Boolean(translationSuggestion || translationFailed); textPanel.append(disclosure); }
  }
  let wasBusy = workspace?.busy ?? false;
  const unsubscribe = workspace?.subscribe(() => {
    if (!workspace.connected && !workspace.busy) { generation++; selected = null; structuredDraft = null; editor = ''; dirty = false; translationOriginal = ''; invalidateTranslation(); translating = false; translationFlight++; }
    if (workspace.status === 'conflict' || workspace.status === 'accessDenied' || workspace.status === 'loadFailed') invalidateTranslation();
    if (wasBusy && !workspace.busy && workspace.status === 'saved' && selected) {
      const saved = workspace.drafts.find(draft => draft.id === selected!.id && draft.version === selected!.version);
      if (saved) { selected = saved; editor = JSON.stringify(saved, null, 2); dirty = false; invalidateTranslation(); }
    }
    wasBusy = workspace.busy;
    renderWorkspace();
  });
  render();
  renderWorkspace();
  return () => { generation++; selected = null; structuredDraft = null; editor = ''; translationOriginal = ''; translationSuggestion = ''; unsubscribe?.(); preview?.dispose(); select.removeEventListener('change', change); document.removeEventListener('click', closeLanguageOutside); root.replaceChildren(); };
}
