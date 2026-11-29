import { draftDisplayProjection, exactFields, uiText, type CatalogRevision, type Language } from '@helpy/contracts';
import type { CatalogWorkspace } from '../application/catalog-workspace.ts';

export class FlutterPreview {
  private readonly host: HTMLElement;
  private readonly workspace: CatalogWorkspace;
  private frame: HTMLIFrameElement | null = null;
  private snapshot: ReturnType<typeof draftDisplayProjection> | null = null;
  private source: { draft: CatalogRevision; dirty: boolean } | null = null;
  private epoch = 0;
  private serial = 0;
  private ready = false;
  private draftIncomplete = false;
  private warning: HTMLElement | null = null;
  private active = false;
  private opening = false;
  private clearing: number | null = null;
  private port: MessagePort | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private language: Language = 'en';
  private caption: HTMLElement | null = null;
  private unsubscribe: () => void;
  private readonly externalControls: HTMLElement | undefined;
  private readonly visibilityChanged: (() => void) | undefined;
  constructor(host: HTMLElement, workspace: CatalogWorkspace, externalControls?: HTMLElement, visibilityChanged?: () => void) {
    this.externalControls = externalControls; this.visibilityChanged = visibilityChanged;
    this.host = host; this.workspace = workspace;
    host.ownerDocument.defaultView!.addEventListener('message', this.receive);
    this.unsubscribe = workspace.subscribe(() => {
      if (!workspace.connected || ['accessDenied', 'loadFailed', 'conflict'].includes(workspace.status ?? '')) this.close();
      else queueMicrotask(() => {
        if (this.source && !workspace.loading && !workspace.busy && !workspace.previewable(this.source.draft)) this.fail(new Error(uiText(this.language, 'conflict')));
      });
    });
  }
  get visible(): boolean { return this.active; }
  private receive = (event: MessageEvent): void => {
    // The sandbox deliberately has an opaque origin and no storage or parent DOM access.
    if (!this.frame || event.source !== this.frame.contentWindow || event.origin !== 'null') return;
    if (!this.ready && exactFields(event.data, ['type']) && event.data.type === 'helpy.preview.ready') {
      this.ready = true;
      clearTimeout(this.timer);
      // Bind data to this document, not the persistent WindowProxy after navigation.
      const channel = new MessageChannel(); this.port = channel.port1;
      this.port.onmessage = message => {
        if (!exactFields(message.data, ['type', 'serial']) || message.data.serial !== this.serial) return;
        if (message.data.type === 'helpy.preview.cleared' && this.clearing === this.serial) { this.clearing = null; clearTimeout(this.timer); this.host.hidden = true; this.host.style.visibility = ''; this.host.dataset.ready = 'false'; if (this.caption) this.caption.textContent = ''; delete this.host.dataset.snapshot; delete this.host.dataset.unsaved; return; }
        if (message.data.type === 'helpy.preview.applied' && this.active && this.snapshot) { clearTimeout(this.timer); this.host.dataset.ready = 'true'; this.showDraftWarning(false); }
        if (message.data.type === 'helpy.preview.rejected') this.fail(new Error(uiText(this.language, 'invalidInput')));
      };
      this.port.onmessageerror = () => this.fail(new Error(uiText(this.language, 'invalidInput')));
      this.frame.contentWindow!.postMessage({ type: 'helpy.preview.channel' }, '*', [channel.port2]);
      this.send();
    }
  };
  private send(): void {
    if (!this.ready || !this.snapshot || !this.frame || !this.active || this.opening) return;
    this.serial++; this.host.dataset.ready = 'false';
    clearTimeout(this.timer); this.timer = setTimeout(() => this.fail(new Error('Snapshot acknowledgement timeout')), 10000);
    this.port!.postMessage({ type: 'helpy.preview.snapshot', serial: this.serial, catalog: this.snapshot });
  }
  update(draft: CatalogRevision, dirty: boolean): void {
    if (!this.active) return;
    if (!this.opening && !this.workspace.loading && !this.workspace.busy && !this.workspace.previewable(draft)) { this.fail(new Error(uiText(this.language, 'conflict'))); return; }
    this.source = { draft: structuredClone(draft), dirty };
    try { const next = draftDisplayProjection(draft); this.draftIncomplete = false; this.host.dataset.snapshot = `${next.key}/${next.sequence}`; this.host.dataset.unsaved = String(dirty); if (this.caption) this.caption.textContent = `${next.key} / ${uiText(this.language, 'sequence')} ${next.sequence} / ${uiText(this.language, dirty ? 'unsaved' : 'saved')}`; if (JSON.stringify(next) !== JSON.stringify(this.snapshot)) { this.snapshot = next; this.send(); } }
    catch (error) {
      if (!(error instanceof Error) || !error.message.startsWith('Missing translation: ')) { this.fail(error); return; }
      this.draftIncomplete = true;
      this.snapshot = null;
      this.serial++;
      if (this.ready) clearTimeout(this.timer);
      this.host.dataset.ready = 'false';
      delete this.host.dataset.snapshot;
      delete this.host.dataset.unsaved;
      if (this.caption) this.caption.textContent = '';
      this.showDraftWarning(true);
    }
  }
  private showDraftWarning(visible: boolean): void {
    if (!this.warning || !this.frame) return;
    this.warning.hidden = !visible;
    this.warning.textContent = uiText(this.language, 'previewDraftIncomplete');
    const viewport = this.frame.parentElement!;
    viewport.style.visibility = visible ? 'hidden' : '';
    viewport.inert = visible;
    if (visible) viewport.setAttribute('aria-hidden', 'true');
    else viewport.removeAttribute('aria-hidden');
  }
  setLanguage(language: Language): void {
    this.language = language;
    const sizes = (this.externalControls ?? this.host).querySelector('select');
    const sizeNames = { ru: ['Обычный', 'Компактный'], en: ['Standard', 'Compact'], th: ['ปกติ', 'กะทัดรัด'] } as const;
    if (sizes) {
      sizes.setAttribute('aria-label', uiText(language, 'size'));
      for (const [index, option] of Array.from(sizes.options).entries()) option.textContent = sizeNames[language][index] ?? '';
    }
    const close = (this.externalControls ?? this.host).querySelector('button');
    if (close) close.textContent = uiText(language, 'closePreview');
    if (this.frame) this.frame.title = uiText(language, 'preview');
    if (this.warning) this.warning.textContent = uiText(language, 'previewDraftIncomplete');
  }
  async open(draft: CatalogRevision, dirty: boolean, language: Language): Promise<void> {
    if (this.clearing !== null) this.close();
    this.setLanguage(language);
    const epoch = ++this.epoch;
    this.opening = true;
    this.active = true;
    this.visibilityChanged?.();
    this.update(draft, dirty);
    if (epoch !== this.epoch) return;
    await this.workspace.refresh();
    if (epoch !== this.epoch) return;
    if (!this.workspace.connected || this.workspace.status !== null) { this.close(); return; }
    if (this.workspace.loading) { this.fail(new Error(uiText(language, 'conflict'))); return; }
    if (!this.source || !this.workspace.previewable(this.source.draft)) { this.fail(new Error(uiText(language, 'conflict'))); return; }
    if (this.frame) { this.opening = false; this.host.hidden = false; if (this.externalControls) this.externalControls.hidden = false; this.visibilityChanged?.(); this.host.removeAttribute('aria-hidden'); this.send(); clearInterval(this.heartbeat); this.heartbeat = setInterval(() => { void this.workspace.refresh(true); }, 10000); return; }
    try {
      const controller = new AbortController();
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const expired = new Promise<never>((_, reject) => { timeout = setTimeout(() => { controller.abort(); reject(new Error('Preview manifest timeout')); }, 10000); });
      let response: Response, manifest: unknown;
      try { [response, manifest] = await Promise.race([expired, (async () => { const response = await fetch('/preview/manifest.json', { cache: 'no-store', credentials: 'omit', signal: controller.signal }); return [response, await response.json()] as const; })()]); }
      finally { clearTimeout(timeout); }
      if (!response.ok || !exactFields(manifest, ['version']) || typeof manifest.version !== 'string' || !/^[a-f0-9]{16}$/.test(manifest.version)) throw new Error('Invalid preview build');
      if (epoch !== this.epoch || !this.workspace.connected) return;
      if (!this.source || (!this.snapshot && !this.draftIncomplete) || !this.workspace.previewable(this.source.draft)) { this.fail(new Error(uiText(language, 'conflict'))); return; }
      const document = this.host.ownerDocument, frame = document.createElement('iframe');
      frame.title = uiText(language, 'preview'); frame.setAttribute('sandbox', 'allow-scripts'); frame.referrerPolicy = 'no-referrer';
      frame.src = `/preview/${manifest.version}/`; frame.width = '390'; frame.height = '844'; frame.style.width = '390px'; frame.style.boxSizing = 'content-box';
      this.frame = frame; this.opening = false; this.host.removeAttribute('aria-hidden'); this.host.replaceChildren();
      let loaded = false; frame.addEventListener('load', () => { if (loaded) this.close(); else loaded = true; });
      const viewport = document.createElement('div'); viewport.className = 'preview-viewport'; viewport.append(frame);
      const controls = document.createElement('div'); controls.className = 'preview-controls';
      const sizes = document.createElement('select'); sizes.setAttribute('aria-label', uiText(language, 'size'));
      const sizeNames = { ru: ['Обычный', 'Компактный'], en: ['Standard', 'Compact'], th: ['ปกติ', 'กะทัดรัด'] } as const;
      for (const [index, [width, height]] of [[390, 844], [320, 568]].entries()) { const option = document.createElement('option'); option.value = `${width}:${height}`; option.textContent = `${sizeNames[language][index]!}`; sizes.append(option); }
      sizes.onchange = () => { const [width, height] = sizes.value.split(':'); frame.width = width!; frame.height = height!; frame.style.width = width + 'px'; };
      controls.append(sizes);
      const close = document.createElement('button'); close.textContent = uiText(language, 'closePreview'); close.type = 'button'; close.onclick = () => this.close(true);
      this.caption = document.createElement('p');
      this.caption.hidden = true;
      if (this.externalControls) {
        this.externalControls.replaceChildren(sizes);
        this.externalControls.hidden = false;
        this.host.append(viewport);
      } else {
        controls.append(close); this.host.append(viewport, controls, this.caption);
      }
      this.warning = document.createElement('p'); this.warning.className = 'preview-draft-warning'; this.warning.setAttribute('role', 'status'); this.warning.hidden = true;
      this.host.prepend(this.warning);
      this.showDraftWarning(this.draftIncomplete);
      this.host.hidden = false; this.visibilityChanged?.(); this.setLanguage(this.language); this.update(this.source.draft, this.source.dirty);
      this.timer = setTimeout(() => this.fail(new Error('Flutter readiness timeout')), 30000);
      this.heartbeat = setInterval(() => { void this.workspace.refresh(true); }, 10000);
    } catch (error) { if (epoch === this.epoch) this.fail(error); }
  }
  private fail(error: unknown): void { this.close(); this.host.hidden = false; this.host.textContent = `${uiText(this.language, 'previewFailed')} ${error instanceof Error ? error.message : ''}`; }
  close(retainEngine = false): void {
    this.epoch++; clearTimeout(this.timer); clearInterval(this.heartbeat);
    this.source = null;
    this.draftIncomplete = false;
    this.showDraftWarning(false);
    this.opening = false;
    if (this.externalControls) this.externalControls.hidden = true;
    if (retainEngine && this.frame && this.ready && this.port && this.active) {
      this.active = false; this.visibilityChanged?.(); this.snapshot = null; this.clearing = ++this.serial;
      this.host.style.visibility = 'hidden'; this.host.setAttribute('aria-hidden', 'true');
      this.port.postMessage({ type: 'helpy.preview.clear', serial: this.serial });
      this.timer = setTimeout(() => this.close(), 10000); return;
    }
    this.active = false; this.clearing = null; this.port?.close(); this.port = null; this.frame?.remove(); this.frame = null; this.caption = null; this.warning = null; this.snapshot = null; this.ready = false; this.host.replaceChildren(); this.host.hidden = true; this.host.style.visibility = ''; this.visibilityChanged?.(); delete this.host.dataset.snapshot; delete this.host.dataset.unsaved; delete this.host.dataset.ready;
  }
  dispose(): void { this.close(); this.unsubscribe(); this.host.ownerDocument.defaultView!.removeEventListener('message', this.receive); }
}
