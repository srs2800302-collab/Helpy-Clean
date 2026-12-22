import type { Clock, FailureCode, Result } from '../domain/core.js';
import type { AtomicRepository,CoreState,DispatchOutcome,Delivery } from './ports.js';
import {pushChannel} from './ports.js';
import type { Command, Execution } from './domain-core.js';
import { financialTasks } from './payment-execution.js';
import type { FinancialTask, PaymentExecution } from './payment-execution.js';
import type {Diagnostics} from './diagnostics.js';
import {notificationPreference} from './invariants.js';
import {prepareHistoricalReceiptNumbers,historicalReceiptBatch} from './repayment-instructions.js';
import { inactivityGeneration } from './notification-resource.js';
import { acceptingOffers } from '../domain/marketplace.js';

export type ScheduledCommand = Extract<Command, { type: 'publication_deadline' | 'reservation_deadline' | 'reminders' | 'purge_chat_content' | 'evaluate_retention' }>;
export type BackgroundDeadline = {kind:'publication';jobId:string;deadline:number;cycleIndex:number;policyVersion:string} |
  {kind:'reservation';jobId:string;deadline:number;masterId:string|null};
export const backgroundLanes=['deadlines','financial','retention','media','purge','notifications','translations','reminders','legacyReceipts'] as const;
export type BackgroundLane=typeof backgroundLanes[number];
/** Timed lanes also carry the event tail that bounds the ID-ordered pass. */
export type BackgroundKey=readonly [number,string,number?] | readonly [0,string,number,number] | readonly [number,string,number,number,2];
export interface BackgroundWindow {
  readonly next:BackgroundLane;
  readonly after:Partial<Record<BackgroundLane,BackgroundKey>>;
}
export function validBackgroundWindow(value:unknown):value is BackgroundWindow {
  if(!value||typeof value!=='object'||!('next' in value)||!backgroundLanes.some(lane=>lane===value.next)||
     !('after' in value)||!value.after||typeof value.after!=='object'||Array.isArray(value.after)||Object.keys(value).length!==2)return false;
  return Object.entries(value.after).every(([lane,key])=>backgroundLanes.some(known=>known===lane)&&lane!=='legacyReceipts'&&
    Array.isArray(key)&&(key.length===2||key.length===3&&Number.isSafeInteger(key[2])&&key[2]>=key[0]||
      (key.length===4&&(lane==='deadlines'||lane==='retention')&&key[0]===0||key.length===5&&lane==='deadlines'&&key[4]===2)&&
      Number.isSafeInteger(key[2])&&key[2]>=key[0]&&Number.isSafeInteger(key[3])&&key[3]>=0)&&
    Number.isSafeInteger(key[0])&&key[0]>=0&&typeof key[1]==='string'&&key[1].length>0);
}
export interface BackgroundCandidates {
  readonly deadlines:readonly BackgroundDeadline[];
  readonly financial:readonly FinancialTask[];
  readonly work:readonly BackgroundTask[];
  readonly reminders?:readonly {state:CoreState;jobId:string}[];
  readonly legacyReceipts?:readonly string[];
  readonly window?:BackgroundWindow;
}
export interface BackgroundTask {readonly id:string;run():Promise<Result<Execution|DispatchOutcome|'applied'|'pending'|'skipped'>>}
export interface BackgroundWork {discover(state:CoreState):Promise<readonly BackgroundTask[]>}
export interface BackgroundProgress { readonly revision: number; readonly cursor: string | null; readonly window?:BackgroundWindow }
export type BackgroundCheckpoint=BackgroundProgress&{readonly admission?:string|null};
export interface BackgroundProgressPort {
  read(): Promise<BackgroundProgress>;
  readForTick?():Promise<BackgroundCheckpoint>;
  advance(revision: number, cursor: string | null, at: number, outcomes: BackgroundReport['outcomes'], traversal?:{admission?:string|null;window?:BackgroundWindow}): Promise<boolean>;
}
export interface BackgroundReport {
  readonly status: 'completed' | 'failed';
  readonly code: 'ok' | 'configuration' | 'repository' | 'checkpoint_conflict';
  readonly outcomes: readonly { readonly id: string; readonly code: 'applied' | 'delivery_pending' | 'delivery_failed' | 'delivery_accepted' | 'delivery_unknown' | 'financial_pending' | FailureCode }[];
}
export interface BackgroundNotifications {
  channels(): readonly string[];
  dispatch(id: string, eventId: string, recipientId: string, channel: string): Promise<Result<DispatchOutcome>>;
  candidate?(state:CoreState,event:CoreState['events'][number],recipientId:string,channel:string,existing?:Delivery):boolean;
}
function reminderScope(state:CoreState,job:CoreState['jobs'][string],now:number):(string|number)[][]{
  const reminders:(string|number)[][]=[];
  if(job.state==='published')for(const offer of Object.values(job.offers)){
    const thread=state.threads[offer.chatId];
    if(offer.state==='open'&&thread?.mode==='temporary'&&thread.waitingFor&&thread.reminder&&now>=thread.reminder.deadline&&(thread.protected||acceptingOffers(job,now)))
      reminders.push(['negotiation',thread.id,thread.waitingFor,thread.reminder.deadline,thread.reminder.policyVersion]);
  }
  if(['assigned','working','client_accepted'].includes(job.state)){
    if(job.inactivityThreshold&&now>=job.inactivityThreshold.deadline){
      const generation=inactivityGeneration(state,job.id);
      const notices=state.events.filter(record=>record.type==='inactivity_threshold_reached'&&record.context.kind==='job'&&record.context.jobId===job.id);
      if(!notices.some(record=>record.facts.timerGeneration===generation))reminders.push(['inactivity-threshold',job.inactivityThreshold.deadline,job.inactivityThreshold.policyVersion,
        ...(generation&&notices.some(record=>record.facts.deadline===job.inactivityThreshold!.deadline)?[generation]:[])]);
    }
    if(job.inactivityReminder&&now>=job.inactivityReminder.deadline)reminders.push(['inactivity',job.inactivityReminder.deadline,job.inactivityReminder.policyVersion]);
    const cancellation=job.cancellation;
    if(job.state!=='client_accepted'&&cancellation&&cancellation.response===null&&cancellation.workStopped===null&&cancellation.classification!=='false_call'&&
      (!job.resolutionId||state.cases[job.resolutionId]?.status==='admin_resolution_pending')){
      if(now>=cancellation.responseTimer.deadline){if(!job.resolutionId)reminders.push(['cancellation-timeout',cancellation.id,cancellation.responseTimer.deadline]);}
      else if(now>=cancellation.reminder.deadline)reminders.push(['cancellation-reminder',cancellation.id,cancellation.reminder.deadline]);
    }
  }
  return reminders.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

/** Schedule discovery is advisory; the accepted commands recheck the live state. */
export class BackgroundRunner {
  constructor(private readonly repository: AtomicRepository, private readonly clock: Clock,
    private readonly progress: BackgroundProgressPort, private readonly identify: (scope: string) => Promise<string>,
    private readonly execute: (id: string, command: ScheduledCommand) => Promise<Result<Execution>>,
    private readonly maxTasks: number, private readonly notifications: BackgroundNotifications,private readonly financial?:PaymentExecution,private readonly work?:BackgroundWork,private readonly diagnostics?:Diagnostics,
    private readonly readDeadlines?:(now:number,channels:readonly string[])=>Promise<readonly BackgroundDeadline[]|null>,
    private readonly readCandidates?:(now:number,channels:readonly string[],checkpoint?:BackgroundCheckpoint)=>Promise<BackgroundCandidates|null>,
    private readonly withinAdmission?:<T>(admission:string|null,run:()=>Promise<T>)=>Promise<T>) {}

  private async deadlineTasks(deadlines:readonly BackgroundDeadline[]):Promise<BackgroundTask[]> {
    return Promise.all(deadlines.map(async value=>{
      const {jobId,deadline}=value;
      return value.kind==='publication' ? this.task(['publication',jobId,value.cycleIndex,deadline,value.policyVersion],{type:'publication_deadline',jobId,cycleIndex:value.cycleIndex}) :
        this.task(['reservation',jobId,deadline,value.masterId],{type:'reservation_deadline',jobId});
    }));
  }
  private async task(scope:unknown, command:ScheduledCommand):Promise<BackgroundTask> {
    const id=await this.identify(JSON.stringify(scope));
    if(!/^[a-f0-9]{64}$/.test(id))throw new Error('Invalid task identity');
    return {id,run:()=>this.execute(`background:${id}`,command)};
  }
  private async financialTask(task:FinancialTask):Promise<BackgroundTask> {
    const id=await this.identify(JSON.stringify(['financial',task]));
    if(!/^[a-f0-9]{64}$/.test(id))throw new Error('Invalid task identity');
    return {id,run:()=>this.financial!.run(task)};
  }
  private async numberReceipts(ids:readonly string[]):Promise<BackgroundTask>{
    const id=await this.identify(JSON.stringify(['receipt-number-preparation-v2',ids]));
    if(!/^[a-f0-9]{64}$/.test(id))throw new Error('Invalid preparation identity');
    return {id,run:async()=>{
      const selected=await this.repository.operationTransaction?.({kind:'receipt_numbering'});
      return prepareHistoricalReceiptNumbers(selected??this.repository,this.clock,`background:${id}`,ids);
    }};
  }
  async discoverTasks(now:number,channels:readonly string[]):Promise<BackgroundTask[]>{
    return (await this.discoverBatch(now,channels)).tasks;
  }
  private async discoverBatch(now:number,channels:readonly string[],checkpoint?:BackgroundCheckpoint):Promise<{tasks:BackgroundTask[];window?:BackgroundWindow}>{
    const candidates=await this.readCandidates?.(now,channels,checkpoint)??null;
    if(candidates!==null){
      const tasks=[...await this.deadlineTasks(candidates.deadlines),...await Promise.all(candidates.financial.map(task=>this.financialTask(task))),...candidates.work];
      for(const {state,jobId} of candidates.reminders??[]){
        const job=state.jobs[jobId];if(!job)continue;
        const scope=reminderScope(state,job,now);
        if(scope.length)tasks.push(await this.task(['reminders',jobId,scope],{type:'reminders',jobId}));
      }
      if(candidates.legacyReceipts?.length)tasks.push(await this.numberReceipts(candidates.legacyReceipts));
      return {tasks,...(candidates.window?{window:candidates.window}:{})};
    }
    const deadlines=await this.readDeadlines?.(now,channels)??null;
    return {tasks:await (deadlines===null?this.discover(now,channels):this.deadlineTasks(deadlines))};
  }

  async tick(): Promise<BackgroundReport> {
    const outcomes: { id: string; code: BackgroundReport['outcomes'][number]['code'] }[] = [];
    if (!Number.isSafeInteger(this.maxTasks) || this.maxTasks < 1 || this.maxTasks > 128) return { status: 'failed', code: 'configuration', outcomes };
    try {
      const checkpoint = await (this.progress.readForTick?.()??this.progress.read()) as BackgroundCheckpoint, now = this.clock.now();
      if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(checkpoint.revision) || checkpoint.revision < 0 ||
          checkpoint.cursor !== null && !/^[a-f0-9]{64}$/.test(checkpoint.cursor)||checkpoint.window!==undefined&&!validBackgroundWindow(checkpoint.window)) return { status: 'failed', code: 'configuration', outcomes };
      const channels = this.notifications.channels();
      if (!Array.isArray(channels) || !channels.every(channel => typeof channel === 'string' && channel.trim())) throw new Error('Invalid channel configuration');
      const discover=()=>this.discoverBatch(now,channels,checkpoint);
      const {tasks,window}=await (this.withinAdmission&&checkpoint.admission!==undefined?this.withinAdmission(checkpoint.admission,discover):discover());
      // An empty, filtered overflow page needs to move; ordinary idle ticks do not.
      if(tasks.length===0&&!window&&!checkpoint.window)return {status:'completed',code:'ok',outcomes};
      if(window&&tasks.length>this.maxTasks)throw new Error('Background window exceeds tick capacity');
      tasks.sort((a, b) => a.id.localeCompare(b.id));
      const after = tasks.filter(task => checkpoint.cursor === null || task.id > checkpoint.cursor);
      // Wrap within the same bounded batch; no candidate is processed twice in a tick.
      const selected = (checkpoint.cursor===null?tasks:[...after,...tasks.slice(0,tasks.length-after.length)]).slice(0, this.maxTasks);
      for (const task of selected) {
        const trace=this.diagnostics?.start('background','dispatch');trace?.link('operation',task.id);
        try {
          const run=()=>this.diagnostics?this.diagnostics.within(trace,()=>task.run()):task.run();
          const result = await (this.withinAdmission&&checkpoint.admission!==undefined?this.withinAdmission(checkpoint.admission,run):run());
          if(result.ok&&result.value==='skipped'){trace?.finish('ok');continue;}
           const code:BackgroundReport['outcomes'][number]['code']=result.ok ? result.value === 'pending' ? 'financial_pending' : result.value === 'requested' ? 'delivery_pending' : result.value === 'failed' ? 'delivery_failed' : result.value === 'accepted' ? 'delivery_accepted' : result.value === 'unknown' ? 'delivery_unknown' : typeof result.value==='object'&&result.value.outcome.kind==='retention'&&!result.value.outcome.assessment.eligibleForRetentionAction?'RetentionBlocked':'applied' : result.error.code;
           if(code==='applied'||code==='delivery_accepted')trace?.finish('ok');
           else if(code==='financial_pending'||code==='delivery_pending'||code==='delivery_unknown')trace?.finish('unknown');
          else if(code==='delivery_failed')trace?.finish('failed');
          else trace?.finish(code==='RetentionBlocked'?'denied':code==='RepositoryOutcomeUnknown'||code==='PaymentOutcomeUnknown'?'unknown':'unavailable',code);
          outcomes.push({id:task.id,code});
        } catch {trace?.finish('unavailable','RepositoryUnavailable'); outcomes.push({ id: task.id, code: 'RepositoryUnavailable' }); }
      }
      if (!await this.progress.advance(checkpoint.revision,selected.at(-1)?.id??checkpoint.cursor,now,outcomes,{
        ...(checkpoint.admission===undefined?{}:{admission:checkpoint.admission}),...(window?{window}:{})})) return { status: 'failed', code: 'checkpoint_conflict', outcomes };
      return { status: 'completed', code: 'ok', outcomes };
    } catch { return { status: 'failed', code: 'repository', outcomes }; }
  }
  private async discover(now:number,channels:readonly string[]):Promise<BackgroundTask[]> {
      const state = await this.repository.read(), tasks:BackgroundTask[] = [];
      const legacyReceipts=historicalReceiptBatch(state);
       if(legacyReceipts.length)tasks.push(await this.numberReceipts(legacyReceipts));
      if(this.work){const discovered=await this.work.discover(state);if(discovered.some(task=>!/^[a-f0-9]{64}$/.test(task.id)))throw new Error('Invalid background work identity');tasks.push(...discovered);}
       if(this.financial)for(const task of financialTasks(state))tasks.push(await this.financialTask(task));
      const assignments=new Map(state.events.flatMap(event=>event.type==='master_assigned'&&event.context.kind==='job'?[[event.context.jobId,event] as const]:[]));
      for (const job of Object.values(state.jobs)) {
        const assignment = assignments.get(job.id);
        if (assignment && Object.values(job.offers).some(offer => offer.chatId !== job.chatId && state.threads[offer.chatId]?.messageIds.some(id => state.messages[id]?.original !== null))) {
          tasks.push(await this.task(['communication-purge',job.id,assignment.id], { type: 'purge_chat_content', jobId: job.id }));
        }
        const cycle = job.cycles.at(-1);
        if (job.state === 'published' && cycle?.countdown && now >= cycle.countdown.deadline) {
          tasks.push(...await this.deadlineTasks([{kind:'publication',jobId:job.id,cycleIndex:cycle.index,deadline:cycle.countdown.deadline,policyVersion:cycle.countdown.policyVersion}]));
        }
        if (job.state === 'reserved' && job.reservation && now >= job.reservation.countdown.deadline) {
          tasks.push(...await this.deadlineTasks([{kind:'reservation',jobId:job.id,deadline:job.reservation.countdown.deadline,masterId:job.selectedMasterId}]));
        }
         const reminders=reminderScope(state,job,now);
         if (reminders.length) tasks.push(await this.task(['reminders', job.id, reminders], { type: 'reminders', jobId: job.id }));
      }
      const deliveryKey=(eventId:string,recipientId:string,channel:string)=>JSON.stringify([eventId,recipientId,channel]);
      const deliveries=new Map(Object.values(state.deliveries).map(delivery=>[deliveryKey(delivery.eventId,delivery.recipientId,delivery.channel),delivery] as const));
      // Resolve already claimed FCM attempts even after disabling a preference,
      // unbinding the last device or removing the provider configuration.
      for(const row of Object.values(state.deliveries))if(row.channel===pushChannel&&row.status==='pending'){
        const base=await this.identify(JSON.stringify(['notification',row.eventId,row.recipientId,row.recipientRole,row.channel]));
        const id=await this.identify(JSON.stringify(['notification-attempt',base,row.attempt,row.status]));
        if(!/^[a-f0-9]{64}$/.test(id))throw new Error('Invalid task identity');
        tasks.push({id,run:()=>this.notifications.dispatch(row.id,row.eventId,row.recipientId,row.channel)});
      }
      for (const event of state.events) for (const recipientId of event.recipients) {
        const role = event.recipientRoles[recipientId], preference = role?notificationPreference(state,recipientId,role,channels):undefined;
        if (!role || !preference || !preference.eventTypes.includes(event.type as typeof preference.eventTypes[number])) continue;
        for (const channel of preference.channels.filter(value => channels.includes(value))) {
          const existing = deliveries.get(deliveryKey(event.id,recipientId,channel));
          if (existing?.status === 'delivered'||existing?.status==='accepted'||existing?.status==='unknown'||channel===pushChannel&&existing?.status==='pending'||
              this.notifications.candidate?.(state,event,recipientId,channel,existing)===false) continue;
          const base = await this.identify(JSON.stringify(['notification', event.id, recipientId, role, channel]));
          const id = existing?await this.identify(JSON.stringify(['notification-attempt',base,existing.attempt,existing.status])):base;
          if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid task identity');
          tasks.push({ id, run: () => this.notifications.dispatch(existing?.id ?? `background:${base}`, event.id, recipientId, channel) });
        }
      }
      return tasks;
  }
}
