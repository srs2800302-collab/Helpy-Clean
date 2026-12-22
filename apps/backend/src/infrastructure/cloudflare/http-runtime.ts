import { handleHttp, maxHttpBodyBytes } from '../../transport/http-handler.js';
import type { HttpApplication } from '../../transport/http-handler.js';

export async function serveRequest(request:Request,app?:HttpApplication,sourceKey?:string):Promise<Response> {
  const trace=app?.diagnostics?.start('http','read',request.headers.get('x-helpy-diagnostic-id')??undefined);
  try{
  const headers:Record<string,string>={};request.headers.forEach((value,key)=>{headers[key]=value;});
  if(trace?.id)headers['x-helpy-diagnostic-id']=trace.id;
  const chunks:Uint8Array[]=[];let size=0,bodyTooLarge=false;
  if(request.body){const reader=request.body.getReader();for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>maxHttpBodyBytes){bodyTooLarge=true;chunks.length=0;void reader.cancel().catch(()=>{});break;}chunks.push(value);}}
  const body=new Uint8Array(bodyTooLarge?0:size);let offset=0;for(const chunk of chunks){if(bodyTooLarge)break;body.set(chunk,offset);offset+=chunk.length;}
  const response = await handleHttp({method:request.method,path:new URL(request.url).pathname,headers,body,bodyTooLarge,...(sourceKey===undefined?{}:{sourceKey})},app);
  const responseHeaders={'content-type':'application/json; charset=utf-8','cache-control':'no-store',...response.headers};
  const result=new Response(response.body instanceof Uint8Array?new Uint8Array(response.body):JSON.stringify(response.body),{status:response.status,headers:responseHeaders});trace?.finish('ok');return result;
  }catch{trace?.finish('unavailable','InfrastructureUnavailable');return new Response(JSON.stringify({ok:false,error:{code:'InfrastructureUnavailable'}}),{status:500,headers:{'content-type':'application/json','cache-control':'no-store',...(trace?.id?{'x-helpy-diagnostic-id':trace.id}:{})}});}
}
