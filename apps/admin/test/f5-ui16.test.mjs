import test from 'node:test';
import { JSDOM } from 'jsdom';
import { scenarios } from './f5-ui16-scenarios.mjs';

for (const {name, run} of scenarios) test(name, async () => {
  const dom = new JSDOM('<div id="root"></div>', {url: 'https://helpy.invalid', pretendToBeVisual: true});
  try { await run(dom.window.document.getElementById('root')); }
  finally { dom.window.close(); }
});
