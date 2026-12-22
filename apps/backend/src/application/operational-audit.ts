import {event,requireThat} from '../domain/core.js';
import type {Clock,Role} from '../domain/core.js';
import {effectivePolicy,retentionFact} from '../domain/policy.js';
import {registerRetention} from './invariants.js';
import type {EventContext} from '../domain/provenance.js';
import type {CoreState} from './ports.js';

export function operationalAudit(state:CoreState,clock:Clock,operationId:string,type:'photo_upload_prepared'|'photo_registered'|'retention_media_freeze'|'retention_media_erased'|'notification_bound'|'notification_result'|'notification_retry'|'notification_reconcile'|'push_claim'|'push_result'|'logical_export_requested'|'logical_export_sealed'|'logical_import'|'logical_activate'|'translation_background_claim',subjectId:string,facts:Record<string,string|number|boolean|null>,now=clock.now(),actorId='helpy-media-lifecycle',actorRole:Role|null='admin',context:EventContext={kind:'configuration'}):void{
  const policy=effectivePolicy(state.policies,now,state.events),audit=event({actor:{userId:actorId,role:actorRole},now,operationId},`operation:${type}`,subjectId,[],facts);
  requireThat(!state.events.some(value=>value.id===audit.id),'Conflict');
  const id=`audit:${audit.id}`,fact=retentionFact('audit',now,'recorded',policy,clock);registerRetention(state,id,fact);
  state.events.push({...audit,context,policyVersion:policy.version,retentions:[{id,fact}]});
}
