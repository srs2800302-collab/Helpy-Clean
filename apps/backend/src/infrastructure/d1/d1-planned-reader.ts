import {layout,plans} from './d1-plans.generated.js';
import {admittedRepositoryMetadata,repositoryMetadataSql,RepositoryError} from './d1-atomic-repository.js';
import type {Database} from './d1-atomic-repository.js';
import {materializeEventScope,stateTables} from './d1-projection.js';
import type {Projection,Row,Table} from './d1-projection.js';
import {assertD1Values} from './d1-limits.js';
import {assertRequestActive} from '../request-execution-context.js';

function pair(rows:Projection,row:Row){
  if(row.row_kind!==0&&row.row_kind!==1)throw new RepositoryError();
  const columns=row.row_kind===0?layout.event:layout.repayment;
  const result:Row={};
  if(Object.keys(row).length!==layout.event.length+1)throw new RepositoryError();
  for(let i=0;i<layout.event.length;i++){
    const key=columns[i],value=row['v'+i];
    if(key===undefined){if(value!==null)throw new RepositoryError();continue;}
    if(value===undefined||value!==null&&typeof value!=='string'&&!Number.isSafeInteger(value))throw new RepositoryError();
    result[key]=value;
  }
  rows[row.row_kind===0?'domain_events':'debt_repayments'].push(result);
}

export async function readPlan(db:Database,kind:string,args:Record<string,string|null>){
  await assertRequestActive();
  if(!Object.hasOwn(plans,kind))throw new RepositoryError();
  const entries=Object.entries(plans[kind]!);
  const statements=entries.map(([,sql])=>{
    const values:(string|null)[]=[];
    const bound=sql.replace(/:(actor|target|master|role|chat)\b/g,(_,name:string)=>{
      const value=args[name];if(value===undefined)throw new RepositoryError();
      values.push(value);return '?';
    });
    assertD1Values(values);
    const statement=db.prepare(bound);
    return values.length?statement.bind(...values):statement;
  });
  const result=await db.batch([db.prepare(repositoryMetadataSql),...statements]);
  if(result.length!==entries.length+1||result.some(r=>!r.success))throw new RepositoryError();
  admittedRepositoryMetadata(result[0]!.results,db);
  const rows=Object.fromEntries(stateTables.map(t=>[t,[] as Row[]])) as Projection;
  entries.forEach(([table],i)=>{
    const selected=result[i+1]!.results;
    if(table==='paired')for(const row of selected)pair(rows,row);
    else if(Object.hasOwn(rows,table))rows[table as Table]=selected;
    else throw new RepositoryError();
  });
  if(rows.threshold_history.length)rows.threshold_history=rows.threshold_history.map((r,position)=>{
    if(!Number.isSafeInteger(r.position)||Number(r.position)<0||position&&Number(rows.threshold_history[position-1]!.position)>=Number(r.position))throw new RepositoryError();
    return {...r,position};
  });
  return materializeEventScope(rows);
}
