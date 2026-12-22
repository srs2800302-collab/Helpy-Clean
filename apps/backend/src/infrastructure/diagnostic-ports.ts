import {assertRequestActive} from './request-execution-context.js';
import type {CorePorts} from '../application/domain-core.js';
import type {Diagnostics} from '../application/diagnostics.js';

export function diagnosticPorts(ports:CorePorts,diagnostics:Diagnostics):CorePorts{
  const payment=ports.payments,translation=ports.translation;
  const guarded=async<T>(operation:()=>Promise<T>):Promise<T>=>{
    await assertRequestActive();const value=await operation();await assertRequestActive();return value;
  };
  return {...ports,diagnostics,
    auth:{authenticate:session=>guarded(()=>ports.auth.authenticate(session)),verifyClaim:proof=>guarded(()=>ports.auth.verifyClaim(proof)),...(ports.auth.revokedJournal?{revokedJournal:(session:string)=>guarded(()=>ports.auth.revokedJournal!(session))}:{}),...(ports.auth.notificationEmail?{notificationEmail:(id:string)=>guarded(()=>ports.auth.notificationEmail!(id))}:{})},
    translation:{translate:(text,source,target)=>diagnostics.result('translation','translate',()=>guarded(()=>translation.translate(text,source,target))),detect:text=>diagnostics.result('translation','detect',()=>guarded(()=>translation.detect(text)))},
    textSafety:{inspect:request=>diagnostics.result('text_safety','verify',()=>guarded(()=>ports.textSafety.inspect(request)))},
    photos:{lookup:ids=>diagnostics.result('media','read',()=>guarded(()=>ports.photos.lookup(ids)))},
    notifications:{supportedChannels:ports.notifications.supportedChannels,
      ...(ports.notifications.push?{push:ports.notifications.push}:{}),
      ...(ports.notifications.capability?{capability:(channel:string)=>diagnostics.result('notification','access',()=>guarded(()=>ports.notifications.capability!(channel)))}:{}),
      ...(ports.notifications.reconcile?{reconcile:(delivery:Parameters<NonNullable<typeof ports.notifications.reconcile>>[0])=>diagnostics.result('notification','reconcile',()=>guarded(()=>ports.notifications.reconcile!(delivery)),{event:delivery.eventId,attempt:delivery.id},value=>value==='delivered'?'ok':value==='failed'?'failed':'unknown')}:{}),
      deliver:(delivery,payload)=>diagnostics.result('notification','dispatch',()=>guarded(()=>ports.notifications.deliver(delivery,payload)),{event:delivery.eventId,attempt:delivery.id},value=>value==='failed'?'failed':'ok')},
    payments:{incomingRoute:route=>diagnostics.result('payment','access',()=>guarded(()=>payment.incomingRoute(route))),
      ...(payment.repaymentAction?{repaymentAction:(configuration:Parameters<NonNullable<typeof payment.repaymentAction>>[0])=>diagnostics.result('payment','access',()=>guarded(()=>payment.repaymentAction!(configuration)))}:{}),
      ...(payment.verifyRepayment?{verifyRepayment:(proof:string)=>diagnostics.result('payment','verify',()=>guarded(()=>payment.verifyRepayment!(proof)))}:{}),
      verifyOutcome:proof=>diagnostics.result('payment','verify',()=>guarded(()=>payment.verifyOutcome(proof)),{},value=>value.status==='success'?'ok':value.status==='failed'?'failed':'unknown'),
      payoutDestination:id=>diagnostics.result('payment','access',()=>guarded(()=>payment.payoutDestination(id))),settlementDestination:obligation=>diagnostics.result('payment','access',()=>guarded(()=>payment.settlementDestination(obligation))),
      ...(payment.capabilities?{capabilities:(route:Parameters<NonNullable<typeof payment.capabilities>>[0])=>diagnostics.result('payment','access',()=>guarded(()=>payment.capabilities!(route)))}:{}),
      ...(payment.dispatch?{dispatch:(operation:Parameters<NonNullable<typeof payment.dispatch>>[0])=>diagnostics.result('payment','dispatch',()=>guarded(()=>payment.dispatch!(operation)),{operation:operation.id},value=>value.state==='blocked'?'failed':'unknown')}:{}),
      ...(payment.reconcile?{reconcile:(operation:Parameters<NonNullable<typeof payment.reconcile>>[0],reference:string|null)=>diagnostics.result('payment','reconcile',()=>guarded(()=>payment.reconcile!(operation,reference)),{operation:operation.id},value=>value.state==='blocked'?'failed':'unknown')}:{}),
    },
  };
}
