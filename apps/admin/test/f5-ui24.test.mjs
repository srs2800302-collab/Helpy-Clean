import test from 'node:test';
import {JSDOM} from 'jsdom';
import {scenarios,mountScenario,recoveryScenario} from './f5-ui24-scenarios.mjs';
for(const scenario of [...scenarios,mountScenario,recoveryScenario])test(scenario.name,async()=>{
  const dom=new JSDOM('<main/>',{url:'https://helpy.invalid',pretendToBeVisual:true});
  try{await scenario.run(dom.window.document.querySelector('main'));}finally{dom.window.close();}
});
