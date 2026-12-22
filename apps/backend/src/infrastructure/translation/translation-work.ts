import type { TranslationWorkConfiguration } from '../../application/saved-translations.js';

export function translationWork(providerVersion: string): TranslationWorkConfiguration {
  return {
    providerVersion,fingerprintVersion:'sha256-utf8-v1',
    // Exceeds the bounded Typhoon request timeout; not a business chat deadline.
    pendingSeconds: 60,
    requestSeconds: 15,
    newId: () => crypto.randomUUID(),
    async fingerprint(value) {
      const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
      return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    },
  };
}
