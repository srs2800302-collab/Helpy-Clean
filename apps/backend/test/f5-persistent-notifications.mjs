import { createHash } from 'node:crypto';
import { persistentBucket } from './f5-persistent-media.mjs';
import { notificationTypes, failure, success } from '../dist/domain/core.js';

// An observable, persistent test-channel effect, never a production push/email
// provider. The minimal message key/locale is stored, not DomainEvent/proof text.
export async function persistentNotifications(directory,{providerId='controlled-local-notifications-v1',kind='test',channel='test-channel',maxAttempts=3,retrySeconds=30}={}) {
  const objects = await persistentBucket(directory, 'application/json');
  const control={available:true,status:'delivered',dropNextReply:false,calls:0};
  const location=delivery=>createHash('sha256').update((delivery.attempt??1)===1?delivery.id:`${delivery.id}:${delivery.attempt}`).digest('hex');
  async function saved(delivery){
    const object=await objects.get(location(delivery));if(!object)return null;
    const bytes=Buffer.from(await object.arrayBuffer()),value=JSON.parse(bytes.toString('utf8'));
    if(object.customMetadata?.sourceSignature!==createHash('sha256').update(bytes).digest('hex')||value.deliveryId!==delivery.id||value.message?.id!==delivery.eventId||value.message?.recipientId!==delivery.recipientId||value.message?.recipientRole!==delivery.recipientRole)throw new Error('Controlled notification binding unavailable');
    return value;
  }
  const port={
    control,supportedChannels: [channel],
    async capability(selected){return selected===channel?success({providerId,channel,kind,available:control.available,authenticatedOutcomes:true,idempotentDelivery:true,reconciliation:true,safeRetry:true,maxAttempts,retrySeconds}):failure('RouteUnavailable');},
    async reconcile(delivery){
      try{const value=await saved(delivery);if(!value)return success('absent');const result=await objects.get(`result:${location(delivery)}`);let outcome=value.outcome??'delivered';
        if(result){const bytes=Buffer.from(await result.arrayBuffer());if(bytes.length>65536||result.customMetadata?.sourceSignature!==createHash('sha256').update(bytes).digest('hex'))return failure('InvalidReference');const observed=JSON.parse(bytes.toString('utf8'));if(observed.deliveryId!==delivery.id||observed.attempt!==delivery.attempt||!['delivered','failed'].includes(observed.outcome))return failure('InvalidReference');outcome=observed.outcome;}
        return ['delivered','failed','unknown'].includes(outcome)?success(outcome):failure('InvalidReference');
      }catch{return failure('RepositoryOutcomeUnknown');}
    },
    async deliver(delivery, payload) {
      if(!control.available)return failure('RouteUnavailable');
      if(!['delivered','failed','unknown'].includes(control.status))return failure('InvalidConfiguration');
      const reference = payload?.resource;
      if (!payload || Object.keys(payload).length !== (payload.email?10:9) || payload.email&&(kind!=='email'||typeof payload.email.address!=='string'||!Number.isSafeInteger(payload.email.revision)) || payload.id !== delivery.eventId || payload.recipientId !== delivery.recipientId ||
          ![delivery.id, payload.id, payload.recipientId].every(value => typeof value === 'string' && value.trim()) ||
          !Number.isSafeInteger(payload.at) || payload.at < 0 || !['client', 'master', 'admin'].includes(payload.recipientRole) ||
          payload.recipientRole !== delivery.recipientRole || payload.sender !== 'helpy' || !['th', 'ru', 'en'].includes(payload.locale) ||
          !notificationTypes.includes(payload.type) || typeof payload.soundRequested !== 'boolean' ||
           reference !== null && (!reference || Object.keys(reference).length !== 2 || !['job', 'support', 'repayment', 'account','contact','feedback'].includes(reference.kind) || typeof reference.id !== 'string' || !reference.id.trim())) return failure('InvalidTransition');
      const bytes = Buffer.from(JSON.stringify({ deliveryId: delivery.id, message: payload,...(control.status==='delivered'?{}:{outcome:control.status}) }));
      if (bytes.byteLength > 65536) return failure('InvalidTransition');
      const id = location(delivery), signature = createHash('sha256').update(bytes).digest('hex');
      try {
        const existing = await objects.get(id);
        if (existing) {if(existing.customMetadata?.sourceSignature!==signature||!Buffer.from(await existing.arrayBuffer()).equals(bytes))return failure('Conflict');const result=await port.reconcile(delivery);return result.ok&&result.value==='delivered'?success('delivered'):result.ok&&result.value==='failed'?success('failed'):failure('RepositoryOutcomeUnknown');}
        control.calls++;
        try { await objects.put(id, bytes, { onlyIf: { etagDoesNotMatch: '*' }, httpMetadata: { contentType: 'application/json' }, customMetadata: { sourceSignature: signature } }); }
        catch { /* Resolve an uncertain/conditional write only from saved bytes. */ }
        const saved = await objects.get(id);
        if (!saved || saved.customMetadata?.sourceSignature !== signature || !Buffer.from(await saved.arrayBuffer()).equals(bytes)) return failure('RepositoryOutcomeUnknown');
        if(control.dropNextReply){control.dropNextReply=false;return failure('RepositoryOutcomeUnknown');}
        return control.status==='delivered'||control.status==='failed'?success(control.status):failure('RepositoryOutcomeUnknown');
      } catch { return failure('RepositoryOutcomeUnknown'); }
    },
    async confirm(delivery,outcome){
      if(!['delivered','failed'].includes(outcome))return failure('InvalidTransition');const old=await port.reconcile(delivery);if(!old.ok)return old;if(old.value!=='unknown')return old.value===outcome?success(undefined):failure('Conflict');
      const bytes=Buffer.from(JSON.stringify({deliveryId:delivery.id,attempt:delivery.attempt,outcome})),signature=createHash('sha256').update(bytes).digest('hex');
      await objects.put(`result:${location(delivery)}`,bytes,{onlyIf:{etagDoesNotMatch:'*'},httpMetadata:{contentType:'application/json'},customMetadata:{sourceSignature:signature}});const result=await port.reconcile(delivery);return result.ok&&result.value===outcome?success(undefined):failure('RepositoryOutcomeUnknown');
    },
  };
  return port;
}
