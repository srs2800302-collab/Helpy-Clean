import test from 'node:test';
import { JSDOM } from 'jsdom';
import { previewMaintenanceScenarios } from './p01-preview-maintenance-scenarios.mjs';
for (const [name, run] of Object.entries(previewMaintenanceScenarios)) {
  test(`P01 A3 Preview: ${name}`, async t => {
    const dom=new JSDOM('<body></body>',{url:'https://helpy.invalid',pretendToBeVisual:true});
    t.after(()=>dom.window.close());
    const result=await run(dom.window.document);
    if(result) console.log(JSON.stringify({name,...result}));
  });
}
