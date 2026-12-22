import {AsyncLocalStorage} from 'node:async_hooks';
import type {DiagnosticContext} from '../application/diagnostics.js';

/** Async scope is infrastructure; Application depends only on the narrow port. */
export function diagnosticContext():DiagnosticContext{
  const storage=new AsyncLocalStorage<string>();
  return {current:()=>storage.getStore(),run:(id,operation)=>storage.run(id,operation)};
}
