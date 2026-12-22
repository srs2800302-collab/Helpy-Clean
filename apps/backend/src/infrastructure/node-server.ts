import { createServer } from 'node:http';
import { handleHttp, maxHttpBodyBytes } from '../transport/http-handler.js';
import type { HttpApplication } from '../transport/http-handler.js';

export function createNodeServer(app?:HttpApplication) {
  return createServer((request, response) => {
    const bodyTrace=app?.diagnostics?.start('http','read',typeof request.headers['x-helpy-diagnostic-id']==='string'?request.headers['x-helpy-diagnostic-id']:undefined);
    void (async()=>{
    const chunks:Buffer[]=[];let size=0,bodyTooLarge=false;
    // Returning the iterator must not destroy the socket before the error is sent.
    for await(const chunk of request.iterator({destroyOnReturn:false})){
      size+=chunk.byteLength;
      if(size>maxHttpBodyBytes){bodyTooLarge=true;chunks.length=0;request.pause();break;}
      chunks.push(chunk);
    }
    const headers:Record<string,string>={};
    for(const [key,values] of Object.entries(request.headersDistinct))if(values)headers[key]=values.join(', ');
    if(bodyTrace?.id)headers['x-helpy-diagnostic-id']=bodyTrace.id;
    const result = await handleHttp({
      method: request.method ?? '',
      path: (request.url ?? '').split('?')[0] ?? '',
      ...(request.socket.remoteAddress === undefined ? {} : { sourceKey: request.socket.remoteAddress }),
      headers,body:bodyTooLarge?new Uint8Array():new Uint8Array(Buffer.concat(chunks)),bodyTooLarge,
    },app);
    if(bodyTooLarge)response.shouldKeepAlive=false;
    response.writeHead(result.status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...result.headers,
    });
    response.end(result.body instanceof Uint8Array?result.body:JSON.stringify(result.body));
    bodyTrace?.finish('ok');
    })().catch(()=>{bodyTrace?.finish('unavailable','InfrastructureUnavailable');response.destroy();});
  });
}
