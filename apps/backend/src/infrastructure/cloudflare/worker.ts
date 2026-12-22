import { compose } from './composition.js';
import { serveRequest } from './http-runtime.js';

export default {
  async fetch(request:Request,env:Env,context:ExecutionContext):Promise<Response> {const app=compose(env),response=await serveRequest(request,app,request.headers.get('CF-Connecting-IP')??undefined);context?.waitUntil(app.diagnostics!.settled());return response;},
  scheduled(_event:ScheduledController,env:Env,context:ExecutionContext):void {
    context.waitUntil((async()=>{const app=compose(env),trace=app.diagnostics!.start('background','tick'),result=await app.background!.tick();trace.finish(result.status==='completed'?'ok':'unavailable',result.status==='completed'?null:'RepositoryUnavailable');await app.diagnostics!.settled();if(result.status!=='completed')throw new Error(`Background operation failed: ${result.code}`);})());
  },
} satisfies ExportedHandler<Env>;
