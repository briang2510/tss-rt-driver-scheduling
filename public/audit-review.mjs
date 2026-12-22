// The regional management session authorizes access. Roster selections attribute actions.
export function isChad(name){
 return /^chad kerns$|^kerns, ?chad$/i.test(String(name||'').trim().replace(/\s+/g,' '))
}
export function attendanceItem(x){
 return !!x.attendanceType || ['Approved off','Unapproved off'].includes(x.decision) ||
  /^(Absence on roster|Scheduled shift without matching work|Activity conflicts with reported absence)/i.test(x.reason||'')
}
export function driverReviews(a,changes=[]){
 const byId=new Map()
 for(const d of [...(a.coverage||[]),...(a.exceptions||[])]){
  if(d.id&&d.name&&!byId.has(d.id))byId.set(d.id,{id:d.id,name:d.name,required:[],signed:null})
 }
 for(const [i,x] of (a.exceptions||[]).entries()){
  if(attendanceItem(x)&&byId.has(x.id))byId.get(x.id).required.push({index:i,decision:x.decision,review:null})
 }
 for(const r of changes){
  const entry=a.exceptions?.[r.index],d=byId.get(entry?.id)
  if(r.kind==='schedule'&&d){
   d.signed=null
   let item=d.required.find(e=>e.index===r.index)
   if(!item&&attendanceItem({...entry,decision:r.value})){
    item={index:r.index};d.required.push(item)
   }
   if(item){item.decision=r.value;item.review=null}
  }else if(r.kind==='attendance'&&d&&r.driverId===d.id){
   const item=d.required.find(e=>e.index===r.index)
   if(item){item.review=r;d.signed=null}
  }else if(r.kind==='signoff'){
   const subject=byId.get(r.driverId)
   if(subject?.required.every(e=>e.review))subject.signed=r
  }else if(r.kind==='interval'){
   const name=a.checks?.[r.index]?.name
   for(const person of byId.values())if(!name||person.name===name)person.signed=null
  }else if(r.kind==='note'){
   for(const person of byId.values())person.signed=null
  }
 }
 return [...byId.values()].map(d=>({...d,pending:d.required.filter(x=>!x.review).length}))
}
