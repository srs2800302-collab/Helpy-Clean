import type {DiagnosticEntry,DiagnosticFilter,DiagnosticSink} from '../../application/diagnostics.js';
import {validDiagnosticEntry,diagnosticCategories,diagnosticOutcomes} from '../../application/diagnostics.js';
import {failure,success} from '../../domain/core.js';
import {pack,unpack} from './d1-codec.js';
import {assertD1Row} from './d1-limits.js';
import type {Database} from './d1-atomic-repository.js';

export class D1Diagnostics implements DiagnosticSink {
  constructor(private readonly db:Database,readonly capacity=256){}
  async write(entry:DiagnosticEntry){
    if(!validDiagnosticEntry(entry)||!Number.isSafeInteger(this.capacity)||this.capacity<16||this.capacity>4096)return failure('InvalidConfiguration');
    for(let attempt=0;attempt<8;attempt++)try{
      const loaded=await this.db.batch([this.db.prepare("SELECT revision FROM infrastructure_settings WHERE setting_key='diagnostics:sequence:v1'")]);
      if(loaded.length!==1||!loaded[0]!.success||loaded[0]!.results.length>1)return failure('RepositoryUnavailable');
      const previous=Number(loaded[0]!.results[0]?.revision??0);if(!Number.isSafeInteger(previous)||previous<0||previous>=Number.MAX_SAFE_INTEGER)return failure('RepositoryUnavailable');
      const sequence=previous+1,key=`diagnostics:slot:${sequence%this.capacity}`,payload=pack({sequence,entry});assertD1Row({setting_key:key,value_payload:payload,revision:sequence});
      const statements=[this.db.prepare("INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES('diagnostics:sequence:v1',CASE WHEN COALESCE((SELECT revision FROM infrastructure_settings WHERE setting_key='diagnostics:sequence:v1'),0)=? THEN ? ELSE json('invalid diagnostic revision') END,?) ON CONFLICT(setting_key) DO UPDATE SET value_payload=excluded.value_payload,revision=excluded.revision").bind(previous,pack(sequence),sequence),
        this.db.prepare('INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES(?,?,?) ON CONFLICT(setting_key) DO UPDATE SET value_payload=excluded.value_payload,revision=excluded.revision').bind(key,payload,sequence)];
      try{const saved=await this.db.batch(statements);if(saved.length!==statements.length||saved.some(value=>!value.success))throw new Error('Diagnostic write unavailable');return success(undefined);}
      catch{const confirmed=await this.db.batch([this.db.prepare('SELECT value_payload FROM infrastructure_settings WHERE setting_key=?').bind(key)]);if(confirmed.length===1&&confirmed[0]!.success&&confirmed[0]!.results[0]?.value_payload===payload)return success(undefined);}
    }catch{return failure('RepositoryUnavailable');}
    return failure('RepositoryUnavailable');
  }
  async read(filter:DiagnosticFilter){
    if(!Number.isSafeInteger(filter.from)||!Number.isSafeInteger(filter.to)||filter.from<0||filter.to<filter.from||!Number.isSafeInteger(filter.limit)||filter.limit<1||filter.limit>50||filter.category!==null&&!diagnosticCategories.includes(filter.category as typeof diagnosticCategories[number])||filter.outcome!==null&&!diagnosticOutcomes.includes(filter.outcome as typeof diagnosticOutcomes[number])||filter.identifier!==null&&!/^(?:[a-f0-9]{32}|[a-f0-9]{64})$/.test(filter.identifier)||filter.cursor!==null&&(!Number.isSafeInteger(filter.cursor)||filter.cursor<1))return failure('InvalidConfiguration');
    try{
      const loaded=await this.db.batch([this.db.prepare("SELECT value_payload FROM infrastructure_settings WHERE setting_key GLOB 'diagnostics:slot:*'")]);if(loaded.length!==1||!loaded[0]!.success||loaded[0]!.results.length>this.capacity)return failure('RepositoryUnavailable');
      const all=loaded[0]!.results.map(row=>unpack<{sequence:number;entry:DiagnosticEntry}>(row.value_payload));
      if(all.some(value=>!value||Object.keys(value).length!==2||!Number.isSafeInteger(value.sequence)||value.sequence<1||!validDiagnosticEntry(value.entry)))return failure('RepositoryUnavailable');
      const rows=all.filter(({sequence,entry})=>entry.at>=filter.from&&entry.at<=filter.to&&(filter.cursor===null||sequence<filter.cursor)&&(filter.category===null||entry.category===filter.category)&&(filter.outcome===null||entry.outcome===filter.outcome)&&(filter.identifier===null||[entry.correlationId,entry.operationRef,entry.eventRef,entry.attemptRef].includes(filter.identifier))).sort((a,b)=>b.sequence-a.sequence),entries=rows.slice(0,filter.limit);
      return success({entries,nextCursor:rows.length>filter.limit?entries.at(-1)!.sequence:null});
    }catch{return failure('RepositoryUnavailable');}
  }
}
