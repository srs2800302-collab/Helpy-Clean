import { readFile, writeFile, mkdir } from 'node:fs/promises';

// Machine output is evidence for review, never an overwrite of reviewed UI text.
const catalog = JSON.parse(await readFile(new URL('../lib/src/catalog.json', import.meta.url), 'utf8'));
const keys = process.argv.slice(2);
const source = Object.fromEntries(Object.entries(catalog.ui.en).filter(([key]) => !keys.length || keys.includes(key)));
if (!Object.keys(source).length || keys.some(key => !Object.hasOwn(source, key))) throw new Error('Unknown UI key');
const evidence = { provider: 'Google Translate', sourceLanguage: 'en', candidateOnly: true, source, responses: {} };
for (const language of ['th', 'ru']) {
  for (const [key, original] of Object.entries(source)) {
    const url = new URL('https://translate.googleapis.com/translate_a/single');
    for (const [name, value] of Object.entries({ client: 'gtx', sl: 'en', tl: language, dt: 't', q: original })) url.searchParams.set(name, value);
    const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error(`Translation failed: ${response.status}`);
    const data = await response.json();
    if (!data[0].map(part => part[0]).join('').trim()) throw new Error('Empty translation');
    evidence.responses[`${language}:${key}`] = data;
  }
}
const output = new URL('../../../docs/f4/evidence/correction/', import.meta.url);
await mkdir(output, { recursive: true });
await writeFile(new URL('google-ui-candidates.json', output), JSON.stringify(evidence, null, 2) + '\n');
console.log(`Google Translate: ${Object.keys(source).length * 2} candidates; reviewed catalogue unchanged`);
