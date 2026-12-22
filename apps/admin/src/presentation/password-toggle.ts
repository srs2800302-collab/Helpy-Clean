import {uiText,type Language} from '@helpy/contracts';

export function independentSecret(input:HTMLInputElement,name:string,isSessionCredential:(value:string)=>boolean,onRejected:()=>void=()=>{}):()=>void{
  input.name=`helpy-${name}`;input.autocomplete='new-password';input.spellcheck=false;input.autocapitalize='off';
  const reject=()=>{if(input.value&&isSessionCredential(input.value)){input.value='';onRejected();}};
  input.addEventListener('focus',reject);input.addEventListener('input',reject);input.addEventListener('change',reject);if(input.value&&isSessionCredential(input.value))input.value='';return reject;
}

export function passwordToggle(parent:HTMLElement,input:HTMLInputElement,language:Language,beforeToggle:()=>void=()=>{}):HTMLButtonElement{
  input.dataset.secretField='';
  const button=parent.ownerDocument.createElement('button');button.type='button';button.className='password-toggle';
  const render=()=>{const shown=input.type==='text';button.setAttribute('aria-label',uiText(language,shown?'hideToken':'showToken'));button.setAttribute('aria-pressed',String(shown));
    button.innerHTML=`<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>${shown?'':'<path d="m3 3 18 18"/>'}</svg>`;};
  button.onclick=()=>{beforeToggle();input.type=input.type==='password'?'text':'password';render();};render();
  if(input.parentElement===parent){const wrapper=parent.ownerDocument.createElement('span');wrapper.className='secret-control';parent.replaceChild(wrapper,input);wrapper.append(input,button);}else parent.append(button);
  return button;
}
