import {uiText,type Language,type UiKey} from '@helpy/contracts';

// A status belongs after its action controls. Reserve space independently of
// its current text when it precedes another working region.
export function appendActionStatus(parent:HTMLElement,language:Language,key:UiKey|null|undefined,reserve:readonly UiKey[]=[]):HTMLElement{
  const document=parent.ownerDocument;
  const area=document.createElement('div');area.className='admin-status-area';
  for(const sample of reserve){const sizing=document.createElement('span');sizing.className='admin-status-sizer';sizing.setAttribute('aria-hidden','true');sizing.textContent=uiText(language,sample);area.append(sizing);}
  const status=document.createElement('p');status.className='admin-action-status';status.setAttribute('role','status');
  status.dataset.state=key==='saved'?'success':!key||key==='unsaved'||key==='loading'?'neutral':'error';
  status.textContent=key?uiText(language,key):'';area.append(status);parent.append(area);return status;
}
