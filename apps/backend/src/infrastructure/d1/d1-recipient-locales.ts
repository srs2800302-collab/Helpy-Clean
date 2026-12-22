import type {RecipientLocalePort,RecipientLocaleEntry} from '../../application/ports.js';
import type {Principal,Role} from '../../domain/core.js';
import {failure,success} from '../../domain/core.js';
import {D1AtomicRepository,admittedRepositoryMetadata,repositoryMetadataWithSettingSql,repositoryMetadataSql} from './d1-atomic-repository.js';
import type {Database} from './d1-atomic-repository.js';
import {pack,unpack} from './d1-codec.js';
import {assertD1Row} from './d1-limits.js';
import {assertRequestActive,requestFence} from '../request-execution-context.js';
import type {Row} from './d1-projection.js';
const localeFields='user_id,role,locale,locale_revision,locale_selections_payload';
function fromRow(row:Row){
  const value={userId:row.user_id,role:row.role,locale:row.locale,...unpack<object>(row.locale_selections_payload)} as RecipientLocaleEntry;
  if(!validRecipientLocale(value)||!Number.isSafeInteger(row.locale_revision))throw new Error('Invalid locale');
  return value;
}
export function localeWrite(db:Database,value:RecipientLocaleEntry){
  const {userId,role,locale,...selections}=value;
  return db.prepare(`INSERT INTO recipient_preferences(${localeFields}) VALUES(?,?,?,1,?) ON CONFLICT(user_id,role) DO UPDATE SET
    locale=excluded.locale,locale_revision=COALESCE(recipient_preferences.locale_revision,0)+1,locale_selections_payload=excluded.locale_selections_payload`)
    .bind(userId,role,locale,pack(selections));
}
export function validRecipientLocale(value:RecipientLocaleEntry):boolean{
  const selection=(entry:{source:string;revision:number})=>!!entry&&typeof entry.source==='string'&&/^[A-Za-z0-9_-]{16,64}$/.test(entry.source)&&Number.isSafeInteger(entry.revision)&&entry.revision>=1;
  return !!value&&Object.keys(value).every(key=>['userId','role','locale','selection','selections'].includes(key))&&typeof value.userId==='string'&&!!value.userId.trim()&&['client','master','admin'].includes(value.role)&&['th','ru','en'].includes(value.locale)&&
    (value.selection===undefined||value.selections===undefined)&&
    (value.selection===undefined||selection(value.selection)&&Object.keys(value.selection).length===2)&&
    (value.selections===undefined||Array.isArray(value.selections)&&value.selections.length>0&&value.selections.every(entry=>selection(entry)&&Object.keys(entry).length===3&&['th','ru','en'].includes(entry.locale))&&new Set(value.selections.map(entry=>entry.source)).size===value.selections.length);
}

/** Durable UI choices and replay fences, separate from roles and credentials. */
export class D1RecipientLocales implements RecipientLocalePort{
  private readonly repository:D1AtomicRepository;
  constructor(private readonly db:Database){this.repository=new D1AtomicRepository(db);}
  uses(db:Database){return this.db===db;}
  async key(userId:string,role:Role){return 'recipient-locale:'+Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([userId,role])))),byte=>byte.toString(16).padStart(2,'0')).join('');}
  async all(){
    await this.repository.hasOperationSchema();
    if(this.repository.usesEventScope)return (await this.inventoryRows(`SELECT ${localeFields} FROM recipient_preferences WHERE locale IS NOT NULL`)).map(fromRow);
    return this.decodeInventory(await this.inventoryRows("SELECT setting_key,value_payload FROM infrastructure_settings WHERE setting_key GLOB 'recipient-locale:*'"));
  }
  private async inventoryRows(sql:string){
    const rows=await this.db.batch([this.db.prepare(sql)]);
    if(rows.length!==1||!rows[0]!.success)throw new Error('Recipient locale cache unavailable');
    return rows[0]!.results;
  }
  private async decodeInventory(rows:readonly Record<string,unknown>[]){
    const values=[];for(const row of rows){const value=unpack<RecipientLocaleEntry>(row.value_payload);if(!validRecipientLocale(value)||row.setting_key!==await this.key(value.userId,value.role))throw new Error('Recipient locale cache unavailable');values.push(value);}
    return values;
  }
  private async entry(userId:string,role:Role,key:string,admitted=false){try{
    await this.repository.hasOperationSchema();
    if(this.repository.usesEventScope){
      const sql=admitted?`SELECT meta.*,p.* FROM (${repositoryMetadataSql}) meta LEFT JOIN recipient_preferences p ON p.user_id=? AND p.role=?`:
        `SELECT ${localeFields} FROM recipient_preferences WHERE user_id=? AND role=?`;
      const [result]=await this.db.batch([this.db.prepare(sql).bind(userId,role)]);
      if(!result?.success||result.results.length>1)return failure('RepositoryUnavailable');
      const version=admitted?admittedRepositoryMetadata(result.results,this.db):null,row=result.results[0];
      return success({value:row?.locale==null?null:fromRow(row),version});
    }
    const rows=await this.db.batch([this.db.prepare(admitted?repositoryMetadataWithSettingSql:'SELECT value_payload FROM infrastructure_settings WHERE setting_key=?').bind(key)]);
    if(rows.length!==1||!rows[0]!.success||rows[0]!.results.length>1)return failure('RepositoryUnavailable');
    const version=admitted?admittedRepositoryMetadata(rows[0]!.results,this.db):null,row=rows[0]!.results[0];if(!row||admitted&&row.setting_revision===null)return success({value:null,version});
    const value=unpack<RecipientLocaleEntry>(row.value_payload);
    return validRecipientLocale(value)&&value.userId===userId&&value.role===role?success({value,version}):failure('RepositoryUnavailable');
  }catch{return failure('RepositoryUnavailable');}}
  async read(userId:string,role:Role){const found=await this.entry(userId,role,await this.key(userId,role));return found.ok?success(found.value.value?.locale??null):found;}
  async remember(actor:Principal,locale:string,selection?:{readonly source:string;readonly revision:number}){
    if(!['th','ru','en'].includes(locale)||!['client','master','admin'].includes(actor.role)||!actor.userId.trim())return failure('InvalidLocale');
    if(!validRecipientLocale({userId:actor.userId,role:actor.role,locale,...(selection?{selection}:{})}))return failure('InvalidLocale');
    const key=await this.key(actor.userId,actor.role);let admission:string|null|undefined;
    for(let attempt=0;attempt<this.repository.attempts;attempt++)try{
      await assertRequestActive();
      const old=await this.entry(actor.userId,actor.role,key,true);if(!old.ok)return old;
      const {value:previous,version}=old.value;
      if(admission!==undefined&&admission!==version!.admission)return failure('RepositoryOutcomeUnknown');
      admission=version!.admission;
      const selections=previous?.selections??(previous?.selection?[{...previous.selection,locale:previous.locale}]:[]),seen=selection?selections.find(entry=>entry.source===selection.source):undefined;
      // Remember every source's high-water mark, not only the current winner.
      if(seen&&selection&&seen.revision>=selection.revision)return seen.revision===selection.revision&&seen.locale!==locale?failure('Conflict'):success(undefined);
      if(!selection&&previous)return success(undefined);
      const value:RecipientLocaleEntry={userId:actor.userId,role:actor.role,locale,...(selection?{selections:[...selections.filter(entry=>entry.source!==selection.source),{...selection,locale}]}:{})};
      const token=crypto.randomUUID();
      assertD1Row({setting_key:key,value_payload:pack(value),revision:1});
      const statements=[this.repository.guard(version!,token,await requestFence()),this.repository.usesEventScope?localeWrite(this.db,value):this.db.prepare('INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES(?,?,1) ON CONFLICT(setting_key) DO UPDATE SET value_payload=excluded.value_payload,revision=infrastructure_settings.revision+1').bind(key,pack(value)),...this.repository.end(token)],result=await this.db.batch(statements);
      return result.length===statements.length&&result.every(value=>value.success)?success(undefined):failure('RepositoryUnavailable');
    }catch{/* Retry a conflicting preference write through the same revision guard. */}
    return failure('RepositoryUnavailable');
  }
}
