const bindings=new WeakMap<HTMLElement,HTMLElement>();

// Render callbacks resolve their controls through this binding, never through a
// detached render description. The binding is renewed together with handlers.
export function liveControl<T extends HTMLElement>(element:T):T{
  return (bindings.get(element)??element) as T;
}

export function renderWithStableControls(host:HTMLElement,selectors:readonly string[],draw:()=>void):void{
  const previous=[...host.childNodes];
  draw();
  const next=host.ownerDocument.createElement('section');
  for(const node of [...host.childNodes])if(!previous.includes(node))next.append(node);
  const regions=selectors.join(',');
  if(!regions){host.replaceChildren(...next.childNodes);return;}
  const identity=(element:HTMLElement):string|null=>{
    const region=element.closest<HTMLElement>(regions);
    if(region){
      const attributes=[...element.attributes].filter(attribute=>attribute.name==='id'||attribute.name==='name'||attribute.name.startsWith('data-')&&!['data-state','data-deadline','data-follow-end'].includes(attribute.name));
      if(attributes.length)return JSON.stringify([element.tagName,attributes.map(attribute=>[attribute.name,attribute.value]).sort()]);
      if(element.tagName==='OPTION')return 'option:'+element.getAttribute('value');
      if(element===region)return 'region:'+selectors.filter(selector=>element.matches(selector)).join(',');
      if(!element.children.length)return JSON.stringify(['leaf',element.tagName,element.className,element.getAttribute('role')]);
    }
    // An unnamed wrapper can only be retained by the explicit identities below
    // it. Ambiguous sibling identities are replaced, never matched by position.
    const children=[...element.children].map(child=>identity(child as HTMLElement)).filter((key):key is string=>key!==null);
    return children.length?JSON.stringify([element.tagName,element.className,children]):null;
  };
  const handlers=['onclick','oninput','onchange','onsubmit','onkeydown','ontoggle'] as const;
  function update(before:HTMLElement,after:HTMLElement):void{
    bindings.set(after,before);
    for(const attribute of [...before.attributes])if(attribute.name!=='open'&&!after.hasAttribute(attribute.name))before.removeAttribute(attribute.name);
    for(const attribute of [...after.attributes])if(attribute.name!=='open'&&before.getAttribute(attribute.name)!==attribute.value)before.setAttribute(attribute.name,attribute.value);
    for(const handler of handlers)Object.assign(before,{[handler]:after[handler]});
    if(!before.children.length&&!after.children.length){if(before.textContent!==after.textContent)before.textContent=after.textContent;}
    else merge(before,after);
    const window=host.ownerDocument.defaultView!;
    if(before instanceof window.HTMLInputElement&&after instanceof window.HTMLInputElement){
      if(before.type!=='file'&&before.value!==after.value)before.value=after.value;
      before.checked=after.checked;
    }else if((before instanceof window.HTMLSelectElement&&after instanceof window.HTMLSelectElement)||(before instanceof window.HTMLTextAreaElement&&after instanceof window.HTMLTextAreaElement)){
      if(before.value!==after.value)before.value=after.value;
    }
  }
  function merge(before:HTMLElement,after:HTMLElement):void{
    const keyOf=(node:ChildNode)=>node.nodeType===1?identity(node as HTMLElement):node.nodeType===3?'text:'+node.nodeValue:null;
    const old=new Map<string,ChildNode[]>(),fresh=new Map<string,number>();
    for(const child of before.childNodes){const key=keyOf(child);if(key)old.set(key,[...(old.get(key)??[]),child]);}
    for(const child of after.childNodes){const key=keyOf(child);if(key)fresh.set(key,(fresh.get(key)??0)+1);}
    const plan=[...after.childNodes].map(child=>{
      const key=keyOf(child);
      const matches=key?old.get(key):undefined;
      const retained=matches?.length===1&&fresh.get(key!)===1?matches[0]:undefined;
      return {child,retained,wanted:retained??child};
    });
    const kept=new Set(plan.map(value=>value.retained));
    for(const child of [...before.childNodes])if(!kept.has(child))child.remove();
    let cursor:ChildNode|null=before.firstChild;
    for(const {child,retained,wanted} of plan){
      if(retained?.nodeType===1)update(retained as HTMLElement,child as HTMLElement);
      if(wanted===cursor)cursor=cursor.nextSibling;
      else before.insertBefore(wanted,cursor);
    }
    while(cursor){const following=cursor.nextSibling;cursor.remove();cursor=following;}
  }
  merge(host,next);
}
