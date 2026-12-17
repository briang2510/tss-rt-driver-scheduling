export const weekdays=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
export const codes={D:'Day shift',N:'Night shift',R:'Weekly reset',F:'Scheduled day off',O:'Off rotation',H:'Holiday off',P:'Approved time off',T:'Training',A:'Absent',LV:'On leave',X:'Not on roster'};
export const MULTIPLE='Multiple — Dispatch will advise each load';
export function today(){return new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())}
const utc=s=>Date.parse(s+'T00:00:00Z');
export const daysBetween=(a,b)=>Math.round((utc(b)-utc(a))/86400000);
export function dates(month){const [y,m]=month.split('-').map(Number);return Array.from({length:new Date(Date.UTC(y,m,0)).getUTCDate()},(_,i)=>`${month}-${String(i+1).padStart(2,'0')}`)}
export const sorted=drivers=>[...drivers].sort((a,b)=>a.last.localeCompare(b.last)||a.first.localeCompare(b.first));
export const fullName=d=>`${d.last}, ${d.first}`;
export const truckKey=t=>(t||'').trim().toUpperCase();
const periodOn=(d,date,kind)=>(d.leavePeriods||[]).find(p=>!p.cancelled&&(p.kind||'leave')===kind&&p.from<=date&&(!p.to||date<=p.to));
export const leaveOn=(d,date)=>periodOn(d,date,'leave');
export const timeOffOn=(d,date)=>periodOn(d,date,'timeoff');
export function schedule(d,date,overrides={}){
 const base={truck:truckAssignment(d,date),...padAssignment(d,date)};
 if(date<d.start||(d.terminated&&date>=d.terminated))return {...base,code:'X'};
 const plan=rotationPlan(d,date);
 const cycle=((daysBetween(plan.anchor,date)%28)+28)%28;
 const weekday=new Date(utc(date)).getUTCDay();
 let code=plan.rotation==='21/7'&&cycle>=21?'O':weekday===plan.reset?'R':plan.rotation==='5/2'&&weekday===plan.secondOff?'F':d.shift;
 const o=overrides[d.id+'|'+date]||{};
 if(o.code)code=o.code==='W'?d.shift:o.code;
 if(leaveOn(d,date))return {...base,...o,code:'LV',underlyingCode:code};
 if(timeOffOn(d,date)&&['D','N','T'].includes(code))return {...base,...o,code:'P',underlyingCode:code};
 return {...base,...o,code};
}
export const working=s=>s.code==='D'||s.code==='N';
export const padLabel=s=>s.padMode==='multiple'?MULTIPLE:s.pad||'Not assigned';
export const absent=(state,id,date)=>Boolean(state.absences?.[id+'|'+date]?.active);
export function daily(state,date){return sorted(state.drivers).map(d=>{const s=schedule(d,date,state.overrides);return {d,s,code:absent(state,d.id,date)&&['D','N','T'].includes(s.code)?'A':s.code}}).filter(x=>x.code!=='X')}
export function partners(d,date,drivers,overrides){const s=schedule(d,date,overrides);if(!s.truck)return [];const possible=sorted(drivers.filter(p=>p.id!==d.id&&p.shift!==d.shift&&schedule(p,date,overrides).code!=='X'&&truckKey(schedule(p,date,overrides).truck)===truckKey(s.truck)));const relief=possible.filter(p=>schedule(p,date,overrides).reliefFor);if(relief.length)return relief;const preferred=possible.filter(p=>p.id===d.partner);return preferred.length?preferred:possible;}
export function relief(state,date){const rows=daily(state,date);return rows.filter(x=>(['O','H','P','A'].includes(x.code)||(x.code==='LV'&&['D','N','O','H','P'].includes(x.s.underlyingCode)))&&x.s.truck&&(x.code!=='A'||working(x.s))&&!rows.some(y=>y.d.id!==x.d.id&&y.d.shift===x.d.shift&&working(y.s)&&y.code!=='A'&&truckKey(y.s.truck)===truckKey(x.s.truck)));}
export function conflicts(state,date){const groups={};for(const x of daily(state,date)){if(!working(x.s)||x.code==='A'||!x.s.truck)continue;const k=x.d.shift+'|'+truckKey(x.s.truck);(groups[k]??=[]).push(x)}return Object.values(groups).filter(g=>g.length>1)}

// Monthly audit uses reconstructed schedules and saved attendance reports, not verified attendance.
export function monthlyAudit(state,d,month,asOf=today()){
 const rows=dates(month).map(day=>{const slot=schedule(d,day,state.overrides),absence=state.absences?.[d.id+'|'+day],late=state.lateReports?.[d.id+'|'+day],early=state.earlyReports?.[d.id+'|'+day];return {day,slot,absence,late,early,code:absence?.active&&['D','N','T'].includes(slot.code)?'A':slot.code}});
 const past=rows.filter(r=>r.day<=asOf), scheduled=past.filter(r=>['D','N','T'].includes(r.slot.code));
 const attendanceDays=past.filter(r=>!['LV','P'].includes(r.slot.code));const absentDays=attendanceDays.filter(r=>r.absence?.active).length,lateDays=attendanceDays.filter(r=>r.late?.active).length;
 return {rows,scheduled:scheduled.length,scheduledHauling:scheduled.filter(r=>working(r.slot)).length,training:scheduled.filter(r=>r.slot.code==='T').length,absentDays,lateDays,earlyDays:attendanceDays.filter(r=>r.early?.active).length,earlyMinutes:attendanceDays.filter(r=>r.early?.active&&Number.isInteger(r.early.minutes)).reduce((sum,r)=>sum+r.early.minutes,0),unknownEarlyMinutes:attendanceDays.filter(r=>r.early?.active&&r.early.minutes==null).length,lateMinutes:attendanceDays.filter(r=>r.late?.active&&Number.isInteger(r.late.minutes)).reduce((sum,r)=>sum+r.late.minutes,0),unknownLateMinutes:attendanceDays.filter(r=>r.late?.active&&r.late.minutes==null).length,counts:Object.fromEntries(['R','F','O','H','P','LV'].map(c=>[c,past.filter(r=>r.slot.code===c).length]))};
}

// Recurring pad allocation is independent of the rotation and dated schedule exceptions.
export function padAssignment(d,date){const event=(d.padHistory||[]).filter(x=>x.from<=date).sort((a,b)=>b.from.localeCompare(a.from))[0];return {pad:event?.pad??d.pad??'',padMode:event?.padMode??d.padMode??'single'}}
export function padCatalog(state){if(Array.isArray(state.pads))return state.pads;const names=new Set();for(const d of state.drivers){if(d.padMode!=='multiple'&&d.pad)names.add(d.pad);for(const h of d.padHistory||[])if(h.padMode==='single'&&h.pad)names.add(h.pad)}for(const o of Object.values(state.overrides||{}))if(o.pad&&o.padMode!=='multiple')names.add(o.pad);return [...names].sort().map(name=>({name,active:true}))}
export function availablePool(state,date){return sorted(state.drivers.filter(d=>!timeOffOn(d,date)&&!['X','LV'].includes(schedule(d,date,state.overrides).code)&&(!padAssignment(d,date).pad||padAssignment(d,date).padMode==='multiple')))}
export function setPad(d,date,pad='',padMode='single'){d.padHistory=[...(d.padHistory||[]).filter(x=>x.from<date),{from:date,pad,padMode}]}
export function allocatePad(state,ids,date,pad='',padMode='single'){if(!ids.length)throw Error('Select at least one driver');if(padMode==='single'&&pad&&!padCatalog(state).some(p=>p.name===pad&&p.active))throw Error('Choose an active pad');const pool=new Set(availablePool(state,date).map(d=>d.id));for(const id of ids){const d=state.drivers.find(x=>x.id===id);if(!d||timeOffOn(d,date)||['X','LV'].includes(schedule(d,date,state.overrides).code))throw Error('Driver is not available for allocation on selected date');if(padMode==='single'&&pad&&!pool.has(id))throw Error('Release the existing pad assignment first')}for(const id of ids){const d=state.drivers.find(x=>x.id===id);setPad(d,date,pad,padMode);for(const [key,o] of Object.entries(state.overrides||{})){const [who,when]=key.split('|');if(who===id&&when>=date&&!o.reliefFor){delete o.pad;delete o.padMode;if(!Object.keys(o).length)delete state.overrides[key]}}}}
export function deactivatePad(state,name,date){state.pads=padCatalog(state);const p=state.pads.find(x=>x.name===name);if(!p)throw Error('Pad not found');p.active=false;for(const d of state.drivers){const current=padAssignment(d,date);const future=(d.padHistory||[]).filter(h=>h.from>date).map(h=>h.padMode==='single'&&h.pad===name?{...h,pad:''}:h);const prior=(d.padHistory||[]).filter(h=>h.from<date);d.padHistory=[...prior,{from:date,pad:current.padMode==='single'&&current.pad===name?'':current.pad,padMode:current.padMode},...future]}for(const [key,o] of Object.entries(state.overrides||{})){if(key.split('|')[1]>=date&&o.pad===name&&o.padMode!=='multiple'){o.pad='';o.padMode='single'}}}

// Recurring plan history: legacy restart records contain only from and reset.
export function rotationPlan(d,date){
 let plan={rotation:d.rotation,anchor:d.anchor,reset:d.reset,secondOff:d.secondOff??(d.reset+1)%7};
 for(const h of (d.rotationHistory||[]).filter(h=>h.from<=date).sort((a,b)=>a.from.localeCompare(b.from))){
  plan={rotation:h.rotation??plan.rotation,anchor:h.anchor??h.from,reset:h.reset,secondOff:h.secondOff??(h.reset+1)%7};
 }
 return plan;
}
const validDay=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(utc(s))&&new Date(utc(s)).toISOString().slice(0,10)===s;
export function changeSchedulePlan(d,from,plan){
 if(!validDay(from)||from<d.start||(d.terminated&&from>=d.terminated))throw Error('Choose an effective date while the driver is active');
 if(!['21/7','6/1','5/2'].includes(plan.rotation)||!validDay(plan.anchor)||!Number.isInteger(plan.reset)||plan.reset<0||plan.reset>6)throw Error('Invalid recurring schedule');
 const secondOff=plan.secondOff??(plan.reset+1)%7;
 if(plan.rotation==='5/2'&&(!Number.isInteger(secondOff)||secondOff<0||secondOff>6||secondOff===plan.reset))throw Error('Choose two different days off for 5/2');
 d.rotationHistory=[...(d.rotationHistory||[]).filter(h=>h.from<from),{from,rotation:plan.rotation,anchor:plan.anchor,reset:plan.reset,secondOff:plan.rotation==='5/2'?secondOff:(plan.reset+1)%7}];
}
export function startNewRotation(d,from,reset){
 if(!validDay(from))throw Error('Choose a valid date');
 if(rotationPlan(d,from).rotation!=='21/7')throw Error('Only 21/7 drivers have a rotation to restart');
 if(schedule(d,from,{}).code!=='O')throw Error('New rotation must start during the existing scheduled week off; use a temporary work-over for other dates');
 if(new Date(utc(from)).getUTCDay()===reset)throw Error('Choose a reset weekday different from the new working start date');
 changeSchedulePlan(d,from,{rotation:'21/7',anchor:from,reset});
}

// Independent regional truck inventory. Existing truck numbers are imported lazily.
export const truckStatuses=['Running','Down for Service','Out of Service','Inactive'];
export function truckAssignment(d,date){return (d.truckHistory||[]).filter(h=>h.from<=date).sort((a,b)=>b.from.localeCompare(a.from))[0]?.truck??d.truck??''}
export function truckCatalog(state){const map=new Map((state.trucks||[]).map(t=>[truckKey(t.number),{...t}]));const add=n=>{const number=truckKey(n);if(number&&!map.has(number))map.set(number,{number,status:'Running',trainer:false,notes:'',expected:'',changed:'',verified:false})};for(const d of state.drivers||[]){add(d.truck);for(const h of d.truckHistory||[])add(h.truck)}for(const o of Object.values(state.overrides||{}))add(o.truck);return [...map.values()].sort((a,b)=>a.number.localeCompare(b.number,undefined,{numeric:true}))}
export function truckByNumber(state,n){return truckCatalog(state).find(t=>truckKey(t.number)===truckKey(n))}
export const assignableTruck=(t,training=false)=>!!t&&t.status==='Running'&&(training||!t.trainer);
export function addTrucks(state,raw){state.trucks=truckCatalog(state);const seen=new Set(state.trucks.map(t=>truckKey(t.number)));let count=0;for(const item of raw.split(/[\r\n,;]+/)){const number=truckKey(item.trim().replace(/^"|"$/g,''));if(!number||['TRUCK','TRUCK NUMBER','NUMBER','UNIT'].includes(number)||seen.has(number))continue;if(number.length>120||/[\x00-\x1f]/.test(number))throw Error('Invalid truck number');if(state.trucks.length>=2000)throw Error('Maximum 2000 trucks');state.trucks.push({number,status:'Running',trainer:false,notes:'',expected:'',changed:today(),verified:false});seen.add(number);count++}return count}
export function setTruck(d,from,number){if(!validDay(from)||from<d.start||(d.terminated&&from>=d.terminated))throw Error('Choose a date while driver is active');d.truckHistory=[...(d.truckHistory||[]).filter(h=>h.from<from),{from,truck:truckKey(number)}];d.partner=''}
export function truckPool(state,date,number){return sorted(state.drivers.filter(d=>!timeOffOn(d,date)&&!['X','LV'].includes(schedule(d,date,state.overrides).code)&&(!truckAssignment(d,date)||truckKey(truckAssignment(d,date))===truckKey(number))))}
export function allocateTruck(state,ids,date,number){const t=truckByNumber(state,number);if(!assignableTruck(t))throw Error('Select a running non-trainer truck');if(!ids.length)throw Error('Check at least one driver');const ds=ids.map(id=>state.drivers.find(d=>d.id===id));if(ds.some(d=>!d||!truckPool(state,date,number).some(p=>p.id===d.id)))throw Error('Release existing permanent assignment first');for(const sh of ['D','N']){const selected=ds.filter(d=>d.shift===sh);const existing=state.drivers.filter(d=>d.shift===sh&&schedule(d,date,state.overrides).code!=='X'&&truckKey(truckAssignment(d,date))===truckKey(number));if(new Set([...selected,...existing].map(d=>d.id)).size>1)throw Error('Only one permanent driver per shift in this pool')}
 for(const d of ds)setTruck(d,date,number);
}
export function truckIssues(state,date){const catalog=new Map(truckCatalog(state).map(t=>[truckKey(t.number),t]));return daily(state,date).filter(x=>['D','N','T'].includes(x.code)&&(!x.s.truck?working(x.s):!assignableTruck(catalog.get(truckKey(x.s.truck)),x.code==='T')))}
export function fleetStats(state,date){const trucks=truckCatalog(state),counts=Object.fromEntries(truckStatuses.map(s=>[s,trucks.filter(t=>t.status===s).length]));const active=trucks.length-counts.Inactive;const issues=truckIssues(state,date);return {total:trucks.length,counts,active,trainer:trucks.filter(t=>t.trainer).length,runningTrainer:trucks.filter(t=>t.trainer&&t.status==='Running').length,unverified:trucks.filter(t=>!t.verified).length,availability:active?Math.round(counts.Running/active*1000)/10:null,replacements:new Set(issues.filter(x=>x.s.truck).map(x=>truckKey(x.s.truck))).size,unassigned:issues.filter(x=>!x.s.truck).length,issues:issues.map(x=>({name:fullName(x.d),truck:x.s.truck,shift:x.d.shift,code:x.code,reason:!x.s.truck?'No truck assigned':catalogReason(trucks.find(t=>t.number===truckKey(x.s.truck)),x.code)}))}}
function catalogReason(t,code){return !t?'Unknown truck':t.status!=='Running'?t.status:t.trainer&&code!=='T'?'Reserved trainer truck':'Not available'}
