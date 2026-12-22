import {reportViewer} from './report-preview.mjs'
import {mountLibrary} from './source-library.mjs'
import {driverReviews,isChad} from './audit-review.mjs'
import {schedule,sorted,fullName,codes,absent,leaveOn,timeOffOn,rotationPlan,today} from './schedule.mjs'
const clean=x=>String(x??'').trim().replace(/\s+/g,' '), key=x=>clean(x).toLowerCase(),
  person=x=>key(x).replace(/^([^,]+), (.+)$/,'$2 $1'), truck=x=>key(x).replace(/^vehicle[- ]/,''),
  uniq=a=>[...new Set(a)], sum=a=>a.reduce((n,v)=>n+v,0), pad=n=>String(n).padStart(2,'0'),
  fail=m=>{throw Error(m)}, esc=x=>String(x??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
export function csv(s){
 const rows=[];let row=[],q=false,v=''
 for(let i=0;i<s.length;i++){
  const c=s[i]
  if(c==='"'){if(q&&s[i+1]==='"'){v+=c;i++}else q=!q}
  else if(!q&&(c===','||c==='\n')){row.push(clean(v));v='';if(c==='\n'){rows.push(row);row=[]}}
  else v+=c
 }
 if(q)fail('Unclosed CSV quote')
 if(row.length||v)rows.push([...row,clean(v)])
 return rows
}
// Read values only. Never execute formulas or resolve external workbook links.
async function workbook(file){
 const b=new Uint8Array(await file.arrayBuffer()),d=new DataView(b.buffer),u=i=>d.getUint16(i,true),l=i=>d.getUint32(i,true),decode=b=>new TextDecoder().decode(b)
 let p=b.length-22
 while(p>=0&&l(p)!==0x06054b50)p--
 if(p<0)fail('Invalid XLSX. Save as CSV and retry.')
 const files=new Map(),count=u(p+10);p=l(p+16)
 for(let i=0;i<count;i++){
  const n=u(p+28),path=decode(b.slice(p+46,p+46+n)),a=l(p+42),start=a+30+u(a+26)+u(a+28)
  files.set(path,[start,l(p+20),u(p+10)])
  p+=46+n+u(p+30)+u(p+32)
 }
 let remaining=96000000
 async function xml(path){
  const [start,size,method]=files.get(path)
  let stream=new Blob([b.slice(start,start+size)]).stream()
  if(method===8)stream=stream.pipeThrough(new DecompressionStream('deflate-raw'))
  else if(method)fail('Unsupported Excel compression')
  let parts=[]
  for await(const part of stream){if((remaining-=part.length)<0)fail('Workbook too large. Split by date.');parts.push(part)}
  const doc=new DOMParser().parseFromString(await new Blob(parts).text(),'application/xml')
  if(doc.querySelector('parsererror'))fail('Invalid worksheet')
  return doc
 }
 const strings=files.has('xl/sharedStrings.xml')?[...(await xml('xl/sharedStrings.xml')).querySelectorAll('si')].map(s=>s.textContent):[]
 if(files.has('xl/workbook.xml')&&/^(1|true)$/.test((await xml('xl/workbook.xml')).querySelector('workbookPr')?.getAttribute('date1904')))fail('1904 workbook dates require CSV export')
 const sheets=[]
 for(const name of files.keys())if(/^xl\/worksheets\/sheet\d+\.xml$/.test(name)){
  const doc=await xml(name),rows=[]
  for(const r of doc.querySelectorAll('row')){
   const row=[]
   for(const c of r.querySelectorAll('c')){
    const col=[...c.getAttribute('r').replace(/\d/g,'')].reduce((a,b)=>26*a+b.charCodeAt(0)-64,0)
    if(col>16384)fail('Invalid column')
    const v=c.querySelector('v')?.textContent??c.textContent
    row[col-1]=clean(c.getAttribute('t')==='s'?strings[+v]:v)
   }
   rows.push(row)
  }
  sheets.push(rows)
 }
 return sheets
}
const zone=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'})
const local=t=>zone.format(t*1000), date=t=>local(t).slice(0,10), hour=t=>+local(t).slice(11,13)
function easternCandidates(input){
 let s=clean(input),z=s.match(/ E([DS])T$/i)?.[1]?.toUpperCase()
 s=s.replace(/ E[DS]T$/i,'')
 const wall=/^\d+(\.\d+)?$/.test(s)?Math.round((+s-25569)*86400):Date.parse(s+' UTC')/1000
 if(!Number.isFinite(wall))fail('Unrecognized date or time '+input)
 const iso=new Date(wall*1000).toISOString().slice(0,19).replace('T',' ')
 const times=(z?[z==='D'?4:5]:[4,5]).map(h=>wall+h*3600).filter(t=>local(t)===iso)
 if(!times.length)fail('Invalid Eastern time or offset '+input+' — check the clock change and time zone')
 return times
}
export function stamp(input){
 const times=easternCandidates(input)
 if(times.length!==1)fail('Missing or ambiguous Eastern time '+input+' — supply EST or EDT')
 return times[0]
}
// Keep elapsed-time calculations on instants. Show the offset only when a wall time repeats.
function displayTime(t){
 const value=local(t)
 if(value.slice(11,13)!=='01')return value
 if(local(t+3600)===value)return value+' EDT'
 if(local(t-3600)===value)return value+' EST'
 return value
}
function tripTimes(trip,get,unresolved){
 const starts=easternCandidates(get('start time')),ends=easternCandidates(get('end time'))
 if(starts.length===1&&ends.length===1){
  if(ends[0]<starts[0])fail('Trip ends before start')
  trip.start=starts[0];trip.end=ends[0]
  return
 }
 const raw=get('duration (minutes)')
 if(!/^\d+(?:\.\d+)?$/.test(raw))fail('Repeated Eastern hour. Supply Duration (minutes) or explicit EDT and EST times.')
 const options=[]
 // Minute-only wall times and the rounded duration can disagree by one minute.
 for(const start of starts)for(const end of ends){
  if(end>=start&&Math.abs((end-start)/60-Number(raw))<=1)options.push({start,end})
 }
 if(!options.length)fail('Repeated Eastern hour conflicts with trip duration. Confirm the original EDT and EST times.')
 const basis='reported duration '+raw+' min'
 if(options.length===1)Object.assign(trip,options[0],{dstBasis:basis})
 else unresolved.push({trip,options,basis})
}
function resolveTripHours(trips,unresolved){
 if(!unresolved.length)return
 // A trip spanning the rollback occupies part of both 1 a.m. hours. Use it
 // only if the same truck, driver and adjoining stop corroborate the choice.
 const anchors=trips.filter(x=>x.dstBasis&&x.end>x.start&&local(x.start+3600)===local(x.start)&&local(x.end-3600)===local(x.end))
 const known=x=>!!x&&!['-','unassigned','unknown','n/a','none'].includes(key(x))
 for(const {trip,options,basis} of unresolved){
  const related=anchors.filter(a=>known(trip.name)&&known(trip.vehicle)&&a.name===trip.name&&a.vehicle===trip.vehicle&&
   options.some(p=>p.start<a.end&&p.end>a.start))
  const valid=options.filter(p=>!related.some(a=>p.start<a.end&&p.end>a.start))
  const match=valid.length===1&&related.find(a=>
   (a.end<=valid[0].start&&known(a.loc)&&key(a.loc)===key(trip.from))||
   (a.start>=valid[0].end&&known(a.from)&&key(a.from)===key(trip.loc)))
  if(!match)fail(trip.src+' • Repeated Eastern hour cannot be resolved from trip duration and vehicle history. Confirm EDT or EST for this trip.')
  Object.assign(trip,valid[0],{dstBasis:basis+' and same truck, driver and stop at '+match.src.slice(match.src.lastIndexOf(' · row ')+3)})
 }
}
function dstText(t){
 return t.src+' — '+displayTime(t.start)+' to '+displayTime(t.end)+' (inferred from '+t.dstBasis+')'
}
function onDate(day,v){
 if(/^\d+(\.\d+)?$/.test(v))return stamp(+v<1?(/^\d+$/.test(day)?+day:Date.parse(day+' UTC')/86400000+25569)+(+v):v)
 return stamp((/^\d{1,2}:/.test(v)?(/^\d+$/.test(day)?new Date((day-25569)*86400000).toISOString().slice(0,10)+' ':day+' '):'')+v)
}
export async function read(file,kind){
 const sheets=/\.xlsx$/i.test(file.name)?await workbook(file):[csv(await file.text())]
 const data=[],unresolved=[]
 let recognized=false
 for(const [sheet,rows] of sheets.entries()){
  const i=rows.findIndex(row=>row.map(key).includes(kind==='eld'?'status':'end location'))
  if(i<0)continue
  const h=rows[i].map(key)
  for(const col of (kind==='eld'?['driver','date','status','start time','end time']:['driver','start time','end time','end location','asset']))if(!h.includes(col))fail('Missing column '+col)
  recognized=true
  let driver='',day='',vehicle=''
  for(let j=i+1;j<rows.length;j++){
   const row=rows[j],get=k=>clean(row[h.indexOf(k)]),src=file.name+(sheets.length>1?' · worksheet '+(sheet+1):'')+' · row '+(j+1)
   if(!row.some(Boolean))continue
   try{
    if(kind==='trip'){
     const trip={name:person(get('driver')),vehicle:truck(get('asset')),loc:get('end location'),from:get('start location'),src}
     tripTimes(trip,get,unresolved)
     data.push(trip)
     continue
    }
    const type=key(get('entry type'))
    if(type==='overview'){driver=get('driver');day=get('date');vehicle=get('vehicles');continue}
    if(type&&type!=='status change')fail('Unknown ELD row '+type)
    const use=(v,f)=>v&&v!=='-'?v:f
    const name=person(use(get('driver'),driver)),dt=use(get('date'),day)
    if(!name||!dt)fail('Missing driver or date')
    const status=get('status').toUpperCase().replace(/\s*\(ELD\)$/,'')
    if(!['ON DUTY','DRIVING','OFF DUTY','SLEEPER BERTH','YARD MOVE','PERSONAL CONVEYANCE'].includes(status))fail('Unknown status '+status)
    const start=onDate(dt,get('start time'))
    let end=onDate(/^12:00:00 AM/.test(get('end time'))&&get('duration')!=='0:00:00'?new Date(Date.parse(date(start))+86400000).toISOString().slice(0,10):dt,get('end time'))
    if(end<start||end===start&&/^2[345]:/.test(get('duration'))){
     if(!/^12:00(:00)? AM|^0:00|^0$/.test(get('end time')))fail('End before start. Check the ELD date.')
     const next=new Date(Date.parse(date(start))+86400000).toISOString().slice(0,10)
     end=onDate(next,get('end time'))
    }
    if(end<start)fail('Invalid end time')
    data.push({name,start,end,status,loc:get('log location'),remark:get('remark'),vehicle:use(get('vehicles'),vehicle),src})
   }catch(e){fail(src+' • '+e.message)}
  }
 }
 resolveTripHours(data,unresolved)
 if(!data.length&&!(recognized&&kind==='trip'))fail(file.name+' • No matching '+kind+' rows. Use Samsara Hours of Service or Trip History.')
 return data
}

const active=r=>['ON DUTY','DRIVING','YARD MOVE'].includes(r.status)
function distinct(rows){
 const map=new Map()
 for(const {src,dstBasis,...r} of rows){
  const id=JSON.stringify(r)
  if(dstBasis&&map.has(id))continue
  map.set(id,dstBasis?{...r,src,dstBasis}:{...r,src})
 }
 return [...map.values()].sort((a,b)=>a.start-b.start||a.end-b.end)
}
export function audit(eld,trips,state,shop,rest=6){
 const all=distinct(trips), out=[],used=new Set(),locations=shop.split(';').map(key).filter(Boolean)
 if(!locations.length)fail('Enter the exact shop name from Trip History.')
 const atShop=v=>locations.includes(key(v))
 const groups=new Map(),byVehicle=new Map(),byName=new Map()
 for(const t of all)for(const [idx,id] of [[byName,t.name],[byVehicle,t.vehicle]]){
  if(!idx.has(id))idx.set(id,[])
  idx.get(id).push(t)
 }
 const uniqueLogs=distinct(eld)
 for(const r of uniqueLogs){
  if(!groups.has(r.name))groups.set(r.name,[])
  groups.get(r.name).push(r)
 }
 for(const [name,logs] of groups){
  const roster=state.drivers.filter(d=>person(d.first+' '+d.last)===name)
  const own=byName.get(name)||[]
  let begin=-1,last=-1
  function finish(){
   const first=logs[begin],final=logs[last],next=logs.slice(last+1).find(r=>r.status==='OFF DUTY'||active(r))
   const start=first.start,end=next?.status==='OFF DUTY'?next.start:final.end
   const block=logs.slice(begin,last+1),flags=[]
   let valid=true
   function issue(s){valid=false;flags.push(s)}
   if(first.status!=='ON DUTY'||(!begin&&local(start).endsWith('00:00:00')))issue('Start uncertain')
   if(next?.status!=='OFF DUTY'||next.start!==final.end)issue('Final Off Duty missing or inconsistent')
   if(begin&&logs[begin-1].end!==start)issue('ELD gap or overlap at start')
   for(let i=1;i<block.length;i++)if(block[i].start!==block[i-1].end)issue('ELD gap or overlap')
   const workDay=date(start),driver=roster.length===1?roster[0]:null
   const plan=driver?schedule(driver,workDay,state.overrides):null
   const inferred=hour(start)<11?'D':'N'
   const shift=['N','D'].includes(plan?.code)?plan.code:inferred
   if(!driver)flags.push(roster.length?'Duplicate roster name':'No roster match')
   if(!['D','N'].includes(plan?.code))flags.push('Shift inferred from start'+(plan?' • schedule '+plan.code:''))
   else if(inferred!==shift)flags.push('Check scheduled shift')
   const travel=own.filter(t=>t.start<end&&t.end>=start)
   travel.forEach(t=>used.add(t))
   if(travel.some(t=>t.dstBasis))flags.push('Clock change • inferred trip offsets')
   const vehicles=uniq(travel.map(t=>t.vehicle).filter(Boolean))
   const notes=uniq(block.map(r=>r.remark).filter(r=>r&&r!=='-'))
   const lastTrip=travel.at(-1),returns=travel.filter(t=>atShop(t.loc))
   if(returns.some(t=>travel.indexOf(t)<travel.length-1))flags.push('Left again after shop return')
   if(vehicles.length>1)flags.push('Truck change')
   if(plan?.truck&&vehicles.some(v=>truck(plan.truck)!==v))flags.push('Schedule truck differs')
   if(vehicles.some(v=>byVehicle.get(v).some(t=>t.name!==name&&t.vehicle===v&&t.start<end+3600&&t.end>start-3600)))flags.push('Shared truck • check handoff')
   if(block.some((r,i)=>r.status==='OFF DUTY'&&active(block[i+1]||{})&&r.end-r.start<=300))flags.push('Back on duty within 5 min')
   if(end-start>16*3600)flags.push('Check shift boundaries')
   let match=valid,tripConflict=false
   function conflict(s){match=false;tripConflict=true;flags.push(s)}
   if(!lastTrip)conflict('No matching trips')
   else{
    if(!lastTrip.vehicle)conflict('Missing truck')
    if(!atShop(lastTrip.loc)){match=false;flags.push('Final shop return unverified')}
    if(roster.length>1)conflict('Ambiguous roster match')
    if(lastTrip.end>end||travel.some(t=>t.start<start-60))conflict('Trip outside ELD span')
    if(travel.some(t=>!t.vehicle||t.vehicle==='-'||t.start===t.end))conflict('Missing unit or zero-length trip')
    if(travel.some((t,i)=>i&&t.start<travel[i-1].end))conflict('Trip overlap')
    if(travel.some(t=>byVehicle.get(t.vehicle).some(o=>o.name!==name&&o.vehicle===t.vehicle&&o.start<t.end&&o.end>t.start)))conflict('Conflicting vehicle use')
    if(vehicles.some(id=>byVehicle.get(id).some(t=>(!t.name||['-','unassigned','unknown'].includes(t.name))&&t.start<end&&t.end>start)))conflict('Unassigned movement')
    if(block.some(r=>r.status==='DRIVING'&&(r.start>lastTrip.end+60||r.end>lastTrip.end+600)))conflict('Later ELD driving')
    const units=uniq(block.flatMap(r=>r.vehicle.split(/[,;]/).map(truck)).filter(v=>v&&v!=='-'))
    if(units.length&&!units.includes(lastTrip.vehicle))conflict('ELD and trip truck differ')
   }
   const arrival=match?lastTrip.end:null,after=match?end-arrival:null
   const on=match?sum(block.filter(r=>r.status==='ON DUTY').map(r=>Math.max(0,Math.min(end,r.end)-Math.max(arrival,r.start)))):null
   const target=stamp((shift==='N'?new Date(Date.parse(workDay)+86400000).toISOString().slice(0,10):workDay)+(shift==='N'?' 05:00:00':' 17:00:00'))
   if(match&&arrival<target&&Math.abs(end-target)<=900)flags.push('Early return • off within 15 min of '+(shift==='N'?'05:00':'17:00'))
   const assignment=plan?.padMode==='multiple'?'':key(plan?.pad)
   out.push({name,workDay,shift,assignment,scheduled:plan?.code===shift,target,tripConflict,observedEnd:end,start,end:valid?end:null,arrival,after,on,span:valid?end-start:null,vehicles,flags:uniq(flags),notes,
    evidence:[...block,...(next?[next]:[]),...travel].sort((a,b)=>a.start-b.start)})
  }
  for(const [i,r] of logs.entries())if(active(r)){
   if(begin>=0&&(r.start-logs[last].end>=rest*3600||r.start-logs[i-1].end>=rest*3600)){finish();begin=-1}
   if(begin<0)begin=i
   last=i
  }
  if(begin>=0)finish()
 }
 return {out:out.sort((a,b)=>a.start-b.start),unmatched:all.filter(t=>!used.has(t)),duplicates:eld.length-uniqueLogs.length+trips.length-all.length}
}


const duration=n=>n==null?'—':Math.floor(Math.round(n)/3600)+':'+pad(Math.floor(Math.round(n)/60)%60)+':'+pad(Math.round(n)%60)
const clock=(t,d)=>t==null?'—':(date(t)===d?'':date(t).slice(5)+' ')+displayTime(t).slice(11)
const display=s=>esc(s.replace(/\b[a-z]/g,v=>v.toUpperCase()))
const table=(heads,rows)=>'<div class="scroll"><table><thead><tr>'+heads.split('|').map(t=>'<th>'+t+'</th>').join('')+'</tr></thead><tbody>'+rows.map(r=>'<tr>'+r.map(c=>'<td>'+c+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>'
const total=(rows,k)=>rows.some(r=>r[k]!=null)?duration(sum(rows.map(r=>r[k]??0))):'—'
const avg=rows=>rows.length?duration(sum(rows.map(r=>r.after))/rows.length):'—'
// Intersect review windows with recorded ON DUTY only. Adjacent ranges share no seconds.
export function unionSeconds(ranges){
 let end=-Infinity,total=0
 for(const [a,b] of [...ranges].sort((x,y)=>x[0]-y[0])){
  total+=Math.max(0,b-Math.max(a,end));end=Math.max(b,end)
 }
 return total
}
export function inspectShift(r,config={},reviews=new Map()){
 const {pre=45,gap=90,location=30,post=20,edge=30,sites='',watch=''}=config
 const list=v=>v.split(/[;\n]/).map(key).filter(Boolean)
 const known=list(sites),check=list(watch)
 const logs=r.evidence.filter(x=>x.status),trips=r.evidence.filter(x=>!x.status)
 const items=[],duty=logs.filter(x=>x.status==='ON DUTY')
 const intersect=(a,b,rows)=>rows.map(x=>[Math.max(a,x.start),Math.min(b,x.end)]).filter(([s,e])=>e>s)
 const refs=rows=>uniq(rows.map(x=>x.src)).join(' • ')
 const add=(kind,a,b,text,rows,eligible=false,flag=true)=>{
  if(b<a)return
  const id=JSON.stringify([r.name,r.start,kind,a,b])
  const parts=intersect(a,b,duty),seconds=unionSeconds(parts)
  const linked=logs.filter(x=>x.start<b&&x.end>a)
  const remarks=uniq(linked.map(x=>x.remark).filter(v=>v&&v!=='-'))
  const evidence=refs([...rows,...linked])
  const review=reviews.get(id)||{}
  const count=eligible&&flag&&r.end!==null&&seconds>0
  items.push({id,kind,a,b,seconds,parts,flag,count,text:text+(remarks.length?' Log remarks — '+remarks.join(' • ')+'.':''),evidence,review})
 }
 const first=trips[0],last=trips.at(-1)
 const reliable=r.end!==null&&!r.tripConflict
 const missing=!first||r.tripConflict||r.end===null
 const noTrip=!first&&r.end!==null?unionSeconds(intersect(r.start,r.end,duty)):null
 if(missing){
  add('Record reconciliation',r.start,r.end??r.observedEnd,
   (!first?'No driver-attributed trip was matched. ':'')+r.flags.join(' • ')+'. Check file coverage, vehicle assignment and dispatch records. Excluded from review hours.',r.evidence)
 }else{
  const gapWindow=(kind,a,b,loc,rows,limit,sentence,eligible=true)=>{
   const elapsed=b-a
   if(elapsed<0)return
   const hasMovement=logs.some(x=>['DRIVING','YARD MOVE','PERSONAL CONVEYANCE'].includes(x.status)&&Math.min(b,x.end)-Math.max(a,x.start)>60)
   const category=!loc||loc==='-'?'Location missing':check.includes(key(loc))?'Review location':known.includes(key(loc))?'Listed work site':'Unclassified location'
   const label=loc&&loc!=='-'?' '+category+' — '+loc+'.':' No location supplied.'
   const locFlag=category!=='Listed work site'&&elapsed>location*60&&!['Shop return','Before first trip'].includes(kind)
   const flagged=elapsed>limit*60||locFlag||hasMovement||!eligible
   add(kind,a,b,sentence+label+(hasMovement?' ELD movement overlaps the gap. Reconcile trip coverage before counting time.':'')+
    (locFlag?' Verify the stop purpose with dispatch.':'')+(!eligible?' Verify the next assignment or missing return.':''),
    rows,eligible&&!hasMovement,flagged)
  }
  gapWindow('Before first trip',r.start,Math.max(first.start,r.start),first.from,[first],pre,'The first attributed trip began '+duration(Math.max(0,first.start-r.start))+' after the shift started.')
  for(let i=1;i<trips.length;i++){
   const a=trips[i-1],b=trips[i],same=!!key(a.loc)&&key(a.loc)!=='-'&&key(a.loc)===key(b.from)&&a.vehicle===b.vehicle&&!!a.vehicle
   gapWindow('Between trips',a.end,b.start,a.loc,[a,b],gap,'No attributed trip appears between these events. '+(same?'Both endpoints list the same location and truck.':'The next trip starts at '+(b.from||'an unknown location')+' on unit '+(b.vehicle||'unknown')+'. Check the handoff or location change.'),same)
  }
  if(r.arrival!=null)gapWindow('Shop return',r.arrival,r.end,last.loc,[last],post,'Final Off Duty followed the shop arrival by '+duration(r.after)+'.')
  else gapWindow('Other final stop',last.end,r.end,last.loc,[last],gap,'The final trip ended outside the matched shop list.',false)
 }
 for(let i=0;i<logs.length-1;i++){
  const x=logs[i],y=logs[i+1]
  if(x.status==='OFF DUTY'&&active(y)&&x.end===y.start&&x.end-x.start<=300)
   add('Brief Off Duty interval',x.start,x.end,'Duty resumed after '+duration(x.end-x.start)+'. Confirm the change against the log and dispatch history.',[x,y])
 }
 for(const t of trips)for(const x of logs){
  if(!['OFF DUTY','SLEEPER BERTH'].includes(x.status))continue
  const a=Math.max(t.start,x.start),b=Math.min(t.end,x.end)
  if(b>a)add('Trip during rest',a,b,'Unit '+(t.vehicle||'unknown')+' has a trip overlapping '+x.status+'. Check timestamp precision and driver attribution.',[t,x])
 }
 if(r.scheduled&&r.end!=null){
  const startPlan=stamp(r.workDay+(r.shift==='N'?' 17:00:00':' 05:00:00'))
  const endPlan=r.target
  if(startPlan-r.start>edge*60)add('Early start',r.start,Math.min(startPlan,r.end),'The shift began before the standard '+clock(startPlan,r.workDay)+' start. Confirm any approved change.',[logs[0]])
  if(r.end-endPlan>edge*60)add('Late finish',Math.max(endPlan,r.start),r.end,'The shift ended after the standard '+clock(endPlan,r.workDay)+' finish. Confirm any approved extension.',[logs.at(-1)])
 }
 const screened=items.filter(x=>x.count)
 const open=screened.filter(x=>!['Work verified','Record corrected','Resolved'].includes(x.review.status)||!clean(x.review.note))
 return {items,noTrip,review:missing?null:unionSeconds(screened.flatMap(x=>x.parts)),open:missing?null:unionSeconds(open.flatMap(x=>x.parts)),
  pre:reliable&&first?Math.max(0,first.start-r.start):null,between:reliable&&first?sum(trips.slice(1).map((x,i)=>x.start-trips[i].end)):null}
}

export const driverName=d=>person(d.first+' '+d.last)
const plusDay=d=>new Date(Date.parse(d)+86400000).toISOString().slice(0,10)
export function reconcile(state,logs,trips,out,{mode,driver,from,to}){
 const roster=state.drivers.filter(d=>mode!=='one'||d.id===driver)
 const names=new Set(),exceptions=[],coverage=[],matched=new Set(),byName=new Map()
 for(const list of [logs,trips,out])for(const row of list){
  if(!byName.has(row.name))byName.set(row.name,{logs:[],trips:[],out:[]})
  byName.get(row.name)[list===logs?'logs':list===trips?'trips':'out'].push(row)
 }
 const pair=['D','N'].includes(mode)
 for(const d of roster){
  const name=driverName(d),earliest=[d.start,d.anchor,from].filter(Boolean).sort().at(-1)
  const data=byName.get(name)||{logs:[],trips:[],out:[]}
  const duplicate=state.drivers.some(o=>o.id!==d.id&&driverName(o)===name)
  let days=0,expected=0,recorded=0,firstChecked=''
  if(!d.anchor&&earliest<=to&&(!pair||mode===d.shift)&&(!d.terminated||d.terminated>earliest)){
   exceptions.push({name,id:d.id,date:earliest,shift:d.shift,code:'—',reason:'Missing roster anchor',options:['Schedule correction','Data unavailable'],source:'Driver roster'})
   names.add(name)
  }
  for(let day=earliest;d.anchor&&day<=to&&(!d.terminated||day<d.terminated);day=plusDay(day)){
   const plan=schedule(d,day,state.overrides)
   if(plan.code==='X')continue
   const shift=[plan.code,plan.underlyingCode].find(c=>['D','N'].includes(c))||d.shift
   if(pair&&shift!==mode)continue
   const anchor=rotationPlan(d,day).anchor
   if(day<anchor)continue
   firstChecked||=day;days++;names.add(name)
   const work=['D','N','T','A'].includes(plan.code),absence=absent(state,d.id,day)||plan.code==='A'
   const reported=state.absences?.[d.id+'|'+day]
   const authorized=leaveOn(d,day)?'Approved leave':timeOffOn(d,day)||plan.code==='P'?'Approved time off':''
   const reportedType=reported?.active&&['Called off','No call / no show','Excused absence','Unexcused absence'].includes(reported.reason)?reported.reason:'Reported absence'
   const scheduled=shift==='N'?'17:00':'05:00',start=stamp(day+' '+scheduled),end=stamp((shift==='N'?plusDay(day):day)+(shift==='N'?' 05:00':' 17:00'))
   const rows=data.out.filter(r=>r.workDay===day)
   const events=data.logs.filter(x=>x.start<end&&x.end>start),moves=data.trips.filter(t=>t.start<end&&t.end>start)
   const hasActivity=rows.length>0||events.some(active)||moves.length>0
   if(work)expected++
   if(!duplicate)for(const r of rows){matched.add(r);r.shift=shift;r.assignment=plan.padMode==='multiple'?'':key(plan.pad)}
   if(rows.length&&!duplicate)recorded++
   const full=unionSeconds(events.map(x=>[Math.max(start,x.start),Math.min(end,x.end)]))===end-start
   let reason='',options=['Schedule correction','Data unavailable']
   if(duplicate)reason='Duplicate name • identity cannot be resolved'
   else if(!hasActivity&&(work||absence)){
    reason=(absence?'Absence on roster':'Scheduled shift without matching work')+(full?' • rest statuses cover shift':' • incomplete ELD coverage')
    options=['Approved off','Unapproved off','Schedule correction','Verified work','Data unavailable']
   }else if(hasActivity&&(!work||absence)){
    reason='Activity conflicts with '+(absence?'reported absence':codes[plan.code]||plan.code)
    options=['Verified work','Schedule correction','Data unavailable']
   }else if(hasActivity&&!rows.length){
    reason='Activity in shift window without matched shift start'
    options=['Verified work','Schedule correction','Data unavailable']
   }else if(rows.some(r=>r.end==null||r.flags.includes('Check scheduled shift'))||rows.length>1){
    reason='Check incomplete, multiple or shifted duty records'
    options=['Verified work','Schedule correction','Data unavailable']
   }
   if(reason){
    let attendanceType=''
    const sources=['Roster • '+(codes[plan.code]||plan.code)]
    if(authorized)sources.push(authorized+' on time-off roster')
    if(absence){
     attendanceType=reportedType
     sources.push((reported?.active?'Attendance record':'Schedule override')+' • '+reportedType+(reported?.active&&reported.at?' • '+eastern(reported.at):''))
     reason=reportedType+(authorized?' • '+authorized+' also recorded':'')+' • '+reason
    }else if(work&&!hasActivity&&!authorized){
     attendanceType=full?'Possible missed shift':'Incomplete records'
     reason=attendanceType+' • '+reason
    }
    if(!attendanceType&&work&&!rows.length&&!authorized)attendanceType='Unmatched activity'
    if(duplicate)options=['Schedule correction','Data unavailable']
    const evidence=uniq([...events,...moves,...rows.flatMap(r=>r.evidence)].map(e=>e.src))
    exceptions.push({name,id:d.id,date:day,anchor,shift,code:plan.code,reason,options,attendanceType,
     source:[...sources,evidence.join(' • ')||'No matching export events'].join(' • ')})
   }
  }
  if(days)coverage.push({name,id:d.id,first:firstChecked,days,expected,recorded,anchor:d.anchor})
 }
 const registered=new Set(state.drivers.map(driverName))
 const unknown=uniq([...logs,...trips].filter(x=>x.name&&!registered.has(x.name)&&date(x.start)>=from&&date(x.start)<=to).map(x=>x.name))
 return {exceptions,coverage,names:[...names],out:out.filter(r=>matched.has(r)),unknown}
}

// Store only structured print content. Rebuild text and approved formatting without importing markup or attributes.
const printTags=new Set('h1 h2 h3 p strong b em small div dl dt dd table thead tbody tr th td br span'.split(' '))
function serializeReport(node){
 if(node.nodeType===3)return node.textContent
 const tag=node.localName,style=['sign','exhibit','entry','scroll'].includes(node.className)?node.className:''
 if(!printTags.has(tag))return node.textContent
 return [tag,style,...Array.from(node.childNodes,serializeReport)]
}
function renderNode(n,depth=0){
 if(typeof n==='string')return esc(n)
 if(!Array.isArray(n)||depth>30||!printTags.has(n[0]))fail('Invalid archived report format')
 const [tag,style,...children]=n
 if(tag==='br')return '<br>'
 const attr=['sign','exhibit','entry','scroll'].includes(style)?' class="'+style+'"':''
 return '<'+tag+attr+'>'+children.map(x=>renderNode(x,depth+1)).join('')+'</'+tag+'>'
}
async function snapshot(el){
 return pack(Array.from(el.childNodes,serializeReport))
}
async function pack(data){
 const raw=JSON.stringify(data)
 const bytes=new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer())
 let binary=''
 for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192))
 return btoa(binary)
}
async function restore(blob){
 return (await unpack(blob)).map(x=>renderNode(x)).join('')
}
async function unpack(blob){
 const bytes=Uint8Array.from(atob(blob),c=>c.charCodeAt(0))
 const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
 let size=0,parts=[]
 for await(const part of stream){size+=part.length;if(size>64000000)fail('Report exceeds the viewer size limit');parts.push(part)}
 return JSON.parse(await new Blob(parts).text())
}
function eastern(iso){return new Date(iso).toLocaleString('en-US',{timeZone:'America/New_York',timeZoneName:'short'})}
const reviewerText=m=>esc(m.name+' • '+m.title)
function legacyReport(a){
 const t=a.totals
 return '<h1>Historical audit summary</h1><p><strong>Limited record.</strong> This audit predates report archiving. The original layout, complete trip details and exhibits cannot be reproduced from the saved fields. Consult the original signed packet and exports.</p>'+
 '<h3>1. Recorded totals</h3>'+table('Shifts|Matched returns|Shift time|Review hours|Open at filing',[[t.shifts,t.matched,t.span,t.review,t.open].map(esc)])+
 '<h3>2. Roster decisions at filing</h3>'+(a.exceptions.length?table('Date|Driver|Exception|Decision|Evidence',a.exceptions.map(x=>[x.date,x.name,x.reason,x.decision,x.note].map(esc))):'<p>No schedule exceptions recorded.</p>')+
 '<h3>3. Interval findings at filing</h3>'+(a.checks.length?table('Driver|Check|Start and end (Eastern)|Status and note',a.checks.map(x=>[esc(x.name),esc(x.kind),displayTime(x.start)+' – '+displayTime(x.end),esc((x.review?.status||'Pending')+' • '+(x.review?.note||''))])):'<p>No interval findings recorded.</p>')+
 '<p>Screened time does not establish whether work occurred, wages were paid or an entry was intentional.</p>'
}
function reviewBadge(d){
 return d.signed?'<strong class="done">Reviewed</strong><small>'+esc(eastern(d.signed))+'</small>':'<strong class="waiting">Pending</strong>'+(d.pending?'<small>'+d.pending+(d.pending===1?' attendance entry':' attendance entries')+'</small>':'')
}
function itemName(a,kind,i,driverId){
 if(kind==='signoff')return 'Driver audit reviewed • '+clean(driverReviews(a).find(d=>d.id===driverId)?.name||driverId).replace(/\b[a-z]/g,v=>v.toUpperCase())
 if(kind==='attendance')return 'Attendance review • '+itemName(a,'schedule',i)
 if(kind==='note')return 'Report correction'
 if(kind==='review')return 'Management review'
 if(kind==='schedule'){const e=a.exceptions[i];return e.date+' • '+clean(e.name).replace(/\b[a-z]/g,v=>v.toUpperCase())+' • '+e.reason}
 const c=a.checks[i];return displayTime(c.start)+' • '+clean(c.name).replace(/\b[a-z]/g,v=>v.toUpperCase())+' • '+c.kind
}
function originalDecision(a,kind,i){
 if(kind==='schedule')return a.exceptions[i].decision
 if(kind==='interval')return a.checks[i].review?.status||'Pending'
 return ''
}
function archivePacket(a,original,revisions){
 const stamp='<p><strong>Audit '+esc(a.id)+'</strong> • '+esc(a.scope)+' • '+esc(a.from)+' through '+esc(a.to)+'</p>'+
 '<small>Prepared by '+reviewerText(a.reviewer)+' • Roster version '+esc(a.version)+'</small>'+
 (a.draft?'<strong>Draft • Awaiting review</strong>':'<small>Filed '+esc(eastern(a.saved))+' by '+reviewerText(a.lastEditor||a.reviewer)+'</small>')
 let supplement=''
 if(revisions.length){
  const previous=new Map()
  const timeline=revisions.map(r=>{
   const id=r.kind+':'+r.index+(r.kind==='signoff'?':'+r.driverId:'')
   const prior=previous.get(id)??originalDecision(a,r.kind,r.index)
   previous.set(id,r.value)
   return '<div class="entry"><strong>Revision '+esc(r.revision)+' • '+esc(itemName(a,r.kind,r.index,r.driverId))+'</strong><small>'+esc(eastern(r.saved))+' • '+reviewerText(r.reviewer)+'</small>'+
    (prior?'<p>Previous entry — '+esc(prior)+'</p>':'')+'<p><strong>Recorded entry</strong> — '+esc(r.value)+'</p><p>Reason and evidence — '+esc(r.reason)+'</p></div>'
  })
  const current=a.checks.map((x,i)=>({...x,status:previous.get('interval:'+i)||x.review?.status||'Pending'}))
  const open=current.filter(x=>!['Work verified','Record corrected','Resolved'].includes(x.status))
  const seconds=sum(open.filter(x=>x.count).map(x=>x.on))
  const decisions=a.exceptions.map((x,i)=>previous.get('schedule:'+i)||x.decision)
  const counts=uniq(decisions).map(k=>esc(k)+' • '+decisions.filter(x=>x===k).length).join(' &nbsp; | &nbsp; ')
  supplement='<h1>Management review and corrections</h1>'+stamp+'<h3>Revision '+revisions.length+' • Current review status</h3>'+
   '<p>'+open.length+' of '+current.length+' flagged intervals remain open. '+(a.totals.review==='—'?'Review time unavailable.':'Open On Duty time from counted intervals is '+duration(seconds)+'.')+' The latest decision for each item applies. The following original report retains the values at filing.</p>'+
   (counts?'<p><strong>Current schedule decisions</strong> &nbsp; '+counts+'</p>':'')+
   '<p>Corrections document management decisions. Changes to source entries or time calculations require a new audit with corrected exports. Reviewer names are selected under the regional management login.</p>'+
   timeline.reverse().join('')+'<div class="sign"><p>Reviewed by ______________________________ Date _________________</p></div><div class="exhibit"><strong>ORIGINAL RECORD • AS FILED</strong></div>'
 }
 const people=driverReviews(a,revisions)
 const status=people.length?'<h3>Chad Kerns • review status</h3>'+table('Driver|Attendance entries reviewed|Driver audit',people.map(d=>[display(d.name),d.required.length?(d.required.length-d.pending)+' of '+d.required.length:'None required',d.signed?'Reviewed • '+esc(eastern(d.signed.saved)):'Pending']))+'<small>Review means the item was examined. It does not establish misconduct or approve a payroll adjustment. Attribution uses the selected management roster name.</small>':''
 return status+supplement+stamp+original+'<h3>Source verification</h3><p>Match these SHA-256 fingerprints to the retained exports. The manifest covers the upload batch. Keep the original files and signed copy separately.</p>'+
 a.sources.map((s,i)=>'<div class="entry">File '+(i+1)+' • '+esc(s.bytes??'Unknown')+' bytes'+(s.library?' • regional library · '+esc(s.importer)+' · '+esc(eastern(s.imported)):'')+'<small>'+esc(s.sha256||'Fingerprint unavailable')+'</small></div>').join('')
}

export function mountAudit(host,state,region,api,verify){
 const root=host.attachShadow({mode:'open'})
 root.innerHTML='<style>'+
 ':host{display:block;color:#193449;font:14px/1.45 system-ui}*{box-sizing:border-box}h2,h3{margin:12px 0 6px}section{background:white;padding:16px;border-radius:10px;border:1px solid #ccd9e2;margin:10px 0}label{display:grid;gap:4px;font-weight:600}input,select,button{background:white;border:1px solid #aebfca;color:inherit;padding:9px;max-width:100%;border-radius:6px;font:inherit}button{background:#095769;color:white;cursor:pointer;font-weight:700}button:disabled{opacity:.55}button.alt{background:#37536c}.row{display:flex;gap:12px;flex-wrap:wrap;align-items:end}small,p{color:#475d70}small{display:block}.scroll{overflow:auto}table{width:100%;border-collapse:collapse;font-size:13px;font-variant-numeric:tabular-nums}td,th{text-align:left;padding:9px;border-bottom:1px solid #dbe4ea;vertical-align:top}th{background:#16364d;color:white}tr:nth-child(even){background:#f2f6fa}b{font-size:19px;display:block}.k{padding:10px;border-left:4px solid #087f81;background:#f3f8fa;flex:1}em{font-style:normal;font-weight:700}.c0{color:#12633e}.c1{color:#856300}.c2{color:#af4900}.c3,.c4,#err{color:#9b2631}.c4{text-decoration:underline}summary{cursor:pointer}#people label{display:inline-block;margin:6px}input[type=number]{width:78px}#err{font-weight:bold}'+
 '.driverLink{background:transparent;color:#095769;text-decoration:underline;padding:0;border:0;font-weight:bold}.done{color:#17653a}.waiting{color:#8d470b}#driverDetail,#chadBox{border-left:4px solid #095769;padding:12px;background:#f0f6f8}#driverDirectory{border-top:5px solid #095769}#chadItems section{overflow-wrap:anywhere}#reviewerList button{padding:6px 10px}#chadReviewer[hidden]{display:none}select,textarea,label{max-width:100%;min-width:0}#historyPanel{border-top:5px solid #095769}#past{overflow-wrap:anywhere}#past h1{font-size:21px}#past .entry{padding:10px 0;border-bottom:1px solid #bfd0db}#edit{background:#f0f6f8}#edit label{margin:8px 0}#historyMsg{font-weight:bold}[hidden]{display:none!important}button[aria-pressed=true]{background:#165939;outline:3px solid #90cfac}button[aria-pressed=false]{background:#52657a}#preview{padding:12px;background:#eef7f4;border-left:4px solid #165939}#mismatch details{padding:9px;border-bottom:1px solid #dae3ea}#directoryToggle>summary{font-size:17px;font-weight:bold}#directoryToggle>summary small{font-size:13px;font-weight:normal;margin-left:18px}#directoryToggle[open]>summary{border-bottom:1px solid #c9d7de;padding-bottom:10px;margin-bottom:12px}#driverDetail{padding:10px;overflow-wrap:anywhere}#driverDetail .row{align-items:center;justify-content:space-between}#driverDetail .actions{display:flex;gap:6px;flex-wrap:wrap}#driverDetail .actions button{font-size:12px;padding:7px 9px;white-space:nowrap}#driverDetail table{min-width:700px}#driverDetail td{overflow-wrap:normal}#driverDetail h3{margin:0}#driverDetail .scroll{background:white}#driversTable .driverLink{font-size:14px}#directoryMsg{color:#9b2631}#paper{display:none}@media(max-width:720px){#driverDirectory{padding:10px}#driverDirectory table,#driverDirectory tbody,#driverDirectory tr{display:block;min-width:0}#driverDirectory thead{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}#driverDirectory tr{margin:8px 0;border:1px solid #ced9e4;border-radius:8px;padding:6px}#driverDirectory td{display:block;padding:5px 7px;border:0;overflow-wrap:anywhere}#driverDirectory td:before{content:attr(data-field);font-size:11px;font-weight:bold;color:#475d70;display:block}#driverDetail .actions{padding-top:5px}#driverDetail .actions button{font-size:13px;flex:1}}</style>'+
 ` <div class="ui row"><h2>RT Driver Audit</h2><button id="openHistory">History</button><button id="jumpDrivers" class="alt">Driver history</button><button id="jumpPending">Chad’s review queue</button></div> <section class="ui" id="historyPanel" hidden>
 <div class="row"><h2>Audit history</h2><button id="back" class="alt">Close history</button></div>
 <p>Drafts are saved for Chad Kerns. Open a draft to continue the review, or open a filed audit for corrections, sign-off and printing.</p>
 <div class="row"><label>Driver, reviewer, audit ID or date<input type="search" id="query" placeholder="Search saved audits"></label><button id="search">Search</button><button id="prevPage" class="alt">Previous</button><button id="nextPage" class="alt">Next</button></div>
 <div class="row"><label>Saved audits<select id="history"></select></label><button id="recall">Open audit</button></div>
 <p id="historyMsg" role="status"></p>
 <section id="draftPanel" hidden>
 <h3>Draft • Awaiting Chad Kerns</h3>
 <p id="draftInfo"></p><div class="row"><button id="draftPreview">Report preview</button>
 <label>Continue review as<select id="draftReviewer"></select></label><button id="resumeDraft">Continue review</button></div>
 <p>Only applied edits are saved. Complete the decisions and file the audit before sign-off or printing.</p></section>
 <section id="filed" hidden>
 <div class="row"><label>Report version<select id="revision"></select></label><button id="historyPreview">Report preview</button><button class="alt" id="historyPrint">Print / Save PDF</button><button id="correct">Review or correct</button></div>
 <section id="chadBox" hidden>
 <h3>Chad Kerns • driver review</h3>
 <div class="row"><label>Driver in this audit<select id="chadSubject"></select></label><label>Reviewer for sign-off<select id="chadReviewer"></select></label></div>
 <p id="chadStatus" role="status"></p><div id="chadItems"></div>
 <div id="signPanel"><label>Review conclusion or follow-up<textarea id="signNote" rows="2" maxlength="1500"></textarea></label><button id="signDriver">Mark driver audit reviewed</button></div>
 </section>
 <section id="edit" hidden>
 <h3>Record a management review</h3>
 <p>The original stays on file. Select the entry to correct, or add a management note. Use an evidence reference and avoid unrelated personnel information.</p>
 <div class="row"><label>Reviewed by<select id="reviewer"></select></label><label>Item<select id="target"></select></label></div>
 <p id="prior"></p>
 <label id="newLabel">New decision<select id="newValue"></select></label>
 <label id="noteLabel">Review or correction<textarea id="newText" rows="3" maxlength="1500"></textarea></label>
 <label>Reason and evidence reference<textarea id="basis" rows="3" maxlength="1500"></textarea></label>
 <div class="row"><button id="saveRevision">Save revision</button><button id="cancelRev" class="alt">Cancel</button></div>
 </section>
 <details><summary>Decision history before filing</summary><div id="priorHistory"></div></details>
 <div id="past"></div>
 </section></section>
<section class="ui" id="setup">
 <h3>1. Choose the audit</h3>
 <div class="row" id="modes"><button data-mode="one">Individual</button><button data-mode="D">Day shift</button><button data-mode="N">Night shift</button><button data-mode="both">Group • both shifts</button></div>
 <div class="row"><label>Find a driver<input type="search" id="driverSearch" placeholder="Name or truck number" autocomplete="off"></label><label id="pickDriver">Driver being audited<select id="who" aria-describedby="scopeHint"></select></label></div><p id="scopeHint" role="status"></p><div class="row"><label>Reviewer<select id="manager"><option value="">Select your name</option></select></label><label>From<input type="date" id="from"></label><label>To<input type="date" id="to"></label><button id="week" class="alt">Week of From</button><button id="month" class="alt">Month of From</button></div>
 <p>Dates are inclusive Eastern shift start dates. Each driver’s schedule check begins at their active roster anchor or the selected start, whichever is later. Include the next day in overnight exports.</p>
 <h3>Management reviewers</h3><div id="reviewerList"></div><p id="chadHelp"></p>
 <details id="manage"><summary>Management roster • add or deactivate a reviewer</summary>
 <div class="row"><label>Full name<input id="addName" maxlength="100"></label><label>Job title<input id="addTitle" maxlength="130"></label><button id="add">Add reviewer</button><button id="fillChad" class="alt">Fill Chad Kerns</button><button id="retire" class="alt">Deactivate selected reviewer</button></div>
 <p>Only active names can be selected. Selection records who claimed the review under the regional management login. It does not verify personal identity.</p></details>
 <p>Both Run buttons save a draft for Chad Kerns automatically, except when Chad Kerns is the preparer. One-time uploads save the audit evidence without storing the original files.</p>
 <h3>2. Choose Samsara records</h3><p>Upload CSV or Excel (.xlsx) files, use saved records, or combine both.</p>
`+
 '<div class="row"><label>Hours of Service<input multiple type="file" accept=".csv,.xlsx" id="eld"></label><label>Trip History<input multiple type="file" accept=".csv,.xlsx" id="trip"></label></div>'+
 '<div id="library"></div><div class="row"><label>Exact shop names, separated by ;<input id="shop" value="'+(region==='swapp'?'Barnesville Yard':'')+'"></label><label>New shift after rest (hours)<input type="number" id="rest" min="1" max="24" value="6"></label><button id="savedRun">Run audit with saved records</button><button class="alt" id="run">Run one-time audit</button><button class="alt" id="clear">Clear setup</button></div><p id="err" role="status"></p></section>'+
 '<section id="autoBox" class="ui" hidden><strong id="autoText" role="status"></strong> <button id="retrySave" hidden>Retry save</button></section><section id="mismatch" hidden class="ui"></section><section id="controls" class="ui" hidden><input type="hidden" id="shift">'+
 '<details><summary>Review levels in minutes • all intervals shown</summary><div class="row">'+['Routine through','Monitor through','Review through','Extended through'].map((l,i)=>'<label>'+l+'<input id="t'+i+'" type="number" min="0" value="'+[20,30,60,120][i]+'"></label>').join('')+' Priority review above the last limit</div></details>'+
 '<details><summary>Full-shift review settings and locations</summary><p>Flag intervals longer than the limits below, in minutes. Shorter intervals are still shown. The first shop level sets the return limit. A trip gap alone cannot establish whether the vehicle remained parked.</p><div class="row">'+['Before first trip','Between trips','Unclassified or review stop','Outside standard shift'].map((l,i)=>'<label>'+l+'<input id="limit'+i+'" type="number" min="0" value="'+[45,90,30,30][i]+'"></label>').join('')+'</div><p>Enter exact Samsara location names or addresses separated by semicolons. Shop names are already included. Unlisted stops need context.</p><div class="row"><label>Other work locations<input id="sites"></label><label>Locations to review<input id="watch"></label></div></details>'+
 '<input type="hidden" id="author"><input type="hidden" id="position"><h3>4. Review findings below, then preview</h3><p>Finalizing saves the printable report including selected exhibits, evidence references and decision history in the regional management database. Only files explicitly saved to the library are stored there. Keep any one-time exports and signed copies separately.</p><div class="row"><label>Print layout<select id="layout"><option>Summary and shifts</option><option>Summary only</option><option>Include event history</option></select></label><button id="previewBtn">Report preview</button><button id="finalize" hidden>Finalize and save</button><button id="print" hidden>Print / Save PDF</button></div><small id="saveIndicator"></small><p id="saved"></p></section><div id="preview" hidden class="ui"></div><div id="report"></div><article id="paper">Use RT Driver Audit to review and finalize the statement before printing.</article>'
 const bottom=document.createElement('div')
 bottom.innerHTML=` <section class="ui" id="driverDirectory">
 <details id="directoryToggle"><summary>Audit history by driver<small id="directorySummary" role="status">Loading audit history…</small></summary>
 <div id="directoryList">
 <div class="row"><button id="refreshDirectory" class="alt">Refresh history</button></div>
 <div class="row"><label>Find an audited driver<input type="search" id="findHistory" placeholder="First or last name"></label><label><input id="pendingOnly" type="checkbox"> Only drivers awaiting Chad’s review</label></div>
 <p>Choose a driver to see individual, shift and group audits. Drafts are included and marked separately. Older pending reviews remain listed.</p>
 <div id="driversTable"></div></div><div id="driverDetail" hidden></div><p id="directoryMsg" role="status"></p></details>
 </section>
`
 root.append(bottom)
 const $=id=>root.getElementById(id),v=id=>$(id).value
 const area=region==='swapp'?'SOUTHWEST APPALACHIA':'NORTHEAST PENNSYLVANIA'
 const viewer=reportViewer(root,host,area)
 const prompt=$('paper').textContent
 function clearPaper(){$('paper').textContent=prompt;viewer.clear()}
 root.addEventListener('input',e=>{clearPaper();if(['author','position'].includes(e.target.id))e.target.setCustomValidity('')})
 const reviews=new Map(),drafts=new Map()
 function pending(){
  if(!drafts.size)return false
  const i=drafts.keys().next().value
  const target=$('item'+i)
  if(target){target.open=true;target.scrollIntoView({block:'center'})}
  $('err').textContent='Apply or discard outstanding review edits before changing filters or printing.'
  return true
 }
 let activeItems=[]
 let mode='',managers=[],params,comparison,record,finalized=false,manifest=[],changes=[],decisions=[],busy=false
 const label={one:'Individual',D:'Day shift',N:'Night shift',both:'Group • both shifts'}
 const error=e=>{$('err').textContent=e.message||String(e);$('err').scrollIntoView({block:'nearest'})}
 const call=(data)=>api('driver-audit','POST',data)
 const roster=sorted(state.drivers)
 function driverOptions(){
  const q=key(v('driverSearch')).replaceAll(',','').split(' ').filter(Boolean)
  const options=roster.filter(d=>{
   const text=key([d.first,d.last,d.truck].join(' '))
   return q.every(term=>text.includes(term))
  })
  $('who').innerHTML='<option value="">'+(options.length?'Select a driver ('+options.length+')':roster.length?'No matching drivers':'No drivers on regional roster')+'</option>'+options.map(d=>'<option value="'+esc(d.id)+'">'+esc(fullName(d))+' • '+(d.shift==='D'?'Day':'Night')+' • Truck '+esc(d.truck||'unassigned')+' • Anchor '+esc(d.anchor||'unknown')+(d.terminated?' • inactive':'')+'</option>').join('')
 }
 function chooseMode(next){
  mode=next
  if(mode!=='one'){$('driverSearch').value='';driverOptions()}
  for(const b of $('modes').children)b.setAttribute('aria-pressed',String(mode===b.dataset.mode))
  $('shift').value=['D','N'].includes(mode)?mode:''
  $('who').required=mode==='one'
  const driver=roster.find(d=>d.id===v('who'))
  $('scopeHint').textContent=driver?'Individual audit for '+fullName(driver):mode==='one'?'Select a driver from the list before running the audit.':(mode?label[mode]+' selected. ':'')+'Choosing a driver starts an individual audit.'
 }
 chooseMode('')
 $('driverSearch').oninput=()=>{driverOptions();chooseMode('one')}
 $('who').onchange=()=>chooseMode('one')
 for(const id of ['from','to'])$(id).max=today()
 for(const id of ['week','month'])$(id).onclick=()=>{
  const d=new Date(v('from')||today())
  if(id==='week'){d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);$('from').value=d.toISOString().slice(0,10);d.setUTCDate(d.getUTCDate()+6)}
  else{d.setUTCDate(1);$('from').value=d.toISOString().slice(0,10);d.setUTCMonth(d.getUTCMonth()+1,0)}
  $('to').value=[today(),d.toISOString().slice(0,10)].sort()[0]
 }
 $('modes').onclick=e=>{
  if(!e.target.dataset.mode)return
  chooseMode(e.target.dataset.mode)
  if(mode==='one')$('who').focus()
 }
 async function loadRoster(selected=''){
  const data=await api('driver-audit')
  managers=data.managers
  $('manager').innerHTML='<option value="">Select your name</option>'+managers.map(m=>'<option value="'+esc(m.id)+'">'+esc(m.name+' • '+m.title)+'</option>').join('')
  $('manager').value=selected
  $('reviewerList').innerHTML=managers.length?table('Name|Job title|Review role|Select',managers.map(m=>[esc(m.name),esc(m.title),isChad(m.name)?'Attendance review and sign-off':'Management reviewer','<button data-reviewer-id="'+esc(m.id)+'" '+(batch||busy?'disabled':'')+'>Select</button>'])):'No active reviewers. Add a name below.'
  $('fillChad').hidden=managers.some(m=>isChad(m.name))
  $('chadHelp').textContent=$('fillChad').hidden?'Chad Kerns reviews attendance exceptions from Driver history after filing.':'Use Fill Chad Kerns and Add reviewer to enable driver sign-off. No individual login is needed.'
  if(!managers.length)$('manage').open=true
 }
 $('reviewerList').onclick=e=>{if(e.target.dataset.reviewerId&&!batch&&!busy)$('manager').value=e.target.dataset.reviewerId}
 $('fillChad').onclick=()=>{$('addName').value='Chad Kerns';$('addTitle').value='Fleet Operations Manager'}
 loadRoster().catch(error)
 let offset=0,rowsSaved=[],opened=null,archiveBusy=false,archManagers=[]
 const notice=msg=>{$('historyMsg').textContent=msg}
 const historyError=e=>{notice(e.message);$('historyMsg').scrollIntoView({block:'nearest'})}
 let indexByDriver=new Map(),currentDriver='',directoryRun=0
 function renderDirectory(){
  const search=key(v('findHistory')).replaceAll(',','').split(' ').filter(Boolean)
  const list=[...indexByDriver.values()].sort((a,b)=>a.name.localeCompare(b.name))
  const pending=list.reduce((n,d)=>n+d.audits.reduce((a,h)=>a+h.pending,0),0)
  const waiting=new Map()
  for(const d of list)for(const a of d.audits)if(!a.signed)waiting.set(a.id,a.draft)
  const count=[...waiting.values()].filter(Boolean).length
  $('jumpPending').textContent='Chad’s review queue ('+waiting.size+')'
  $('directorySummary').textContent=list.length+(list.length===1?' driver':' drivers')+' audited • '+pending+(pending===1?' attendance entry':' attendance entries')+' awaiting Chad Kerns • '+count+(count===1?' draft':' drafts')
  const results=list.filter(d=>search.every(word=>key(d.name).includes(word))&&(!$('pendingOnly').checked||d.audits.some(h=>!h.signed)))
  $('driversTable').innerHTML=results.length?table('Driver|Audits|Last audit (Eastern)|Last period|Chad Kerns • latest audit|All pending items',results.map(d=>{
   const h=d.audits[0],waiting=d.audits.filter(x=>!x.signed).length,entries=d.audits.reduce((n,x)=>n+x.pending,0)
   return ['<button class="driverLink" data-driver-key="'+esc(d.id)+'">'+display(d.name)+'</button><small>Roster ID '+esc(d.id)+'</small>',d.audits.length,esc(eastern(h.created))+(h.draft?'<small>Draft</small>':''),esc(h.start+' to '+h.finish),reviewBadge(h),waiting+(waiting===1?' audit':' audits')+' • '+entries+(entries===1?' entry':' entries')]
  })):'<p>'+(list.length?'No matching drivers.':'Drivers will appear here after an audit is filed.')+'</p>'
  const selected=indexByDriver.get(currentDriver)
  $('directoryList').hidden=!!selected
  $('driverDetail').hidden=!selected
  $('directoryMsg').textContent=''
  if(!selected)$('driverDetail').replaceChildren()
  if(selected)$('driverDetail').innerHTML='<div class="row"><h3 tabindex="-1" id="driverTitle">'+display(selected.name)+' • all audits</h3><button class="alt" id="backToDrivers">Back to drivers</button></div><p>Group and shift reports include all drivers in that filing.</p>'+table('Saved (Eastern)|Review dates|Scope|Prepared by|Attendance checks|Chad Kerns|Report',selected.audits.map((h,i)=>[
   esc(eastern(h.created))+(h.draft?'<small>Draft</small>':''),esc(h.start+' to '+h.finish),esc(h.scope),esc(h.auditor),h.required?(h.required-h.pending)+' of '+h.required+' reviewed':'None flagged',reviewBadge(h),'<div class="actions"><button data-audit-key="'+i+'">Open audit</button><button class="alt" data-preview-key="'+i+'">Report preview</button></div>'
  ]))
  for(const t of $('driverDirectory').querySelectorAll('table')){
   const labels=Array.from(t.tHead.rows[0].cells,x=>x.textContent)
   for(const tr of t.tBodies[0].rows)for(const c of tr.cells)c.dataset.field=labels[c.cellIndex]
  }
 }
 async function refreshDirectory(){
  const token=++directoryRun
  const map=new Map()
  let cursor=''
  $('directorySummary').textContent='Loading audit history…'
  try{
   while(true){
    const page=await api('driver-audit?view=drivers'+cursor)
    if(token!==directoryRun||!host.isConnected)return
    if(!Array.isArray(page.audits))fail('Driver history is unavailable. Reload to get the latest version.')
    for(const {drivers,...h} of page.audits)for(const d of drivers){
     if(!map.has(d.id))map.set(d.id,{id:d.id,name:d.name,audits:[]})
     map.get(d.id).audits.push({...h,pending:d.pending,required:d.required,signed:d.signed})
    }
    if(!page.more)break
    const last=page.audits.at(-1)
    cursor='&before='+encodeURIComponent(last.created)+'&lastId='+encodeURIComponent(last.id)
   }
   indexByDriver=map;renderDirectory()
  }catch(e){if(token===directoryRun)$('directorySummary').textContent='History could not refresh. '+e.message}
 }
 $('driversTable').onclick=e=>{
  const id=e.target.dataset.driverKey
  if(!indexByDriver.has(id))return
  currentDriver=id;renderDirectory();$('driverTitle').focus({preventScroll:true});$('driverDirectory').scrollIntoView({block:'start'})
 }
 $('driverDetail').onclick=e=>{
  const target=e.target
  if(target.id==='backToDrivers'){
   const id=currentDriver;currentDriver='';renderDirectory()
   const button=[...$('driversTable').querySelectorAll('[data-driver-key]')].find(b=>b.dataset.driverKey===id)
   ;(button||$('findHistory')).focus()
   return
  }
  if(target.dataset.previewKey!=null){
   const row=indexByDriver.get(currentDriver)?.audits[target.dataset.previewKey]
   if(!row||archiveBusy)return
   archiveBusy=true;target.disabled=true;$('directoryMsg').textContent='Loading report…'
   savedPacket(row.id).then(()=>{$('directoryMsg').textContent=''}).catch(err=>{$('directoryMsg').textContent=err.message}).finally(()=>{target.disabled=false;archiveBusy=false})
   return
  }
  const row=indexByDriver.get(currentDriver)?.audits[target.dataset.auditKey]
  if(!row)return
  historyTask(async()=>{
   returnDriver=currentDriver
   $('back').textContent='Back to driver history'
   $('historyPanel').hidden=false;offset=0;$('query').value=row.id
   $('historyPanel').scrollIntoView({block:'start'})
   await historyList()
   $('history').value=row.id
   await openSaved(returnDriver)
  })()
 }
 $('refreshDirectory').onclick=refreshDirectory
 $('findHistory').oninput=()=>{currentDriver='';renderDirectory()}
 $('pendingOnly').onchange=()=>{currentDriver='';renderDirectory()}
 $('jumpPending').onclick=()=>{
  currentDriver='';$('findHistory').value='';$('pendingOnly').checked=true
  renderDirectory();$('jumpDrivers').click()
 }
 $('jumpDrivers').onclick=()=>{$('directoryToggle').open=true;$('driverDirectory').scrollIntoView({block:'start'});refreshDirectory()}
 refreshDirectory()
 function historyTask(fn){
  return async()=>{
   if(archiveBusy)return
   archiveBusy=true;$('historyPanel').inert=true
   try{await fn()}catch(e){historyError(e)}finally{archiveBusy=false;$('historyPanel').inert=false}
  }
 }
 function resetArchive(){
  $('draftPanel').hidden=true
  $('chadReviewer').value='';$('chadSubject').innerHTML='';opened=null;clearPaper();$('filed').hidden=true;$('edit').hidden=true;$('past').innerHTML=''
  $('priorHistory').innerHTML='';$('basis').value=$('newText').value='';notice('')
 }
 async function historyList(){
  $('history').innerHTML='<option value="">Loading audits…</option>'
  resetArchive()
  const data=await api('driver-audit?search='+encodeURIComponent(v('query'))+'&offset='+offset)
  rowsSaved=data.history;archManagers=data.managers
  $('history').innerHTML='<option value="">Select an audit</option>'+rowsSaved.map(h=>'<option value="'+esc(h.id)+'">'+esc(h.start+' – '+h.finish+' • '+h.scope+' • '+h.auditor+' • '+h.id.slice(0,8)+(h.draft?' • Draft • Awaiting Chad':' • Rev '+h.revisions))+'</option>').join('')
  $('prevPage').disabled=!offset;$('nextPage').disabled=rowsSaved.length<100
  notice(rowsSaved.length?'Showing '+(offset+1)+'–'+(offset+rowsSaved.length)+' starting with the newest audit.':'No matching audits on this page.')
 }
 let returnDriver=''
 $('openHistory').onclick=historyTask(async()=>{
  returnDriver='';$('back').textContent='Close history'
  $('historyPanel').hidden=false;offset=0;$('query').value=''
  $('historyPanel').scrollIntoView({block:'start'})
  await historyList()
 })
 $('back').onclick=()=>{
  resetArchive();$('historyPanel').hidden=true
  if(returnDriver){
   currentDriver=returnDriver;returnDriver='';$('directoryToggle').open=true;renderDirectory()
   ;($('driverTitle')||$('findHistory')).focus()
   $('driverDirectory').scrollIntoView({block:'start'})
  }else $('openHistory').focus()
 }
 $('search').onclick=historyTask(async()=>{offset=0;await historyList()})
 $('query').onkeydown=e=>{if(e.key==='Enter')$('search').click()}
 $('prevPage').onclick=historyTask(async()=>{offset=Math.max(0,offset-100);await historyList()})
 $('nextPage').onclick=historyTask(async()=>{offset+=100;await historyList()})
 $('history').onchange=resetArchive
 function showVersion(){
  const {audit:a,original,revisions}=opened,n=Number(v('revision'))
  $('correct').disabled=n!==revisions.length
  renderChad()
  $('edit').hidden=true
  $('past').innerHTML=(n<revisions.length?'<p><strong>HISTORICAL COPY • Revision '+n+' of '+revisions.length+'. A later version exists.</strong></p>':'')+archivePacket(a,original,revisions.slice(0,n))
 }
 function setVersions(){
  $('revision').innerHTML=Array.from({length:opened.revisions.length+1},(_,i)=>'<option value="'+i+'">'+(i?'Revision '+i:'Original filing')+(i===opened.revisions.length?' • Current':'')+'</option>').reverse().join('')
  showVersion()
 }
 $('revision').onchange=showVersion
 async function openSaved(driverId){
  const id=v('history')
  if(!id)fail('Select a saved audit.')
  resetArchive()
  const h=await api('driver-audit?id='+encodeURIComponent(id)),a=JSON.parse(h.record)
  const original=a.printSnapshot?await restore(a.printSnapshot):legacyReport(a)
  opened={audit:a,original,revisions:h.revisions}
  if(a.draft){
   $('draftPanel').hidden=false
   $('draftInfo').textContent=a.scope+' • '+a.from+' through '+a.to+' • Prepared by '+a.reviewer.name+' • Last saved '+eastern(a.saved)+' by '+a.lastEditor.name+' • '+a.exceptions.filter(e=>!e.decision).length+' schedule decisions pending.'
   $('draftReviewer').innerHTML='<option value="">Select your name</option>'+archManagers.filter(m=>isChad(m.name)||m.id===a.manager).map(m=>'<option value="'+esc(m.id)+'">'+reviewerText(m)+'</option>').join('')
   notice(a.version===state.version?'Saved draft loaded.':'This draft uses an older schedule. Review the saved copy and run again before filing.')
   return
  }
  $('priorHistory').innerHTML=a.changes.length?table('Recorded time (Eastern)|Reviewer|Item|Decision|Explanation',a.changes.map(x=>{
   const e=a.exceptions[x.exception]
   let name=e?e.name+' • '+e.date:'Interval'
   if(x.interval)try{const k=JSON.parse(x.interval);name=k[0]+' • '+displayTime(k[3])+' • '+k[2]}catch{}
   return [eastern(x.time),x.reviewer?.name||a.reviewer.name,name,x.decision||x.status,x.note].map(esc)
  })):'No edits recorded before filing.'
  $('filed').hidden=false;setVersions();if(driverId)renderChad(driverId)
  notice(a.printSnapshot?'Filed report loaded.':'Older audit • Only the saved summary and decision records are available.')
 }
 $('recall').onclick=historyTask(openSaved)
 function renderChad(prefer=''){
  const {audit:a,revisions}=opened
  const selected=prefer||v('chadSubject')
  const drivers=driverReviews(a,revisions)
  $('chadBox').hidden=!drivers.length||+v('revision')!==revisions.length
  $('chadSubject').innerHTML=drivers.map(d=>'<option value="'+esc(d.id)+'">'+display(d.name)+' • '+(d.signed?'Reviewed':d.pending?d.pending+(d.pending===1?' pending entry':' pending entries'):'Awaiting review')+'</option>').join('')
  if(drivers.some(d=>d.id===selected))$('chadSubject').value=selected
  const d=drivers.find(d=>d.id===v('chadSubject'))
  if(!d)return
  const activeReviewer=v('chadReviewer')
  const candidates=archManagers.filter(m=>isChad(m.name))
  $('chadReviewer').innerHTML='<option value="">Select your name</option>'+candidates.map(m=>'<option value="'+esc(m.id)+'">'+reviewerText(m)+'</option>').join('')
  if(candidates.some(m=>m.id===activeReviewer))$('chadReviewer').value=activeReviewer
  $('chadReviewer').parentElement.hidden=!!d.signed
  $('chadStatus').textContent=d.signed?'Reviewed by Chad Kerns • '+eastern(d.signed.saved):!candidates.length?'Add Chad Kerns to the management roster, then reopen the audit.':d.pending?'Review each flagged date. Use Review or correct first if a decision needs to change.':'All required dates checked. Read the report below before signing off.'
  $('chadItems').innerHTML=d.required.map(item=>{
   const x=a.exceptions[item.index],edits=revisions.filter(r=>r.kind==='schedule'&&r.index===item.index)
   const box=esc(x.date)+' • '+esc(x.shift)+' • '+esc(x.reason)
   return '<section><strong>'+box+'</strong><p>Current decision — '+esc(item.decision)+' • '+esc(edits.at(-1)?.reason||x.note)+'</p><small>'+esc(x.source||'Refer to the saved report')+'</small>'+
    (item.review?'<p>Reviewed by Chad Kerns • '+esc(eastern(item.review.saved))+' • '+esc(item.review.reason)+'</p>':'<label>Chad’s review and evidence reference<textarea id="ack'+item.index+'" maxlength="1500" rows="2"></textarea></label><button data-entry="'+item.index+'" '+(!candidates.length?'disabled':'')+'>Mark this entry reviewed</button>')+'</section>'
  }).join('')
  $('signPanel').hidden=!!d.signed||!!d.pending
  $('signNote').value=''
  $('signDriver').disabled=!!d.pending||!candidates.length
 }
 $('chadSubject').onchange=()=>renderChad()
 function acceptReview(kind,index){
  historyTask(async()=>{
   const {audit:a,revisions}=opened,manager=v('chadReviewer'),driverId=v('chadSubject'),entry=kind==='attendance'
   const reason=clean(v(entry?'ack'+index:'signNote'))
   if(!manager||!reason)fail('Select Chad Kerns and enter a review note or evidence reference.')
   if(!$('edit').hidden)fail('Finish the pending correction first.')
   const notes=[...$('chadItems').querySelectorAll('textarea')].filter(node=>node.value.trim()&&node.id!=='ack'+index).map(node=>[node.id,node.value])
   const change=await call({action:'revise',manager,id:a.id,revision:revisions.length,kind,index,driverId,value:entry?'Entry reviewed':'Audit reviewed',reason})
   revisions.push(change)
   setVersions()
   for(const [id,text] of notes)if($(id))$(id).value=text
   updateRevisionLabel(change)
   notice(entry?'Entry reviewed. Complete the remaining reviews and sign off for this driver.':'Driver review saved for Chad Kerns.')
   refreshDirectory()
  })()
 }
 $('chadItems').onclick=e=>{if(e.target.dataset.entry!=null)acceptReview('attendance',Number(e.target.dataset.entry))}
 $('signDriver').onclick=()=>acceptReview('signoff',-1)
 function updateRevisionLabel(change){
  const option=$('history').selectedOptions[0]
  if(option)option.textContent=option.textContent.replace(/Rev [0-9]+$/,'Rev '+change.revision)
 }
 function editTarget(){
  const {audit:a,revisions}=opened
  const [kind,num]=v('target').split(':'),i=Number(num),select=['schedule','interval'].includes(kind)
  $('newLabel').hidden=!select;$('noteLabel').hidden=select
  const prior=revisions.filter(r=>r.kind===kind&&r.index===i).at(-1)?.value||originalDecision(a,kind,i)
  $('prior').textContent=prior?'Last entry — '+prior:''
  const choices=kind==='schedule'?(a.exceptions[i].options||['Approved off','Unapproved off','Schedule correction','Verified work','Data unavailable']):['Pending','Awaiting explanation','Dispatch review','Work verified','Record corrected','Resolved']
  $('newValue').innerHTML='<option value="">Choose decision</option>'+choices.map(c=>'<option>'+esc(c)+'</option>').join('')
  $('basis').value=$('newText').value=''
 }
 $('correct').onclick=()=>{
  const a=opened.audit
  $('reviewer').innerHTML='<option value="">Select your name</option>'+archManagers.map(m=>'<option value="'+esc(m.id)+'">'+reviewerText(m)+'</option>').join('')
  $('target').innerHTML='<option value="review:-1">Management review</option><option value="note:-1">Report correction</option>'+['schedule','interval'].flatMap(k=>(k==='schedule'?a.exceptions:a.checks).map((x,i)=>'<option value="'+k+':'+i+'">'+esc(itemName(a,k,i))+'</option>')).join('')
  $('edit').hidden=false;editTarget()
 }
 $('target').onchange=editTarget
 $('cancelRev').onclick=()=>{$('edit').hidden=true}
 $('saveRevision').onclick=historyTask(async()=>{
  const [kind,num]=v('target').split(':'),index=Number(num),value=clean(v($('newLabel').hidden?'newText':'newValue')),reason=clean(v('basis'))
  if(!v('reviewer')||!value||!reason)fail('Choose your name, enter a decision or note, and provide the supporting evidence.')
  const change=await call({action:'revise',id:opened.audit.id,revision:opened.revisions.length,kind,index,value,reason,manager:v('reviewer')})
  opened.revisions.push(change);setVersions()
  updateRevisionLabel(change);refreshDirectory()
  notice('Revision '+change.revision+' saved. The previous versions remain available.')
 })
 async function savedPacket(id,expected=null,version=null,send=false){
  const load=()=>api('driver-audit?id='+encodeURIComponent(id))
  const h=await load(),latest=h.revisions.length
  const changed='A newer revision exists. Reopen the audit from History before printing.'
  if(expected!==null&&latest!==expected)fail(changed)
  const n=version??latest
  if(!Number.isInteger(n)||n<0||n>latest)fail('Select an available revision.')
  const a=JSON.parse(h.record)
  const original=a.printSnapshot?await restore(a.printSnapshot):legacyReport(a)
  if(a.draft){
   if(send||expected!==null)fail('File the draft before printing.')
   viewer.open({id,html:archivePacket(a,original,[]),draft:true,label:'Saved draft • '+a.scope+' • Awaiting Chad Kerns'})
   return
  }
  const archived=n<latest
  const marker=archived?'<p><strong>HISTORICAL COPY • Revision '+n+' of '+latest+'. A later version exists.</strong></p>':''
  const html=marker+archivePacket(a,original,h.revisions.slice(0,n))
  viewer.open({id,html,revision:n,archived,label:a.scope+' • '+(archived?'Historical copy':'Filed')+' • Rev '+n,
   check:async()=>{if((await load()).revisions.length!==latest)fail(changed)}
  },send)
 }
 function viewHistory(send){
  return historyTask(async()=>{
   if(!$('edit').hidden)fail('Save or cancel the pending change before viewing this report.')
   await savedPacket(opened.audit.id,opened.revisions.length,+v('revision'),send)
  })
 }
 $('draftPreview').onclick=historyTask(async()=>savedPacket(opened.audit.id))
 $('historyPreview').onclick=viewHistory(false)
 $('historyPrint').onclick=viewHistory(true)
 $('add').onclick=async()=>{
  try{const {id}=await call({action:'add',name:clean(v('addName')),title:clean(v('addTitle'))})
   await loadRoster(id);$('addName').value=$('addTitle').value='';$('err').textContent='Reviewer added.'
  }catch(e){error(e)}
 }
 $('retire').onclick=async()=>{
  if(!v('manager')||!confirm('Deactivate '+$('manager').selectedOptions[0].textContent+'? Saved reviews stay available.'))return
  try{await call({action:'retire',manager:v('manager')});await loadRoster()}catch(e){error(e)}
 }
 function freeze(locked){
  for(const el of $('setup').querySelectorAll('input,select,button'))if(el.id!=='clear')el.disabled=locked
 }
 function setupValues(){
  const m=managers.find(x=>x.id===v('manager')),d=roster.find(x=>x.id===v('who'))
  if(!mode)fail('Choose Individual, Day shift, Night shift or Group.')
  if(mode==='one'&&!d)fail('Select a driver from the roster.')
  if(!m)fail('Select your name from the management roster.')
  if(!v('from')||!v('to')||v('from')>v('to')||v('to')>today())fail('Enter valid From and To dates through today.')
  $('author').value=m.name;$('position').value=m.title
  return {id:crypto.randomUUID(),mode,scope:label[mode]+(mode==='one'?' • '+fullName(d):''),driver:mode==='one'?d.id:null,manager:m.id,from:v('from'),to:v('to'),version:state.version}
 }
 async function fingerprint(f){
  const b=await crypto.subtle.digest('SHA-256',await f.arrayBuffer())
  return {file:f.name,bytes:f.size,sha256:Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,'0')).join('')}
 }

 let batch,files,shop,rest,names
 const sourceNames=()=>manifest.map(f=>f.file+(f.library?' [saved '+f.sha256.slice(0,12)+']':'')).join(' • ')
 // Save the computed evidence in scope, never the uploaded files or the rest of the fleet's ELDs.
 async function workCopy(){
  const out=comparison.out.map(({items,...row})=>row)
  const peers=batch.out.filter(r=>r.workDay>=params.from&&r.workDay<=params.to&&r.after!=null&&r.assignment)
    .map(({name,workDay,shift,assignment,after})=>({name,workDay,shift,assignment,after}))
  const unmatched=batch.unmatched.filter(t=>date(t.start)>=params.from&&date(t.start)<=params.to&&
   (mode==='both'||comparison.coverage.some(c=>c.name===t.name)))
   .map(({name,vehicle,start,end,loc,src})=>({name,vehicle,start,end,loc,src}))
  return pack({out,peers,unmatched,names,duplicates:batch.duplicates,unmatchedCount:batch.unmatched.length})
 }
 let auto=null
 const dirtySchedule=new Set()
 function status(text,problem=false){
  $('autoBox').hidden=false
  $('autoText').textContent=text
  $('autoText').className=problem?'waiting':'done'
  $('saveIndicator').textContent=text
  $('saveIndicator').className=problem?'waiting':'done'
  $('retrySave').hidden=!problem
 }
 function saveInfo(){
  if(!auto||finalized)return
  if(auto.running||auto.failed)return
  status('Draft saved for Chad Kerns • '+eastern(auto.saved)+' • '+auto.preparer.name+' • '+params.id.slice(0,8)+
   (dirtySchedule.size||drafts.size?' • Unapplied edits are not saved.':' • Find it in Driver history.'))
 }
 const issues=()=>comparison.exceptions.map((x,i)=>({...x,...decisions[i]}))
 function draftBody(){
  const target=document.createElement('div')
  if(!paint(true,target))fail($('err').textContent||'Check the review settings.')
  const data={...params,...record,shop,sites:v('sites'),sources:manifest,exceptions:issues(),changes:changes.slice(),
   action:'autosave',draftVersion:auto.version,writeId:crypto.randomUUID()}
  return {target,data}
 }
 function autosave(){
  const a=auto
  if(!a||finalized)return
  a.requested=true
  if(a.running)return a.running
  a.failed=false
  status('Saving draft for Chad Kerns…')
  a.running=Promise.resolve().then(async()=>{
   try{
    // Coalesce changes made during a request. Retry the same write ID on an uncertain response.
    while(a.requested||a.retry){
     if(!a.retry){
      a.requested=false
      const {target,data}=draftBody()
      data.printSnapshot=await snapshot(target)
      if(!a.version)data.workspace=await (a.workspace??=workCopy())
      a.retry=data
     }
     const result=await call(a.retry)
     if(result.draft!==true||result.version!==a.version+1)fail('Draft was not confirmed. Check History.')
     a.saved=result.saved;a.version=result.version;a.retry=null;a.workspace=null
     if(a.version===1)refreshDirectory()
    }
   }catch(e){
    a.failed=true
    // On validation errors, the next attempt should incorporate the corrected inputs.
    if(e.message?.includes('too large'))a.retry=null
    status('Draft changes not saved. '+e.message,true)
   }finally{
    a.running=null
    saveInfo()
   }
  })
  return a.running
 }
 async function waitForDraft(){
  while(auto?.running)await auto.running
  if(auto?.failed)fail('Draft changes are not saved. Retry saving or reopen the latest version from History.')
 }
 $('retrySave').onclick=()=>autosave()
 $('resumeDraft').onclick=historyTask(async()=>{
  if(busy||auto?.running)fail('Wait until the active save is complete.')
  const editor=archManagers.find(m=>m.id===v('draftReviewer'))
  if(!editor)fail('Select your name to continue the review.')
  if(batch&&!finalized&&(auto?.failed||!auto||drafts.size||dirtySchedule.size))fail('Finish or clear the active unsaved edits before continuing another draft.')
  const h=await api('driver-audit?id='+encodeURIComponent(opened.audit.id))
  const a=JSON.parse(h.record)
  if(!a.draft)fail('This audit has been filed. Reopen it from History.')
  if(editor.id!==a.manager&&!isChad(editor.name))fail('Choose the preparer or Chad Kerns.')
  if(a.version!==state.version)fail('The schedule has changed. Preview this draft here and run a new audit against the current roster before filing.')
  await verify()
  const work=await unpack(a.workspace)
  if(!work.out.every(r=>/^\d{4}-\d{2}-\d{2}$/.test(r.workDay))||!Number.isFinite(a.rest))fail('Invalid draft data.')
  if(busy||auto?.running||auto?.failed||drafts.size||dirtySchedule.size)fail('Finish the active edits and try again.')
  reset()
  $('eld').value=$('trip').value=$('driverSearch').value=''
  driverOptions();$('who').value=a.driver||'';chooseMode(a.mode)
  for(const key of ['from','to','shop','rest','sites','layout'])$(key).value=a[key]??''
  for(let i=0;i<4;i++){$('t'+i).value=a.limits[i];$('limit'+i).value=a.config[['pre','gap','location','edge'][i]]}
  $('watch').value=a.config.watch;$('author').value=a.reviewer.name;$('position').value=a.reviewer.title
  $('manager').value=editor.id
  const {id,scope,driver,from,to,version}=a
  params={id,scope,mode,driver,from,to,version,manager:editor.id}
  shop=a.shop;rest=a.rest;manifest=a.sources;changes=a.changes
  names=work.names
  files=sourceNames()
  batch={out:work.peers,duplicates:Number(work.duplicates),unmatched:work.unmatched,unmatchedCount:Number(work.unmatchedCount)}
  const exceptions=a.exceptions.map(({decision,note,time,...x},i)=>{
   if(decision)decisions[i]={decision,note,time}
   return x
  })
  comparison={coverage:a.coverage,exceptions,names,out:work.out,unknown:{length:Number(a.unmatchedNames)}}
  for(const [id,review] of a.reviews)reviews.set(id,review)
  auto={version:a.draftVersion,saved:a.saved,preparer:a.reviewer}
  freeze(true)
  $('controls').hidden=$('mismatch').hidden=false
  reviewTable();paint();saveInfo()
  resetArchive();$('historyPanel').hidden=true
  $('autoBox').scrollIntoView({block:'start'})
 })

 function reset(){
  auto=null;dirtySchedule.clear();$('autoBox').hidden=true;$('saveIndicator').textContent=''
  const fields=[0,1,2,3].map(i=>$('t'+i))
  if(fields.some((f,i)=>!f.value||+f.value<0||i&&+f.value<=+fields[i-1].value||!v('limit'+i)||+v('limit'+i)<0)){
   for(const i of [0,1,2,3])for(const key of ['limit','t'])$(key+i).value=$(key+i).defaultValue
  }
  finalized=false;decisions=[];changes=[];manifest=[];invalidate();freeze(false)
  $('mismatch').hidden=true;$('mismatch').innerHTML='';$('mismatch').inert=$('report').inert=false
  $('saved').textContent='';$('print').hidden=true
  for(const b of $('controls').querySelectorAll('button'))b.disabled=false
  for(const f of $('controls').querySelectorAll('input, select'))f.disabled=false;drafts.clear();reviews.clear();activeItems=[];clearPaper();$('author').value=$('position').value='';batch=null;$('controls').hidden=true;$('report').innerHTML='';$('err').textContent=''}
 $('clear').onclick=()=>{
  if(auto?.running){error(Error('Wait for the draft to finish saving.'));return}
  if(batch&&!finalized&&(!auto||auto.failed||drafts.size||dirtySchedule.size)&&!confirm('Discard unsaved changes? Any copy already saved remains in History.'))return
  reset();$('eld').value=$('trip').value=$('manager').value=$('who').value=$('to').value=$('from').value='';mode=''
  chooseMode('');names=files=null;library.clearReadiness();$('libResult').textContent=$('libStatus').textContent=''
 }
 const library=mountLibrary({$,v,region,roster,state,esc,table,date,stamp,driverName,read,fingerprint,
  selectDriver:d=>{
   $('driverSearch').value='';driverOptions();$('who').value=d.id;chooseMode('one')
   $('scopeHint').scrollIntoView({block:'center'})
  },
  task:async fn=>{
   if(busy||batch)return
   busy=true;freeze(true);$('clear').disabled=true
   try{await library.initial;await verify();await fn()}
   catch(e){error(e)}
   finally{busy=false;freeze(false);$('clear').disabled=false}
  }
 })
 $('run').onclick=()=>runAudit(false)
 $('savedRun').onclick=()=>runAudit(true)
 async function runAudit(saved){
  if(busy||batch)return
  reset();freeze(true);busy=true;$('clear').disabled=true
  try{
   params=setupValues()
   if(!saved&&(!$('eld').files.length||!$('trip').files.length))fail('Choose both Hours of Service and Trip History files.')
   shop=v('shop');rest=+v('rest')
   if(rest<1||rest>24)fail('Choose 1 to 24 hours of rest between shifts.')
   $('err').textContent='Reading local files…'
   await verify()
   let lists
   if(saved){
    await library.initial
    freeze(true)
    const data=await library.collect(params,s=>{$('err').textContent=s})
    lists=data.lists;manifest=data.manifest
   }else{
    lists=await Promise.all(['eld','trip'].map(async k=>(await Promise.all([...$(k).files].map(f=>read(f,k)))).flat()))
    manifest=await Promise.all(['eld','trip'].flatMap(k=>[...$(k).files].map(f=>fingerprint(f))))
   }
   if(!host.isConnected)return
   batch=audit(...lists,state,shop,rest)
   comparison=reconcile(state,...lists,batch.out,params)
   if(!comparison.names.length)fail('No eligible roster dates. Check the selected shift, hire date and rotation anchor.')
   names=comparison.names
   files=sourceNames()
   if(!isChad(v('author')))auto={version:0,preparer:managers.find(m=>m.id===params.manager)}
   $('controls').hidden=$('mismatch').hidden=false;reviewTable()
   if(!paint())fail($('err').textContent)
   if(auto)await autosave()
   $(auto?'autoBox':'mismatch').scrollIntoView({block:'start'})
  }catch(e){reset();error(e)}finally{busy=false;$('clear').disabled=false}
 }
 $('controls').onchange=()=>{
  invalidate()
  if(paint())autosave()
  else if(auto)status('Invalid settings. Correct the limits to save changes.',true)
 }
 function reviewTable(){
  const entries=comparison.exceptions
  $('mismatch').innerHTML='<h3>3. Review the schedule • '+entries.length+' exceptions</h3><p>Check the schedule and supporting records. Missing data alone cannot establish an absence. Use Data unavailable when evidence is insufficient. Decisions apply to this audit only. Chad Kerns must review each flagged attendance entry after filing.</p>'+
    (entries.length?entries.map((x,i)=>'<details id="issue'+i+'"><summary>'+esc(x.date+' • '+x.name+' • '+x.shift+' • '+x.reason+(x.attendanceType?' • Chad review required':''))+' <strong id="result'+i+'">Pending</strong></summary><p>Roster • '+esc(codes[x.code]||x.code)+' • Anchor '+esc(x.anchor||'unknown')+'</p><small>'+esc(x.source)+'</small><div class="row"><label>Review decision<select id="decision'+i+'"><option value="">Choose a decision</option>'+x.options.map(o=>'<option>'+o+'</option>').join('')+'</select></label><label>Reason and supporting record<textarea rows="2" maxlength="1000" id="why'+i+'"></textarea></label><button data-apply="'+i+'">Apply decision</button></div></details>').join(''):'No schedule mismatches detected.')+
   '<p id="progress"></p><small>Export names outside the regional roster • '+comparison.unknown.length+'. Check spelling and region before making a determination.</small>'
  entries.forEach((x,i)=>{
   if(!decisions[i])return
   $('decision'+i).value=$('result'+i).textContent=decisions[i].decision
   $('why'+i).value=decisions[i].note
  })
  const progress=()=>{$('progress').textContent=entries.filter((x,i)=>!decisions[i]||dirtySchedule.has(i)).length+' schedule exceptions pending'}
  progress()
  $('mismatch').oninput=e=>{
   const i=e.target.id.match(/\d+$/)?.[0]
   if(i!=null){dirtySchedule.add(+i);$('result'+i).textContent='Unapplied edits';progress();saveInfo()}
  }
  $('mismatch').onclick=e=>{
   const i=e.target.dataset.apply
   if(i==null||finalized)return
   const decision=v('decision'+i),note=clean(v('why'+i))
   if(!decision||!note){$('result'+i).textContent='Select a decision and enter supporting evidence.';return}
   const entry={decision,note,time:new Date().toISOString()}
   decisions[i]=entry;changes.push({exception:+i,...entry});$('result'+i).textContent=decision
   $('issue'+i).open=false;dirtySchedule.delete(+i);progress();autosave()
  }
 }
 function summaryRoster(){
  const covered=comparison.coverage
  return '<h3>Roster reconciliation</h3><p>Audit '+esc(params.id)+' • Schedule version '+esc(params.version)+' • '+covered.length+' driver(s) in scope. Counts use roster dates from the later of hire, active anchor and review start. Days with an ELD shift start are counted separately from scheduled days. Exceptions reflect reviewer decisions and do not edit attendance.</p>'+
   table('Driver|Roster anchor|First checked|Days checked|Work or training|ELD days',covered.map(c=>[display(c.name),...[c.anchor,c.first,c.days,c.expected,c.recorded].map(esc)]))+
   (comparison.exceptions.length?table('Driver / shift|Date|Roster and discrepancy|Decision and evidence',comparison.exceptions.map((x,i)=>[display(x.name)+' • '+esc(x.shift),esc(x.date),esc((codes[x.code]||x.code)+' • '+x.reason),esc((decisions[i]?.decision||'Pending')+' • '+(decisions[i]?.note||''))])):'<p>No schedule exceptions detected.</p>')+
   '<p>Unmatched export names across this upload • '+comparison.unknown.length+'. Roster attribution uses name matching. Reviewer attribution is self-selected under the regional management login.</p>'
 }
 function invalidate(){
  if(finalized)return
  $('preview').hidden=true;$('preview').innerHTML='';$('finalize').hidden=true;clearPaper()
 }
 root.addEventListener('input',e=>{if(!$('historyPanel').contains(e.target)&&!$('driverDirectory').contains(e.target)&&!$('reportDialog').contains(e.target))invalidate()})
 function ready(){
  if(pending())return false
  const i=comparison.exceptions.findIndex((x,i)=>!decisions[i]||dirtySchedule.has(i))
  if(i>=0){
   const el=$('issue'+i);el.open=true;el.scrollIntoView({block:'center'})
   $('result'+i).textContent='Decision and evidence required before finalization'
   return false
  }
  return true
 }
 $('previewBtn').onclick=async()=>{
  if(busy||pending())return
  if(dirtySchedule.size){ready();return}
  if(finalized){try{await savedPacket(params.id,0)}catch(e){error(e)}return}
  busy=true;$('controls').inert=true;$('clear').disabled=true
  try{
   await waitForDraft()
   await verify()
   if(!paint(true))return
   const draft={...params,...record,draft:true,sources:manifest,reviewer:{name:v('author'),title:v('position')},
    exceptions:comparison.exceptions.map((x,i)=>({...x,...decisions[i]}))}
   const html=archivePacket(draft,$('paper').innerHTML,[])
   clearPaper()
   viewer.open({id:params.id,html,draft:true,label:'Draft • '+params.scope+' • '+v('layout')})
   $('preview').textContent='Draft previewed. Apply any changes and preview again before finalizing.'
   $('preview').hidden=false;$('finalize').hidden=false
  }catch(e){invalidate();error(e)}finally{busy=false;$('controls').inert=false;$('clear').disabled=false}
 }
 $('finalize').onclick=async()=>{
  if(busy||finalized||!ready()||$('preview').hidden)return
  busy=true;$('controls').inert=true;$('report').inert=true;$('mismatch').inert=true;$('clear').disabled=true
  try{
   await waitForDraft()
   await verify()
   if(!paint(true))return
   const body={action:'finalize',printSnapshot:await snapshot($('paper')),...params,sources:manifest,changes,exceptions:issues(),shop,...record,
    ...(auto?{draftVersion:auto.version,writeId:crypto.randomUUID()}:{})}
   clearPaper()
   const {saved}=await call(body)
   finalized=true;$('autoBox').hidden=true;$('saveIndicator').textContent='';auto=null
   $('report').inert=$('mismatch').inert=true
   for(const x of $('controls').querySelectorAll('input,select,button'))x.disabled=true
   $('finalize').hidden=true;$('print').hidden=false;$('print').disabled=false
   $('saved').textContent='Filed '+saved+' • '+params.id+' • Awaiting Chad Kerns. Open Driver history for review.'
   $('previewBtn').disabled=false
   $('preview').textContent='Filed. Use Report preview to see the saved copy before printing.'
   loadRoster(params.manager).catch(error);refreshDirectory()
  }catch(e){error(e)}
  finally{busy=false;$('controls').inert=false;$('clear').disabled=false;if(!finalized)$('report').inert=$('mismatch').inert=false}
 }
 $('print').onclick=async()=>{
  if(!finalized||busy)return
  try{await savedPacket(params.id,0,0,true)}catch(e){clearPaper();error(e)}
 }

 function paint(printing=false,background=null){
  if(!background)clearPaper()
  const showAll=$('allIntervals')?.checked
  if(!background){$('report').innerHTML='';$('err').textContent=''}
  let from=v('from'),to=v('to')
  const limits=[0,1,2,3].map(i=>+v('t'+i))
  if(limits.some((n,i)=>!v('t'+i)||n<0||i&&n<=limits[i-1]))return $('err').textContent='Use increasing minute limits.',false
  const base=batch.out.filter(r=>r.workDay>=from&&r.workDay<=to&&(!v('shift')||v('shift')===r.shift))
  const rows=comparison.out
  const inferred=uniq(rows.flatMap(r=>r.evidence.filter(t=>t.dstBasis).map(dstText)))
  const timeNote=inferred.length?'<h3>Clock change review</h3><p>The export omitted Eastern time offsets during the repeated hour. Confirm these inferences against the source logs.</p>'+inferred.map(x=>'<small>'+esc(x)+'</small>').join(''):''
  const matched=rows.filter(r=>r.after!=null),levels=['Routine','Monitor','Review','Extended','Priority review']
  function level(r){return limits.filter(n=>r.after>n*60).length}
  const drivers=names.slice().sort()
  const cut=[0,1,2,3].map(i=>+v('limit'+i))
  if(cut.some((n,i)=>!v('limit'+i)||n<0||!Number.isFinite(n)))return $('err').textContent='Enter nonnegative full-shift review limits.',false
  const [pre,gap,location,edge]=cut
  const config={pre,gap,location,edge,post:limits[0],sites:shop+';'+v('sites'),watch:v('watch')}
  for(const r of rows)Object.assign(r,inspectShift(r,config,reviews))
  activeItems=rows.flatMap(r=>r.items.map(x=>({...x,r})))
  const flagged=activeItems.filter(x=>x.flag)
  const orphan=batch.unmatched.filter(t=>comparison.coverage.some(c=>c.name===t.name&&date(t.start)>=c.first)&&date(t.start)<=to&&!v('shift'))
  const orphanSummary=orphan.length?'<h3>Trips outside reconstructed shifts</h3><p>'+orphan.length+' driver-attributed trips started in the selected dates outside matched shift windows. Verify adjoining logs, time zones and handoffs. These trips do not count toward review hours.</p>'+table('Driver|Unit|Trip start|Trip end|Destination|Source',orphan.map(t=>[display(t.name),esc(t.vehicle),displayTime(t.start),displayTime(t.end),esc(t.loc),esc(t.src)])):v('shift')?'<small>Use Both shifts to see trips that cannot be assigned to a shift.</small>':''
  const method='Intervals over '+pre+' minutes before departure, '+gap+' between trips, '+limits[0]+' after shop return or '+location+' at unclassified or designated review stops are screened. Standard schedule deviations over '+edge+' minutes are shown separately. Only matched On Duty seconds in flagged gaps count toward review hours. Each second counts once. Breaks, driving, ambiguous gaps and shifts without trips are excluded. No trip record does not establish inactivity.'
  const patterns=[]
  for(const name of drivers){
   const group=rows.filter(r=>r.name===name)
   const types=uniq(group.flatMap(r=>r.items.filter(x=>x.flag).map(x=>x.kind)))
   for(const kind of types){
    const occurrences=group.filter(r=>r.items.some(x=>x.flag&&x.kind===kind))
    if(occurrences.length>1)patterns.push([display(name),esc(kind),occurrences.length+' of '+group.length,occurrences[0].workDay,occurrences.at(-1).workDay])
   }
  }
  const fullSummary='<h3>Full-shift review</h3><p>'+flagged.length+' checks flagged • '+total(rows,'review')+' On Duty for review • '+total(rows,'open')+' still open • '+rows.filter(r=>r.noTrip!=null).length+' shifts without matching trips</p>'+
    table('Driver|Before first trip|Between trips|No-trip On Duty|Flagged checks|Review hours|Still open',drivers.map(n=>{
     const a=rows.filter(r=>r.name===n)
     return [display(n),total(a,'pre'),total(a,'between'),total(a,'noTrip'),a.flatMap(r=>r.items).filter(x=>x.flag).length,total(a,'review'),total(a,'open')]
    }))+'<p>'+method+'</p>'+(patterns.length?'<h3>Repeated checks across shifts</h3>'+table('Driver|Check|Shifts flagged|First date|Last date',patterns):'')
  const finding=x=>'<strong>'+esc(x.kind)+'</strong> • '+displayTime(x.a)+' to '+displayTime(x.b)+' • '+duration(x.b-x.a)+' elapsed • '+duration(x.seconds)+' On Duty'+(x.count?' • included in review hours':' • excluded from review hours')+'<br>'+esc(x.text)+'<small>'+esc(x.evidence)+'</small>'
  const disposition=x=>x.review.status||x.review.note?'<small>Management review — '+esc(x.review.status||'Pending')+' • '+esc(x.review.note||'No explanation entered')+'</small>':''

  if(!background){
  let html='<section><strong>RESOURCE TRANSPORT &nbsp; / &nbsp; '+region.toUpperCase()+' &nbsp; / &nbsp; CONFIDENTIAL</strong><h2>RT Driver Audit • '+esc(params.scope)+'</h2>'+from+' through '+to+' • Eastern time • '+esc(shop)+' • '+drivers.length+' driver(s)'+
  '<div class="row">'+[['Shifts',rows.length],['Full shift time',total(rows,'span')],['Matched returns',matched.length+' / '+rows.length],['Elapsed after return',total(rows,'after')],['On Duty after return',total(rows,'on')],['Mean per match',avg(matched)]].map(([k,n])=>'<div class="k">'+k+'<b>'+n+'</b></div>').join('')+'</div>'+
  '<p>Durations are h:mm:ss. Full shift includes breaks. Only matched final trips contribute to return totals and averages. A dash means unavailable. Time after arrival may include inspections, repairs, paperwork or other work. Records alone cannot establish unworked time, pay or intent.</p>'+
  table('Driver|Shifts|Complete|Shift hours|Matched|Elapsed after|On Duty after|Avg. elapsed|Extended or higher',drivers.map(n=>{
   const a=rows.filter(r=>r.name===n),m=a.filter(r=>r.after!=null),count=m.filter(r=>level(r)>=3).length
   return [display(n),a.length,a.filter(r=>r.span!=null).length,total(a,'span'),m.length,total(m,'after'),total(m,'on'),avg(m),count>=2?'<em class="c3">'+count+' repeated</em>':count]
  }))
  html+='<p>'+levels.map((l,i)=>l+' '+(i===4?'&gt; '+limits[3]:'≤ '+limits[i])+' min').join(' • ')+'</p>'
  html+=fullSummary+orphanSummary+'<h3>Interval review</h3><p>'+(auto?'Applied decisions update the shared draft automatically.':'Applied decisions are saved on finalization.')+' Retain the detailed PDF for the full findings. A completed disposition needs an explanation to remove hours from the open total.</p><label><input id="allIntervals" type="checkbox" '+(showAll?'checked':'')+'> Include routine intervals</label><div id="findings"></div>'
  if(v('layout')!=='Summary only'){
   html+='<h3>Shift details</h3>'+table('Driver / shift start date|Shift / truck|On Duty|Final shop arrival|Off Duty|Full span|Elapsed after|On Duty after|Level / checks|Pad / peer mean',rows.map(r=>{
    const peers=base.filter(p=>p.name!==r.name&&p.shift===r.shift&&r.assignment&&p.assignment===r.assignment&&p.after!=null)
    const time=t=>clock(t,r.workDay)
    return [display(r.name)+'<small>'+r.workDay+'</small>',(r.shift==='D'?'Day':'Night')+'<small>'+esc(r.vehicles.join(', ')||'—')+'</small>',time(r.start),time(r.arrival),time(r.end),duration(r.span),duration(r.after),duration(r.on),
     (r.after==null?'Unmatched':'<em class="c'+level(r)+'">'+levels[level(r)]+'</em>')+'<small>'+esc(r.flags.join(' • '))+'</small>'+esc(r.notes.join(' • ')),esc(r.assignment||'—')+'<small>'+avg(peers)+(peers.length?' ('+peers.length+')':'')+'</small>']
   }))
   html+='<small>Peer mean uses other drivers’ matched shifts on the same scheduled pad and shift in this period. Overnight times show the following date. Event history includes source rows.</small>'
  }
  html+='<p>Shifts split after '+rest+' hours of rest. Scheduled day/night takes precedence. Otherwise starts before 11:00 are day, later starts night. Check inferred shifts and incomplete logs against dispatch. Trip timestamps use the precision supplied by Samsara.</p>'
  html+='<small>Batch checks • '+batch.duplicates+' duplicate rows removed • '+(batch.unmatchedCount??batch.unmatched.length)+' trip rows outside matched driver windows. Incomplete spans excluded from hours.</small>'
  if(mode==='both'&&batch.unmatched.length)html+='<details class="ui"><summary>Inspect unassigned or unmatched trips</summary>'+table('Driver|Truck|End|Destination|Source',batch.unmatched.map(t=>[display(t.name),esc(t.vehicle),displayTime(t.end),esc(t.loc),esc(t.src)]))+'</details>'
  if(v('layout')==='Include event history')for(const r of rows)html+='<h3>'+display(r.name)+' • '+r.workDay+'</h3>'+table('Start|End|Event|Location / remark|Source',r.evidence.map(t=>[displayTime(t.start),displayTime(t.end),esc(t.status||'Trip '+t.vehicle),esc([t.from,t.loc,t.remark].filter(Boolean).join(' • ')),esc(t.src)]))
  $('report').innerHTML=html+timeNote+'<small>Imported files • '+esc(files)+'</small></section>'
  const renderFindings=()=>{
   const options=['Pending','Awaiting explanation','Dispatch review','Work verified','Record corrected','Resolved']
   const visible=activeItems.map((x,i)=>[x,i]).filter(([x])=>x.flag||$('allIntervals').checked||x.review.note||x.review.status)
   $('findings').innerHTML=visible.length?visible.map(([x,i])=>'<details id="item'+i+'"><summary>'+display(x.r.name)+' • '+displayTime(x.a)+' • '+esc(x.kind)+' • '+duration(x.b-x.a)+' • '+(x.flag?'Review':'Routine')+' • '+esc(x.review.status||'Pending')+'</summary><p>'+finding(x)+'</p><div class="row"><label>Disposition<select id="status'+i+'">'+options.map(o=>'<option '+(x.review.status===o?'selected':'')+'>'+o+'</option>').join('')+'</select></label><label>Explanation or evidence reference<textarea rows="2" id="note'+i+'" maxlength="1000">'+esc(x.review.note)+'</textarea></label><button data-review="'+i+'">Apply review</button><button class="alt" data-review="'+i+'" data-discard="1">Discard edits</button><small id="dirty'+i+'"></small></div>'+disposition(x)+'</details>').join(''):'<p>No flagged intervals in this selection. Check the shift details for additional record warnings.</p>'
  }
  renderFindings()
  const lock=()=>{
   for(const field of $('controls').querySelectorAll('input, select'))if(!['author','position'].includes(field.id))field.disabled=drafts.size>0
   $('allIntervals').disabled=drafts.size>0
  }
  $('findings').oninput=e=>{
   const i=e.target.id.match(/^(?:status|note)([0-9]+)$/)?.[1]
   if(i!=null){drafts.set(i,true);lock();saveInfo();$('dirty'+i).textContent='Unapplied edits'}
  }
  $('allIntervals').onchange=renderFindings
  $('findings').onclick=e=>{
   const i=e.target.dataset.review
   if(i==null)return
   const x=activeItems[i],status=v('status'+i),note=clean(v('note'+i))
   const discard=e.target.dataset.discard
   if(!discard&&['Work verified','Record corrected','Resolved'].includes(status)&&!note){
    $('note'+i).setCustomValidity('Enter the evidence or reason before closing this interval.')
    $('note'+i).reportValidity()
    $('note'+i).oninput=()=>$('note'+i).setCustomValidity('')
    return
   }
   if(!discard){reviews.set(x.id,{status,note});changes.push({interval:x.id,status,note,time:new Date().toISOString()})}
   invalidate()
   drafts.delete(i)
   lock()
   if(!discard)autosave();else saveInfo()
   if(drafts.size){
    $('status'+i).value=reviews.get(x.id)?.status||'Pending'
    $('note'+i).value=reviews.get(x.id)?.note||''
    $('dirty'+i).textContent='Finish remaining reviews to refresh totals.'
    return
   }
   paint()
   if($('item'+i)){$('item'+i).open=true;$('item'+i).scrollIntoView({block:'nearest'})}
  }

  }
  if(printing){
   const by=esc(clean(v('author')))+', '+esc(clean(v('position')))
   const scope=esc(params.scope)
   const sources=uniq([...rows.flatMap(r=>r.evidence.map(t=>t.src.replace(/ · row \d+$/,''))),...comparison.exceptions.flatMap(x=>x.source.split(' • ').filter(v=>v.includes(' · row ')).map(v=>v.replace(/ · row \d+$/,'')))])
   const readable=d=>new Date(d+'T12:00:00Z').toLocaleDateString('en-US',{timeZone:'UTC',dateStyle:'long'})
   const reportDate=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',dateStyle:'long'}).format(new Date())
   const summary=v('layout')==='Summary only',events=v('layout')==='Include event history'
   const ordered=[...rows].sort((a,b)=>a.name.localeCompare(b.name)||a.start-b.start)
   const stampText=t=>t==null?'—':displayTime(t)
   let doc='<h1>Confidential Statement of Facts</h1>RT Driver Audit &nbsp; | &nbsp; '+scope+
    '<dl><dt>'+(drivers.length===1?'Employee':'Group')+'</dt><dd>'+(drivers.length===1?display(drivers[0]):drivers.length+' drivers listed below')+'</dd>'+
    '<dt>Prepared by</dt><dd>'+by+'</dd><dt>Review period</dt><dd>'+(from===to?readable(from):readable(from)+' through '+readable(to))+' (shift start dates)</dd><dt>Report date</dt><dd>'+reportDate+'</dd><dt>Subject</dt><dd>ELD duty status and final vehicle return to '+esc(shop)+'</dd></dl>'+
    '<h3>1. Purpose and scope</h3><p>This review compares Samsara Hours of Service and Trip History records before departure, between trips and after the final return. It identifies intervals for management verification.</p>'+
    '<h3>2. Summary of recorded activity</h3><p>The review covered '+rows.length+(rows.length===1?' shift':' shifts')+'. Matched final returns totaled '+matched.length+'. Unreconciled shifts totaled '+(rows.length-matched.length)+'. Complete shifts totaled '+total(rows,'span')+' including breaks. Time after matched returns totaled '+total(matched,'after')+' elapsed and '+total(matched,'on')+' recorded as On Duty. The mean elapsed interval was '+avg(matched)+' per matched shift.</p>'+
    table('Driver|Shifts|Matched|Full span|Elapsed after|On Duty after|Mean elapsed|Extended or higher',drivers.map(n=>{
     const a=rows.filter(r=>r.name===n),m=a.filter(r=>r.after!=null)
     return [display(n),a.length,m.length,total(a,'span'),total(m,'after'),total(m,'on'),avg(m),m.filter(r=>level(r)>=3).length]
    }))+
    '<p>All times are Eastern. Durations use hours, minutes and seconds. A dash indicates unavailable data. Incomplete spans are excluded from full hours. Unmatched returns are excluded from return totals and means.</p>'
   const unresolved=flagged.filter(x=>!['Work verified','Resolved','Record corrected'].includes(x.review.status)).length
   doc+='<p><strong>Outstanding review</strong> • '+unresolved+' flagged intervals remain open. '+decisions.filter(x=>x?.decision==='Data unavailable').length+' schedule exceptions lack sufficient data. Saving this statement does not resolve open findings.</p>'
   doc+=summaryRoster()+fullSummary+timeNote+(summary?'':orphanSummary)
   if(!summary){
    doc+='<h3>3. Chronological duty-status and trip review</h3>'
    for(const r of ordered){
     const peers=base.filter(p=>p.name!==r.name&&p.shift===r.shift&&r.assignment&&p.assignment===r.assignment&&p.after!=null)
     doc+='<div class="entry"><strong>'+display(r.name)+' &nbsp; | &nbsp; '+r.workDay+' &nbsp; | &nbsp; '+(r.shift==='D'?'Day':'Night')+' shift &nbsp; | &nbsp; Unit '+esc(r.vehicles.join(', ')||'unavailable')+'</strong>'+
      table('On Duty|Final shop return|Off Duty|Full span|Elapsed after|On Duty after',[[stampText(r.start),stampText(r.arrival),stampText(r.end),duration(r.span),duration(r.after),duration(r.on)]])+
      '<strong>'+(r.after==null?'Return unverified':levels[level(r)])+'</strong>'+esc(r.flags.length?' • '+r.flags.join(' • '):'')+
      (r.notes.length?'<small>Log remarks — '+esc(r.notes.join(' • '))+'</small>':'')+
      (r.assignment?'<small>Scheduled pad — '+esc(r.assignment)+' • Other drivers on this shift and pad averaged '+avg(peers)+' across '+peers.length+' matched shifts.</small>':'')+'</div>'
     for(const x of r.items.filter(x=>x.flag||x.review.note||x.review.status))doc+='<div class="entry">'+finding(x)+disposition(x)+'</div>'
    }
   }
   const n=summary?3:4
   doc+='<h3>'+n+'. Record reconciliation and sources</h3><p>Shifts are separated by '+rest+' hours of rest. Scheduled shift assignments take precedence. For inferred shifts, starts before 11:00 are classified as day and later starts as night. Check inferred assignments and incomplete records against dispatch.</p>'+
    '<p>Review levels in minutes • '+levels.map((l,i)=>l+(i===4?' above '+limits[3]:' through '+limits[i])).join(' • ')+'. These levels prioritize review. They do not establish whether the driver performed work, received pay or acted intentionally.</p>'+
    (manifest.some(f=>f.library)?'<p>Used '+manifest.filter(f=>f.library).length+' regional library files verified by SHA-256 and '+manifest.filter(f=>!f.library).length+' one-time uploads. Bracketed IDs identify the original files by the first 12 characters of their SHA-256 fingerprints.</p>':'')+
    '<small>Source files for these shifts — '+esc(sources.join(' • ')||'See saved audit record for upload manifest')+'</small>'+(events?'<p>Exhibit A contains the underlying entries for the selected shifts.</p>':'')+
    '<div class="sign"><h3>'+(n+1)+'. Submission</h3><p>Submitted for Fleet Operations management review. Inspections, maintenance, paperwork and other work may occur after arrival. The records do not establish when the employee left the premises.</p>'+
    '<p><strong>Prepared by</strong> &nbsp; '+by+'</p><p>Signature ___________________________________ &nbsp; Date __________________</p><p>Received by _________________________________ &nbsp; Date __________________</p></div>'
   if(events){
    doc+='<h3 class="exhibit">Exhibit A &nbsp; | &nbsp; Supporting duty and trip records</h3>'
    for(const r of ordered)doc+='<h3>'+display(r.name)+' • '+r.workDay+'</h3>'+table('Start|End|Event|Location and remarks|Source',r.evidence.map(t=>[displayTime(t.start),displayTime(t.end),esc(t.status||'Trip '+t.vehicle),esc([t.from,t.loc,t.remark].filter(Boolean).join(' • ')),esc(t.src)]))
   }
   record={config,limits,rest,layout:v('layout'),coverage:comparison.coverage,unmatchedNames:comparison.unknown.length,totals:{shifts:rows.length,matched:matched.length,span:total(rows,'span'),review:total(rows,'review'),open:total(rows,'open')},checks:flagged.map(x=>({name:x.r.name,kind:x.kind,start:x.a,end:x.b,on:x.seconds,count:x.count,review:x.review})),reviews:[...reviews]}
   const paper=background||$('paper')
   paper.innerHTML=doc
  }
  return true
 }
}
