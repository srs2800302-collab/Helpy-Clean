import {checked,failure,requireThat,success} from '../domain/core.js';
import type {Clock,Result,Role} from '../domain/core.js';
import {discardedChat} from '../domain/messaging.js';
import type {AtomicRepository,CoreState,RecipientLocalePort} from './ports.js';
import {validateSavedTranslation} from './saved-translations.js';
import type {SavedTranslation,TranslationWorkConfiguration} from './saved-translations.js';
import type {BackgroundTask,BackgroundWork} from './background-runner.js';
import {operationalAudit} from './operational-audit.js';
import {own} from '../domain/core.js';

export async function currentRecipientLocale(state:CoreState,userId:string,role:Role,locales?:RecipientLocalePort):Promise<Result<string|null>>{
  const known=await locales?.read(userId,role);
  if(known&&!known.ok)return known;
  // Admin has a separate role-bound UI preference, not a Mobile profile.
  return success(known?.value??(role==='admin'?null:state.users[userId]?.locale??null));
}

/** The in-memory snapshot supplies stable candidates. Only the selected portion
 * reads role preferences, fingerprints content or attempts durable work. */
export class BackgroundTranslations implements BackgroundWork{
  constructor(private readonly repository:AtomicRepository,private readonly clock:Clock,private readonly configuration:TranslationWorkConfiguration,
    private readonly identify:(value:string)=>Promise<string>,private readonly translate:(messageId:string,userId:string,role:Role,target:string)=>Promise<Result<unknown>>,
    private readonly retrySeconds=30,private readonly maxAttempts=3,private readonly locales?:RecipientLocalePort,
    private readonly witness?:(translation:SavedTranslation,original:string)=>Promise<void>){}
  async discover(state:CoreState,selection?:{eventId:string;recipientId:string;target?:string}):Promise<readonly BackgroundTask[]>{
    if(!Number.isSafeInteger(this.retrySeconds)||this.retrySeconds<1||!Number.isSafeInteger(this.maxAttempts)||this.maxAttempts<1||this.maxAttempts>5)throw new Error('Invalid translation retry configuration');
    const tasks:BackgroundTask[]=[];
    const assigned=new Map(state.events.flatMap(event=>event.type==='master_assigned'&&event.context.kind==='job'?[[event.context.jobId,event.context.masterId] as const]:[]));
    for(const event of state.events){
      if(event.type!=='chat_message'||selection&&event.id!==selection.eventId)continue;
      const message=state.messages[event.subjectId],thread=message?state.threads[message.chatId]:null;
      if(!message?.original?.trim()||!thread||thread.context.type==='job'&&assigned.has(thread.context.jobId)&&assigned.get(thread.context.jobId)!==thread.context.masterId)continue;
      for(const userId of event.recipients){
        if(selection&&userId!==selection.recipientId)continue;
        const role=own(event.recipientRoles,userId);
        if(role!=='client'&&role!=='master'&&role!=='admin')continue;
        const id=await this.identify(JSON.stringify(['translation-candidate',message.id,userId,role]));
        const prepare=async()=>{
          // Indexed discovery has already resolved this candidate's locale.
          // Keep the live locale read before a claim and again at authorization.
          const known=selection?.target!==undefined?success(selection.target):await currentRecipientLocale(state,userId,role,this.locales);
          if(!known.ok)return known;
          const target=known.value;
          if(!target||message.originalLanguage===target)return success(null);
          const sourceFingerprint=await this.configuration.fingerprint(message.original!),cacheId=await this.configuration.fingerprint(JSON.stringify(['message',message.id,target,this.configuration.providerVersion,sourceFingerprint]));
          const witness=async(cached:SavedTranslation)=>{
            if(!this.witness||this.configuration.fingerprintVersion!=='sha256-utf8-v1')return;
            validateSavedTranslation(cached);
            requireThat(cached.kind==='message'&&cached.resourceId===message.id&&cached.target===target&&cached.providerVersion===this.configuration.providerVersion&&cached.sourceFingerprint===sourceFingerprint,'InvalidReference');
            await this.witness(cached,message.original!);
          };
          // A ready hit needs no translation claim read: the witness write
          // independently checks the exact cache row and original again.
          const discovered=own(state.savedTranslations??{},cacheId);
          if(discovered?.status==='ready'){await witness(discovered);return success(null);}
          if(selection&&discovered?.status==='pending'&&discovered.pendingUntil!>this.clock.now())return success(null);
          const scope=await this.identify(JSON.stringify(['translation-background',message.id,userId,role,target,this.configuration.providerVersion,sourceFingerprint]));
          const transaction=await this.repository.operationTransaction?.({kind:'translation',messageId:message.id,actorId:userId,role,translationScope:scope})??this.repository;
          const claims=(current:CoreState)=>current.events.filter(value=>value.type==='operation:translation_background_claim'&&value.subjectId===scope);
          const available=(current:CoreState)=>{
            const cached=current.savedTranslations?.[cacheId],attempts=claims(current);
            return cached?.status!=='ready'&&!(cached?.status==='pending'&&cached.pendingUntil!>this.clock.now())&&attempts.length<this.maxAttempts&&(!attempts.length||this.clock.now()>=attempts.at(-1)!.at+this.retrySeconds);
          };
          const current=transaction===this.repository?state:await transaction.read();
          if(!available(current)){
            const cached=own(current.savedTranslations??{},cacheId);
            if(cached?.status==='ready')await witness(cached);
            return success(null);
          }
          return success({target,transaction,scope,claims,available,attempt:claims(current).length+1});
        };
        const prepared=selection?await prepare():undefined;
        if(prepared?.ok&&prepared.value===null)continue;
        tasks.push({id,run:async()=>{
          // Reuse advisory discovery. The claim still checks the exact live
          // message, cache and retry generation, and authorization rechecks locale.
          const ready=prepared??await prepare();if(!ready.ok)return ready;if(!ready.value)return success('skipped' as const);
          const {target,transaction,scope,claims,available,attempt}=ready.value,attemptId=await this.identify(JSON.stringify([scope,attempt]));
          const known=await currentRecipientLocale(state,userId,role,this.locales);if(!known.ok)return known;if(known.value!==target)return success('skipped' as const);
          const claim=await transaction.transact(`background-translation:${attemptId}`,'helpy-background-translation',scope,'reject',current=>checked(()=>{
            const latest=current.messages[message.id],thread=latest?current.threads[latest.chatId]:null;
            const source=current.events.find(record=>record.id===event.id);
            requireThat(latest?.original===message.original&&latest.chatId===message.chatId&&thread&&source&&source.recipients.includes(userId)&&own(source.recipientRoles,userId)===role&&
              !discardedChat(thread,current.events)&&available(current)&&claims(current).length===attempt-1,'Conflict');
            operationalAudit(current,this.clock,`background-translation:${attemptId}`,'translation_background_claim',scope,{messageId:message.id,target,providerVersion:this.configuration.providerVersion,attempt},this.clock.now(),'helpy-background-translation');return true;
          }));
          if(!claim.ok)return claim;
          const result=await this.translate(message.id,userId,role,target);return result.ok?success('applied' as const):failure(result.error.code);
        }});
      }
    }
    return tasks;
  }
}
