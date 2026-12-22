import test from 'node:test';
import {JSDOM} from 'jsdom';
import {conversationLayoutScenario} from './f5-d04-conversation-layout-scenarios.mjs';
for(const language of ['ru','en','th'])for(const role of ['superadmin','administrator'])test(`D04 conversation layout, disclosures and attachments (${language}/${role})`,async()=>{
  const dom=new JSDOM('<div id="root"></div>',{url:'http://localhost/'});
  try{await conversationLayoutScenario(dom.window.document.querySelector('#root'),language,role);}finally{dom.window.close();}
});
