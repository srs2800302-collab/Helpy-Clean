// Synthetic fixture only; the accepted launch catalogue is never modified.
export function capacityDraft(current,count=50){
  const draft=structuredClone(current);draft.version++;draft.sequence=1;draft.status='draft';
  const category=current.categories.find(value=>value.id==='air'),entity=current.entities.find(value=>value.id==='air-service'),scenario=current.scenarios.find(value=>value.entityId===entity.id);
  for(let index=0;index<count;index++){
    const id=`capacity-${index}`,entityId=`${id}-entity`,scenarioId=`${entityId}:service`,title=`${id}-title`;
    draft.texts.push({id:title,revision:1,meaning:1,editions:Object.fromEntries(['th','ru','en'].map(locale=>[locale,{text:`SYNTHETIC ${locale} ${id}`,revision:1,approvedBy:null}]))});
    draft.categories.push({...category,id,title,order:100+index});draft.entities.push({...entity,id:entityId,categoryId:id,scenarioIds:[scenarioId]});
    draft.scenarios.push({...structuredClone(scenario),id:scenarioId,entityId,form:{...structuredClone(scenario.form),id:`form:${id}`}});
    for(const binding of current.bindings.filter(value=>value.categoryId===category.id))draft.bindings.push({...binding,id:`${id}:${binding.id}`,categoryId:id});
  }
  for(const text of draft.texts)for(const edition of Object.values(text.editions))edition.approvedBy=null;
  return draft;
}
