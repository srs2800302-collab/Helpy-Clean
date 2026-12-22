import {AsyncLocalStorage} from 'node:async_hooks';

/** Durable ownership is checked at process-independent I/O boundaries.
 * No request identity, credential or business payload is stored in this scope.
 */
export interface RequestFence {readonly key:string;readonly claimId:string;readonly now:number}
interface RequestExecution {check():Promise<RequestFence>}
const storage=new AsyncLocalStorage<{execution:RequestExecution;admissions:WeakMap<object,string|null>}>();
export function withinRequest<T>(execution:RequestExecution,action:()=>Promise<T>):Promise<T>{
  return storage.run({execution,admissions:new WeakMap()},action);
}
export function requestFence():Promise<RequestFence|undefined>{
  return storage.getStore()?.execution.check()??Promise.resolve(undefined);
}
export async function assertRequestActive():Promise<void>{await requestFence();}
export function observeRequestAdmission(repository:object,admission:string|null):boolean {
  const context=storage.getStore();
  if(!context)return true;
  const expected=context.admissions.get(repository);
  if(expected!==undefined)return expected===admission;
  context.admissions.set(repository,admission);
  return true;
}
