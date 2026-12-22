import {codeText,isLanguage,uiText,type Language} from '@helpy/contracts';

export function originalTextLabel(locale:Language,source:unknown):string {
  const heading=uiText(locale,'original');
  return isLanguage(source) ? `${heading} · ${codeText(locale,`language_${source}`)}` : heading;
}

export function compactTime(at:number):string{
  const date=new Date(at*1000),pad=(value:number)=>String(value).padStart(2,'0');
  return `${pad(date.getDate())}.${pad(date.getMonth()+1)}.${String(date.getFullYear()).padStart(4,'0')}/${date.getHours()}:${pad(date.getMinutes())}`;
}
// Keep the full instant available for records and administrative deadlines.
export function compactTimeElement(document:Document,at:number):HTMLTimeElement{
  const time=document.createElement('time');
  time.textContent=compactTime(at);
  time.dateTime=new Date(at*1000).toISOString();
  time.title=time.dateTime;
  return time;
}
export function shownRecords(language:Language,count:number):string{
  const key=count%10===1&&count%100!==11?'shownRecord':count%10>=2&&count%10<=4&&!(count%100>=12&&count%100<=14)?'shownFewRecords':'shownRecords';
  return uiText(language,key).replace('{count}',String(count));
}
export function pagination(parent:HTMLElement,language:Language,count:number,more:(()=>void)|null,disabled=false):void{
  const document=parent.ownerDocument,row=document.createElement('div'),label=document.createElement('span');row.className='record-pagination';label.textContent=shownRecords(language,count);row.append(label);
  if(more){const button=document.createElement('button');button.type='button';button.textContent=uiText(language,'loadMore20');button.dataset.auditAction='loadMore';button.disabled=disabled;button.onclick=more;row.append(button);}parent.append(row);
}
