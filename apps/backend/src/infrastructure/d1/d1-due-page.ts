import type {D1AtomicRepository} from './d1-atomic-repository.js';
import type {BackgroundKey} from '../../application/background-runner.js';

export const deadlineCursor=`WITH page AS MATERIALIZED (
 SELECT job_id,state,active_due_at,active_cycle_index,active_policy_version,selected_master_id
 FROM jobs INDEXED BY jobs_active_due
 WHERE active_due_at IS NOT NULL AND active_due_at<=?1
 AND (active_due_at,job_id)>(?2,?3)
 ORDER BY active_due_at,job_id LIMIT ?5
)
SELECT j.job_id,CASE j.state WHEN 'published' THEN 'publication' ELSE 'reservation' END kind,
 j.active_due_at deadline,j.active_cycle_index cycle_index,j.active_policy_version policy_version,
 CASE WHEN j.state='reserved' THEN j.selected_master_id END master_id,
 COALESCE((SELECT k.event_sequence FROM event_scope k CROSS JOIN domain_events e ON e.event_sequence=k.event_sequence WHERE k.scope_kind=4 AND k.scope_id=j.job_id AND (k.source_mask & 1)<>0 AND e.type='operation:new_job' ORDER BY k.event_sequence LIMIT 1),0)<=?4 AS eligible
 FROM page j ORDER BY j.active_due_at,j.job_id`;

export function duePage(repository:D1AtomicRepository,now:number,key:BackgroundKey|undefined,cap:number){
  const args=[now,key?.[0]??-1,key?.[1]??'',key?.[3]??Number.MAX_SAFE_INTEGER,cap];
  const bound:(number|string)[]=[];
  const sql=deadlineCursor.replace(/\?([1-5])/g,(_,n)=>{bound.push(args[Number(n)-1]!);return '?';});
  return repository.prepare(sql,bound);
}

export function retentionPage(repository:D1AtomicRepository,now:number,key:BackgroundKey|undefined,cap:number){
  const seek=key?'AND fact_id>?':'',args=key?[key[1]]:[];
  // The initial page and its tail are captured by the same D1 batch.
  const tail=key?.[3];
  // An index-only offset probe tests for the (cap + 1)th row without
  // materializing and rescanning the entire sparse set on D1.
  return repository.prepare(`WITH mode AS MATERIALIZED (SELECT EXISTS(
    SELECT 1 FROM retention_records INDEXED BY p01_retention_deadline
    WHERE deadline IS NOT NULL AND deadline<=? LIMIT 1 OFFSET ?) AS dense),
  dense_window AS NOT MATERIALIZED (
    SELECT fact_id,deadline FROM retention_records INDEXED BY sqlite_autoindex_retention_records_1
    WHERE 1=1 ${seek} ORDER BY fact_id LIMIT (SELECT CASE WHEN dense THEN ? ELSE 0 END FROM mode)),
  scanned AS NOT MATERIALIZED (
    SELECT fact_id,deadline FROM dense_window UNION ALL
    SELECT fact_id,deadline FROM retention_records INDEXED BY p01_retention_deadline
    WHERE (SELECT dense FROM mode)=0 AND deadline IS NOT NULL AND deadline<=? ${seek})
  SELECT (SELECT dense FROM mode) AS dense,NULL AS fact_id,NULL AS deadline,NULL AS eligible
  UNION ALL SELECT (SELECT dense FROM mode),s.fact_id,s.deadline,CASE WHEN s.deadline IS NOT NULL AND s.deadline<=?
    AND NOT EXISTS(SELECT 1 FROM domain_events e WHERE e.event_id=substr(s.fact_id,7) AND s.fact_id='audit:'||e.event_id AND e.type='operation:evaluate_retention')
    ${tail===undefined?'':'AND COALESCE((SELECT MIN(event_sequence) FROM event_scope WHERE scope_kind=28 AND scope_id=s.fact_id),0)<=?'} THEN 1 ELSE 0 END
  FROM scanned s ORDER BY fact_id`,[now,cap,...args,cap,now,...args,now,...tail===undefined?[]:[tail]]);
}
