import { LanguageSettings } from './application/language-settings.ts';
import { browserLanguagePreference } from './infrastructure/browser-language-preference.ts';
import { mountAdmin } from './presentation/mount-admin.ts';
import './style.css';
import { CatalogWorkspace } from './application/catalog-workspace.ts';
import { BrowserApi } from './infrastructure/browser-api.ts';
import { BrowserCommandJournal } from './infrastructure/browser-command-journal.ts';

const root = document.getElementById('app');
if (!root) throw new Error('Missing application root');
let storage: IDBFactory | undefined;
try { storage = window.indexedDB; } catch { /* The localized shell remains usable; mutations fail closed. */ }
mountAdmin(root, new LanguageSettings(browserLanguagePreference(window)), new CatalogWorkspace(new BrowserApi(undefined,10000,16*1024*1024,new BrowserCommandJournal(storage,window.crypto)), true));
