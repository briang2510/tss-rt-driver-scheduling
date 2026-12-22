import {sourceRequest,verifyManifest} from './audit-sources.mjs'
import {driverReviews,isChad} from './public/audit-review.mjs'
import {schedule,today,padCatalog,truckCatalog,truckStatuses,truckKey,assignableTruck,truckAssignment} from './public/schedule.mjs';
const json=(x,status=200,headers={})=>new Response(JSON.stringify(x),{status,headers:{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers}});
const enc=new TextEncoder();
async function sign(v,key){const k=await crypto.subtle.importKey('raw',enc.encode(key),{name:'HMAC',hash:'SHA-256'},false,['sign']);return Array.from(new Uint8Array(await crypto.subtle.sign('HMAC',k,enc.encode(v))),b=>b.toString(16).padStart(2,'0')).join('')}
async function equal(a,b,key){const x=await sign(a,key),y=await sign(b,key);let diff=0;for(let i=0;i<x.length;i++)diff|=x.charCodeAt(i)^y.charCodeAt(i);return diff===0}
const cookie=(v,max)=>`sched_session=${v}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${max}`;
async function getRole(req,env){const v=(req.headers.get('Cookie')||'').match(/(?:^|;\s*)sched_session=([^;]+)/)?.[1];if(!v||!env.SESSION_SECRET)return null;const [r,e,s]=v.split('.');if(!['admin','D','N','driver'].includes(r)||!Number.isFinite(+e)||+e<Date.now()||!s)return null;return await equal(s,await sign(`${r}.${e}`,env.SESSION_SECRET),env.SESSION_SECRET)?r:null}
const str=(v,max=120)=>typeof v==='string'&&v.length<=max;
const absenceReasons=['Sick','Called off','No call / no show','Excused absence','Unexcused absence','Other','Not specified'];
const leaveReasons=['Medical','Family','Military','Personal','Bereavement','Parental','Workers compensation','Administrative','Other'];
const timeOffReasons=["Personal request","Family commitment","Vacation","Appointment","Medical appointment","Bereavement","Military obligation","Other","No reason given"];
const earlyReasons=["Sick / illness","Family emergency","Personal reason","Medical appointment","Approved early release","HOS limit","Truck / equipment issue","Weather / road conditions","Operational release","Left without approval","Other","No reason given"];
const date=v=>str(v,10)&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&!isNaN(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
function validate(s){
 if(!s||!Array.isArray(s.drivers)||s.drivers.length>2000||!Array.isArray(s.holidays)||s.holidays.length>2000||!s.overrides||Array.isArray(s.overrides)||typeof s.overrides!=='object')return false;
 const ids=new Set();for(const d of s.drivers){if(!str(d.id,64)||!d.id||ids.has(d.id)||!str(d.first)||!d.first.trim()||!str(d.last)||!d.last.trim()||!str(d.phone,40)||!['D','N'].includes(d.shift)||!['21/7','6/1','5/2'].includes(d.rotation)||!date(d.start)||!date(d.anchor)||!Number.isInteger(d.reset)||d.reset<0||d.reset>6||(d.secondOff!==undefined&&(!Number.isInteger(d.secondOff)||d.secondOff<0||d.secondOff>6||(d.rotation==='5/2'&&d.secondOff===d.reset)))||!str(d.truck)||!str(d.pad)||!str(d.partner||'',64)||!['single','multiple'].includes(d.padMode)||!(d.terminated===null||date(d.terminated)))return false;ids.add(d.id)}
 if(s.pads!==undefined&&(!Array.isArray(s.pads)||s.pads.length>2000||s.pads.some(p=>!p||!str(p.name)||!p.name.trim()||typeof p.active!=='boolean')||new Set(s.pads.map(p=>p.name.toLowerCase())).size!==s.pads.length))return false;for(const d of s.drivers){if(d.padHistory!==undefined&&(!Array.isArray(d.padHistory)||d.padHistory.length>5000||d.padHistory.some(h=>!h||!date(h.from)||!str(h.pad)||!['single','multiple'].includes(h.padMode))||new Set(d.padHistory.map(h=>h.from)).size!==d.padHistory.length))return false;}
 for(const d of s.drivers){if(d.rotationHistory!==undefined&&(!Array.isArray(d.rotationHistory)||d.rotationHistory.length>5000||d.rotationHistory.some(h=>!h||!date(h.from)||h.from<d.start||!Number.isInteger(h.reset)||h.reset<0||h.reset>6||(h.rotation!==undefined&&!['21/7','6/1','5/2'].includes(h.rotation))||(h.anchor!==undefined&&!date(h.anchor))||(h.secondOff!==undefined&&(!Number.isInteger(h.secondOff)||h.secondOff<0||h.secondOff>6||(h.rotation==='5/2'&&h.secondOff===h.reset))))||new Set(d.rotationHistory.map(h=>h.from)).size!==d.rotationHistory.length))return false;}
 if(s.trucks!==undefined&&(!Array.isArray(s.trucks)||s.trucks.length>2000||s.trucks.some(t=>!t||!str(t.number)||!t.number.trim()||!truckStatuses.includes(t.status)||typeof t.trainer!=='boolean'||!str(t.notes||'',500)||!(t.expected===''||t.expected===undefined||date(t.expected))||!(t.changed===''||t.changed===undefined||date(t.changed))||typeof t.verified!=='boolean')||new Set(s.trucks.map(t=>truckKey(t.number))).size!==s.trucks.length))return false;
 for(const d of s.drivers)if(d.truckHistory!==undefined&&(!Array.isArray(d.truckHistory)||d.truckHistory.length>5000||d.truckHistory.some(h=>!h||!date(h.from)||h.from<d.start||!str(h.truck))||new Set(d.truckHistory.map(h=>h.from)).size!==d.truckHistory.length))return false;
 const hids=new Set();for(const h of s.holidays){if(!str(h.id,64)||!h.id||hids.has(h.id)||!date(h.date)||!str(h.name)||!h.name.trim()||!Number.isInteger(h.count)||h.count<0||h.count>2000)return false;hids.add(h.id)}
 if(Object.keys(s.overrides).length>50000)return false;
 for(const [k,o] of Object.entries(s.overrides)){const [id,day,...rest]=k.split('|');if(rest.length||!ids.has(id)||!date(day)||!o||typeof o!=='object'||Array.isArray(o)||Object.keys(o).some(x=>!['code','truck','pad','padMode','training','reliefFor'].includes(x))||!['W','R','O','H','P','T',''].includes(o.code||'')||(o.training!==undefined&&!str(o.training,500))||(o.reliefFor!==undefined&&!ids.has(o.reliefFor))||(o.truck!==undefined&&!str(o.truck))||(o.pad!==undefined&&!str(o.pad))||(o.padMode!==undefined&&!['single','multiple'].includes(o.padMode)))return false}
 return s.drivers.every(d=>!d.partner||ids.has(d.partner));
}
export default {async fetch(req,env){try{
 const url=new URL(req.url),p=url.pathname;if(!p.startsWith('/api/'))return env.ASSETS.fetch(req);
 if(req.method!=='GET'&&req.headers.get('Origin')!==url.origin)return json({error:'Invalid request origin'},403);
 let role=await getRole(req,env);
 if(p==='/api/audit-sources'){
  if(role!=='admin')return json({error:'Management sign-in required'},403)
  return await sourceRequest(req,env)
 }
 if(p==='/api/login'&&req.method==='POST'){
  if(!env.SESSION_SECRET||env.SESSION_SECRET.length<32)return json({error:'Administrator must configure a session secret'},503);
  const {role:r,password}=await req.json();const target={admin:env.ADMIN_PASSWORD,D:env.DAY_LEAD_PASSWORD,N:env.NIGHT_LEAD_PASSWORD,driver:env.DRIVER_PASSWORD}[r];
  const key=req.headers.get('CF-Connecting-IP')||'unknown',bucket=Math.floor(Date.now()/900000);
  const row=await env.DB.prepare('INSERT INTO login_attempts(key,count,bucket) VALUES (?,1,?) ON CONFLICT(key) DO UPDATE SET count=CASE WHEN bucket=excluded.bucket THEN count+1 ELSE 1 END,bucket=excluded.bucket RETURNING count').bind(key,bucket).first();
  if(row.count>15)return json({error:'Too many attempts. Try again later.'},429);
  if(!['admin','D','N','driver'].includes(r)||!target||typeof password!=='string'||password.length>512||!await equal(password,target,env.SESSION_SECRET))return json({error:'Incorrect password or role not configured'},401);
  if(env.REQUIRE_REGION_ENTRY&&r!=='driver'&&!role)return json({error:'Enter your regional password before opening this portal'},403);
  const e=Date.now()+8*3600000,v=`${r}.${e}`;return json({role:r},200,{'Set-Cookie':cookie(`${v}.${await sign(v,env.SESSION_SECRET)}`,28800)});
 }
 if(p==='/api/logout'&&req.method==='POST')return json({},200,{'Set-Cookie':cookie('',0)});
 if(p==='/api/driver-audit'){
  if(role!=='admin')return json({error:'Management sign-in required'},403)
  const db=env.DB
  await db.prepare('CREATE TABLE IF NOT EXISTS rt_auditors (id TEXT PRIMARY KEY,name TEXT NOT NULL,title TEXT NOT NULL,created TEXT NOT NULL,retired TEXT)').run()
  await db.prepare('CREATE TABLE IF NOT EXISTS rt_reviews (id TEXT PRIMARY KEY,created TEXT NOT NULL,auditor TEXT NOT NULL,scope TEXT NOT NULL,start TEXT NOT NULL,finish TEXT NOT NULL,record TEXT NOT NULL)').run()
  await db.prepare('CREATE TABLE IF NOT EXISTS rt_review_changes (audit_id TEXT NOT NULL,revision INTEGER NOT NULL,entry TEXT NOT NULL,PRIMARY KEY(audit_id,revision))').run()
  if(req.method==='GET'){
   if(url.searchParams.get('view')==='drivers'){
    // Page by filing time, not by driver name. No compressed reports or full source logs in this listing.
    const cursor=url.searchParams.get('before')||'',lastId=url.searchParams.get('lastId')||''
    const result=await db.prepare(`SELECT id,created,scope,start,finish,auditor,json_extract(record,'$.draft') AS draft,
     json_extract(record,'$.coverage') AS coverage,
     (SELECT json_group_array(json_object('id',e.value->>'id','name',e.value->>'name','reason',e.value->>'reason','attendanceType',e.value->>'attendanceType','decision',e.value->>'decision')) FROM json_each(record,'$.exceptions') e) AS exceptions,
     (SELECT json_group_array(json_object('name',c.value->>'name')) FROM json_each(record,'$.checks') c) AS checks,
     (SELECT json_group_array(json_object('kind',entry->>'kind','index',entry->>'index','driverId',entry->>'driverId','value',entry->>'value','saved',entry->>'saved')) FROM (SELECT entry FROM rt_review_changes WHERE audit_id=r.id ORDER BY revision)) AS revisions
     FROM rt_reviews r WHERE ?='' OR (created,id)<(?,?) ORDER BY created DESC,id DESC LIMIT 30`).bind(cursor,cursor,lastId).all()
    const audits=result.results.map(({coverage,exceptions,checks,revisions,...row})=>{
     const list=driverReviews({coverage:JSON.parse(coverage||'[]'),exceptions:JSON.parse(exceptions),checks:JSON.parse(checks)},JSON.parse(revisions))
     return {...row,drivers:list.map(d=>({id:d.id,name:d.name,pending:d.pending,required:d.required.length,signed:d.signed?.saved||null}))}
    })
    return json({audits,more:audits.length===30})
   }
   const id=url.searchParams.get('id')
   if(id){
    const row=await db.prepare('SELECT * FROM rt_reviews WHERE id=?').bind(id).first()
    if(!row)return json({error:'Audit not found'},404)
    const entries=await db.prepare('SELECT entry FROM rt_review_changes WHERE audit_id=? ORDER BY revision').bind(id).all()
    return json({...row,revisions:entries.results.map(r=>JSON.parse(r.entry))})
   }
   const managers=(await db.prepare('SELECT id,name,title FROM rt_auditors WHERE retired IS NULL ORDER BY name COLLATE NOCASE').all()).results
   const term='%'+(url.searchParams.get('search')||'').trim().slice(0,120)+'%'
   const offset=Math.max(0,parseInt(url.searchParams.get('offset'),10)||0)
   const history=(await db.prepare(`SELECT id,created,auditor,scope,start,finish,json_extract(record,'$.draft') AS draft,(SELECT COUNT(*) FROM rt_review_changes WHERE audit_id=rt_reviews.id) AS revisions FROM rt_reviews WHERE id LIKE ? OR auditor LIKE ? OR scope LIKE ? OR start LIKE ? OR finish LIKE ? OR EXISTS(SELECT 1 FROM json_each(rt_reviews.record,'$.coverage') AS d WHERE json_extract(d.value,'$.name') LIKE ?) ORDER BY created DESC,id DESC LIMIT 100 OFFSET ?`).bind(term,term,term,term,term,term,offset).all()).results
   return json({managers,history})
  }
  if(req.method!=='POST')return json({error:'Unsupported method'},405)
  const body=await req.json(),now=new Date().toISOString()
  const valid=(v,n)=>typeof v==='string'&&v.trim().length>0&&v.length<=n
  if(body.action==='add'){
   if(!valid(body.name,100)||!valid(body.title,130)||!/[\p{L}]/u.test(body.name)||!/[\p{L}]/u.test(body.title))return json({error:'Enter a name and job title'},400)
   const id=crypto.randomUUID()
   const result=await db.prepare('INSERT INTO rt_auditors(id,name,title,created) SELECT ?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM rt_auditors WHERE lower(name)=lower(?) AND retired IS NULL)').bind(id,body.name.trim(),body.title.trim(),now,body.name.trim()).run()
   return result.meta.changes?json({id}):json({error:'Name already active. Use a distinguishing initial if needed.'},409)
  }
  if(!valid(body.manager,60))return json({error:'Select a manager'},400)
  const m=await db.prepare('SELECT * FROM rt_auditors WHERE id=? AND retired IS NULL').bind(body.manager).first()
  if(!m)return json({error:'Reviewer is no longer active. Refresh the roster.'},409)
  if(body.action==='retire'){
   await db.prepare('UPDATE rt_auditors SET retired=? WHERE id=?').bind(now,m.id).run()
   return json({ok:true})
  }
  if(body.action==='revise'){
   const {id,revision,kind,index,value,reason}=body
   if(!valid(id,60)||!Number.isInteger(revision)||revision<0||!valid(reason,1500)||!valid(value,1500))return json({error:'Select a reviewer and enter the change and supporting evidence.'},400)
   const original=await db.prepare('SELECT record FROM rt_reviews WHERE id=?').bind(id).first()
   if(!original)return json({error:'Audit not found'},404)
   const audit=JSON.parse(original.record)
   if(audit.draft)return json({error:'Finish the draft and file it before recording corrections or sign-off.'},409)
   let driverId=null
   if(kind==='attendance'||kind==='signoff'){
    if(!isChad(m.name))return json({error:'Select Chad Kerns from the active management roster for this review.'},403)
    const entries=(await db.prepare('SELECT entry FROM rt_review_changes WHERE audit_id=? ORDER BY revision').bind(id).all()).results
    if(entries.length!==revision)return json({error:'Audit changed. Reopen the latest version before reviewing.'},409)
    const person=driverReviews(audit,entries.map(e=>JSON.parse(e.entry))).find(d=>d.id===body.driverId)
    if(!person)return json({error:'Driver not in this audit.'},400)
    driverId=person.id
    if(kind==='attendance'){
     const target=person.required.find(e=>e.index===index)
     if(!target||target.review||value!=='Entry reviewed')return json({error:'Choose a pending attendance entry for this driver.'},400)
    }else if(person.pending||person.signed||index!==-1||value!=='Audit reviewed'){
     return json({error:'Each attendance entry requires review before driver sign-off. Check the latest version.'},409)
    }
   }
   const scheduleEntry=kind==='schedule',item=(scheduleEntry?audit.exceptions:audit.checks)?.[index]
   const allowed=scheduleEntry?['Approved off','Unapproved off','Schedule correction','Verified work','Data unavailable']:['Pending','Awaiting explanation','Dispatch review','Work verified','Record corrected','Resolved']
   if(!['schedule','interval','note','review','attendance','signoff'].includes(kind))return json({error:'Unknown change type'},400)
   if(['schedule','interval'].includes(kind)){
    if(!Number.isInteger(index)||index<0||!item||!allowed.includes(value))return json({error:'Invalid finding or decision'},400)
    if(scheduleEntry&&Array.isArray(item.options)&&!item.options.includes(value))return json({error:'Select a decision allowed for this exception.'},400)
    if(scheduleEntry&&!Array.isArray(item.options)&&['Approved off','Unapproved off'].includes(value)&&!['Approved off','Unapproved off'].includes(item.decision)&&!/^Absence on roster|^Scheduled shift without matching work/.test(item.reason||''))return json({error:'This exception is not a time-off decision.'},400)
   }else if(kind!=='attendance'&&index!==-1)return json({error:'Invalid review reference'},400)
   const change={kind,index,driverId,value:value.trim(),reason:reason.trim(),reviewer:{id:m.id,name:m.name,title:m.title},saved:now,revision:revision+1}
   const put=await db.prepare('INSERT OR IGNORE INTO rt_review_changes(audit_id,revision,entry) SELECT ?,?,? WHERE (SELECT COALESCE(MAX(revision),0) FROM rt_review_changes WHERE audit_id=?)=? AND EXISTS(SELECT 1 FROM rt_auditors WHERE id=? AND retired IS NULL)').bind(id,revision+1,JSON.stringify(change),id,revision,m.id).run()
   return put.meta.changes?json(change):json({error:'The audit or reviewer changed. Reopen History and review the latest version before saving.'},409)
  }
  const day=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d
  const draft=body.action==='autosave',updating=body.draftVersion>0
  if((!draft&&body.action!=='finalize')||!day(body.from)||!day(body.to)||body.from>body.to||body.to>today()||!valid(body.scope,240)||!Array.isArray(body.exceptions)||!Array.isArray(body.changes)||body.changes.some(x=>!x||typeof x!=='object')||!Array.isArray(body.sources)||!body.sources.length||!valid(body.id,60))return json({error:'Incomplete audit record'},400)
  if(body.exceptions.some(x=>{
   if(!x)return true
   if(draft&&x.decision==null&&x.note==null)return false
   return !valid(x.note,1000)||!['Approved off','Unapproved off','Schedule correction','Verified work','Data unavailable'].includes(x.decision)||(Array.isArray(x.options)&&!x.options.includes(x.decision))
  }))return json({error:'Complete every schedule review and evidence note.'},400)
  const actor={id:m.id,name:m.name,title:m.title}
  const conflict=()=>json({error:'This draft changed or was filed elsewhere. Reopen it from History to see the latest copy.'},409)
  let prior=null
  if(draft||updating){
   if(!Number.isSafeInteger(body.draftVersion)||body.draftVersion<0||!valid(body.writeId,60)||!valid(body.printSnapshot,1800000)||!Array.isArray(body.coverage)||!Array.isArray(body.checks))return json({error:'Incomplete draft. Reload the portal and try again.'},400)
   if(draft&&!updating&&(isChad(m.name)||!valid(body.workspace,1800000)))return json({error:'Only runs prepared by another reviewer are automatically saved for Chad Kerns.'},400)
   const saved=await db.prepare('SELECT record FROM rt_reviews WHERE id=?').bind(body.id).first()
   if(saved){
    prior=JSON.parse(saved.record)
    // A retry after a lost response must not create or advance a second record.
    if(prior.writeId===body.writeId&&prior.lastEditor?.id===m.id&&!!prior.draft===draft)return json({saved:prior.saved,draft,version:prior.draftVersion})
    if(!updating||!prior.draft||prior.draftVersion!==body.draftVersion)return conflict()
    if(m.id!==prior.reviewer.id&&!isChad(m.name))return json({error:'Select the original preparer or Chad Kerns to continue this draft.'},403)
    const fixed=['mode','scope','driver','from','to','version','sources','coverage','rest','shop']
    const issues=list=>list.map(({decision,note,time,...entry})=>entry)
    if(fixed.some(k=>JSON.stringify(body[k])!==JSON.stringify(prior[k]))||JSON.stringify(issues(body.exceptions))!==JSON.stringify(issues(prior.exceptions)))return conflict()
   }else if(updating)return conflict()
  }
  const row=await db.prepare('SELECT version FROM app_state WHERE id=1').first()
  if(row.version!==body.version)return json({error:'Schedule changed. Start a new audit with the latest roster.'},409)
  if(!await verifyManifest(db,body.sources))return json({error:'Source references do not match the regional catalog. Refresh and run again.'},409)
  const reviewer=prior?.reviewer||actor
  const stamp=draft||updating?{started:prior?.started||now,lastEditor:actor,writeId:body.writeId}:{}
  const changes=body.changes.map(({reviewer,...entry})=>entry)
  if(prior){
   const before=prior.changes.map(({reviewer,...entry})=>entry)
   if(JSON.stringify(changes.slice(0,before.length))!==JSON.stringify(before))return conflict()
  }
  const entry={...body,manager:reviewer.id,reviewer,saved:now,changes:changes.map((x,i)=>prior?.changes[i]||{...x,reviewer:actor})}
  for(const k of ['draft','draftVersion','workspace','lastEditor','started','writeId'])delete entry[k]
  Object.assign(entry,stamp)
  if(draft)Object.assign(entry,{draft:true,draftVersion:body.draftVersion+1,workspace:prior?.workspace||body.workspace})
  const record=JSON.stringify(entry)
  if(enc.encode(record).length>(draft?1800000:950000))return json({error:'Review is too large. Split the date range.'},413)
  if(updating){
   // Compare and swap the same row. A late draft write can never overwrite a filing.
   const put=await db.prepare(`UPDATE rt_reviews SET record=?, created=CASE WHEN ?=1 THEN created ELSE ? END
    WHERE id=? AND json_extract(record,'$.draft')=1 AND json_extract(record,'$.draftVersion')=?
    AND EXISTS(SELECT 1 FROM app_state WHERE id=1 AND version=?)
    AND EXISTS(SELECT 1 FROM rt_auditors WHERE id=? AND retired IS NULL)`).bind(record,draft?1:0,now,body.id,body.draftVersion,body.version,m.id).run()
   return put.meta.changes?json({saved:now,draft,version:entry.draftVersion}):conflict()
  }
  const result=await db.prepare('INSERT OR IGNORE INTO rt_reviews(id,created,auditor,scope,start,finish,record) SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM app_state WHERE id=1 AND version=?) AND EXISTS(SELECT 1 FROM rt_auditors WHERE id=? AND retired IS NULL)').bind(body.id,now,m.name+' — '+m.title,body.scope,body.from,body.to,record,body.version,m.id).run()
  return result.meta.changes?json({saved:now,draft,version:entry.draftVersion}):json({error:'Audit already recorded or roster changed. Check audit history.'},409)
 }
 if(p==='/api/state'&&req.method==='GET'){
  if(!env.ADMIN_PASSWORD||!env.DAY_LEAD_PASSWORD||!env.NIGHT_LEAD_PASSWORD||!env.SESSION_SECRET||env.SESSION_SECRET.length<32)return json({error:'Setup incomplete: configure Worker secrets'},503);
  if(env.DRIVER_PASSWORD&&!role)return json({role:null,locked:true});
  const row=await env.DB.prepare('SELECT version,data FROM app_state WHERE id=1').first();const s=JSON.parse(row.data);
  if(role==='admin')return json({...s,trucks:truckCatalog(s),version:row.version,role});
  const drivers=s.drivers.filter(d=>!d.terminated||d.terminated>today()).map(d=>{const {id,first,last,shift,truck,partner,start,anchor,rotation,reset,secondOff,padMode,pad,padHistory,rotationHistory,truckHistory,terminated,phone}=d;const rest={id,first,last,shift,truck,partner,start,anchor,rotation,reset,secondOff,padMode,pad,padHistory,rotationHistory,truckHistory,terminated,...(d.leavePeriods?{leavePeriods:d.leavePeriods.filter(p=>!p.cancelled).map(({from,to,kind})=>kind==='timeoff'?{from,to,kind}:{from,to})}:{})};return role===d.shift?{...rest,phone}:rest});
  const active=new Set(drivers.map(d=>d.id));const overrides=Object.fromEntries(Object.entries(s.overrides).filter(([k])=>active.has(k.split('|')[0])).map(([k,o])=>[k,{...o,...(o.reliefFor?{reliefFor:true}:{})}]));
  const lateReports=['D','N'].includes(role)?Object.fromEntries(Object.entries(s.lateReports||{}).filter(([k,v])=>k.endsWith('|'+today())&&v.shift===role).map(([k,v])=>[k,{active:v.active,minutes:v.minutes}])):{};
  const earlyReports=['D','N'].includes(role)?Object.fromEntries(Object.entries(s.earlyReports||{}).filter(([k,v])=>k.endsWith('|'+today())&&v.shift===role).map(([k,v])=>[k,{active:v.active,minutes:v.minutes}])):{};
  const absences=['D','N'].includes(role)?Object.fromEntries(Object.entries(s.absences||{}).filter(([k])=>k.endsWith('|'+today())).map(([k,v])=>[k,{active:v.active}])):{};
  return json({drivers,overrides,role,holidays:[],absences,lateReports,earlyReports,...(['D','N'].includes(role)?{trucks:truckCatalog(s).map(({number,status,trainer,verified})=>({number,status,trainer,verified}))}:{})});
 }
 if(p==='/api/state'&&req.method==='PUT'){
  if(role!=='admin')return json({error:'Administrator access required'},403);
  const body=await req.text();if(body.length>1500000)return json({error:'Data too large'},413);
  const {version,data}=JSON.parse(body);if(!Number.isInteger(version)||!validate(data))return json({error:'Invalid schedule data'},400);
  const row=await env.DB.prepare('SELECT version,data FROM app_state WHERE id=1').first();const old=JSON.parse(row.data); if(row.version!==version)return json({error:'Another user changed the schedule. Reload before editing again.'},409);
  // Existing assignments may remain when a truck goes down. Only new/changed assignments must be eligible.
  if(data.trucks!==undefined){const catalog=new Map(truckCatalog(data).map(t=>[truckKey(t.number),t]));const allowed=(number,training=false)=>!number||assignableTruck(catalog.get(truckKey(number)),training);for(const d of data.drivers){const previous=old.drivers.find(x=>x.id===d.id);if((!previous||truckKey(previous.truck)!==truckKey(d.truck))&&!allowed(d.truck))return json({error:'New permanent truck must be running and non-trainer'},400);for(const h of d.truckHistory||[]){if(!(previous?.truckHistory||[]).some(x=>x.from===h.from&&truckKey(x.truck)===truckKey(h.truck))&&!allowed(h.truck))return json({error:'New permanent truck must be running and non-trainer'},400)}}for(const [k,o] of Object.entries(data.overrides)){if(o.truck&&truckKey(old.overrides?.[k]?.truck)!==truckKey(o.truck)){const [id,day]=k.split('|'),d=data.drivers.find(x=>x.id===id);if(!allowed(o.truck,schedule(d,day,data.overrides).code==='T'))return json({error:'New truck override must be running and trainer trucks require training'},400)}}}
  if(old.drivers.some(d=>d.leavePeriods?.length&&!data.drivers.some(x=>x.id===d.id)))return json({error:'Archive drivers with leave history instead of deleting them'},400);
  const next={drivers:data.drivers.map(d=>{const {leavePeriods,...rest}=d;const prior=old.drivers.find(x=>x.id===d.id)?.leavePeriods;return prior?{...rest,leavePeriods:prior}:rest}),holidays:data.holidays,overrides:data.overrides,pads:data.pads??padCatalog(data),trucks:truckCatalog({...data,trucks:data.trucks??old.trucks}),absences:old.absences||{},lateReports:old.lateReports||{},earlyReports:old.earlyReports||{},audit:[...(old.audit||[]),{at:new Date().toISOString(),action:'Management schedule update',actor:'Management'}].slice(-2000)};
  if(enc.encode(JSON.stringify(next)).length>1500000)return json({error:'Database capacity reached; contact administrator.'},413);
  const res=await env.DB.prepare('UPDATE app_state SET data=?,version=version+1 WHERE id=1 AND version=?').bind(JSON.stringify(next),version).run();
  if(!res.meta.changes)return json({error:'Another manager changed the schedule. Reload before editing again.'},409);
  return json({version:version+1});
 }
 if(p==='/api/leave'&&req.method==='POST'){
  if(role!=='admin')return json({error:'Management access required'},403);
  const {id,leaveId='',action='save',from,to='',reason,note='',reporter,kind='leave'}=await req.json();
  if(!['leave','timeoff'].includes(kind)||!str(id,64)||!str(leaveId,64)||!['save','cancel'].includes(action)||!str(reporter,100)||!reporter.trim()||!str(note,300))return json({error:'Invalid leave details'},400);
  if(action==='save'&&(!date(from)||!(kind==='leave'&&to===''||date(to)&&to>=from)||!(kind==='timeoff'?timeOffReasons:leaveReasons).includes(reason)))return json({error:'Select a valid leave date range and reason'},400);
  if(action==='cancel'&&!leaveId)return json({error:'Select a leave record to cancel'},400);
  const newId=crypto.randomUUID();
  for(let i=0;i<4;i++){const row=await env.DB.prepare('SELECT version,data FROM app_state WHERE id=1').first();const st=JSON.parse(row.data);const d=st.drivers.find(x=>x.id===id);if(!d)return json({error:'Driver not found'},404);
   d.leavePeriods??=[];const old=d.leavePeriods.find(x=>x.id===leaveId);if(leaveId&&(!old||old.cancelled||(old.kind||'leave')!==kind))return json({error:'Leave record no longer active'},409);
   if(action==='save'){if(from<d.start||(d.terminated&&(from>=d.terminated||!to||to>=d.terminated)))return json({error:'Leave dates must be within employment'},400);
    if(d.leavePeriods.some(x=>!x.cancelled&&x.id!==leaveId&&from<=(x.to||'9999-12-31')&&x.from<=(to||'9999-12-31')))return json({error:'Overlapping leave or approved time off; edit the existing record instead'},409);
    if(!old&&d.leavePeriods.length>=2000)return json({error:'Leave history capacity reached'},413);
   }
   const at=new Date().toISOString();const entry=action==='cancel'?{...old,cancelled:true,updatedAt:at,updatedBy:reporter.trim(),cancellationNote:note}:{id:old?.id||newId,kind,from,to,reason,note,cancelled:false,createdAt:old?.createdAt||at,createdBy:old?.createdBy||reporter.trim(),updatedAt:at,updatedBy:reporter.trim()};
   if(old)d.leavePeriods=d.leavePeriods.map(x=>x.id===old.id?entry:x);else d.leavePeriods.push(entry);
   st.audit??=[];st.audit.push({action:(kind==='timeoff'?'Approved time off':'Leave')+(action==='cancel'?' cancelled':old?' updated':' recorded'),kind,id,day:entry.from,name:d.last+', '+d.first,reporter:reporter.trim(),role,at,reason:entry.reason,note,leaveId:entry.id,before:old||null,after:entry});st.audit=st.audit.slice(-2000);
   if(enc.encode(JSON.stringify(st)).length>1500000)return json({error:'Database capacity reached'},413);
   const result=await env.DB.prepare('UPDATE app_state SET data=?,version=version+1 WHERE id=1 AND version=?').bind(JSON.stringify(st),row.version).run();if(result.meta.changes)return json({ok:true,leaveId:entry.id});
  }return json({error:'Concurrent change; try again'},409);
 }
 if(['/api/absence','/api/late','/api/early'].includes(p)&&req.method==='POST'){
  const isLate=p==='/api/late',isEarly=p==='/api/early';
  if(isEarly?role!=='admin':!['D','N','admin'].includes(role))return json({error:'Restricted'},403);
  const {id,day,active,reporter,minutes=null,note='',reason='Not specified'}=await req.json();if(!str(note,300)||(isEarly?!earlyReasons.includes(reason):!isLate&&!absenceReasons.includes(reason))||((isLate||isEarly)&&!(minutes===null||Number.isInteger(minutes)&&minutes>=(isEarly?1:0)&&minutes<=1440)))return json({error:'Invalid attendance details'},400);if(!str(id,64)||!date(day)||typeof active!=='boolean'||!str(reporter,100)||!reporter.trim()||day>today()||(role!=='admin'&&day!==today()))return json({error:'Invalid report; leads may report only today'},400);
  for(let i=0;i<4;i++){const row=await env.DB.prepare('SELECT version,data FROM app_state WHERE id=1').first();const s=JSON.parse(row.data);const d=s.drivers.find(d=>d.id===id);if(!d||(role!=='admin'&&d.shift!==role))return json({error:'Driver not in authorized shift'},403);const slot=schedule(d,day,s.overrides);if(active&&!['D','N','T'].includes(slot.code))return json({error:'Driver is not scheduled to work or train'},400);
  const k=id+'|'+day; s.absences??={};s.lateReports??={};s.earlyReports??={};s.audit??=[];const records=isEarly?s.earlyReports:isLate?s.lateReports:s.absences;const existing=records[k];if(active&&((isEarly&&s.absences[k]?.active)||(!isEarly&&!isLate&&s.earlyReports[k]?.active)))return json({error:'Full absence and early departure cannot both be active. Correct the conflicting record first.'},409);if(active&&existing?.active)return json({error:'An active attendance record already exists for this driver and date. Review or correct it first.'},409);if(!active&&!existing?.active)return json({error:'No active attendance record to correct'},400);if(!active&&role!=='admin'&&existing.role==='admin')return json({error:'Only management may correct a management entry'},403);const entry={active,reporter,role,at:new Date().toISOString(),name:d.last+', '+d.first,shift:d.shift,truck:slot.truck,pad:slot.padMode==='multiple'?'Multiple — Dispatch will advise each load':slot.pad};if(isLate||isEarly)Object.assign(entry,{minutes:active?minutes:existing.minutes,note:active?note:existing.note,...(isEarly?{reason:active?reason:existing.reason}:{})});else Object.assign(entry,{reason:active?reason:(existing.reason||'Not specified'),note:active?note:(existing.note||'')});records[k]=entry;s.audit.push({...entry,...(!active&&isEarly?{correctionNote:note}:{}),action:(isEarly?'Early departure':isLate?'Late arrival':'Absence')+(active?' reported':' corrected'),id,day});s.audit=s.audit.slice(-2000);if(enc.encode(JSON.stringify(s)).length>1500000)return json({error:'Database capacity reached'},413);const res=await env.DB.prepare('UPDATE app_state SET data=?,version=version+1 WHERE id=1 AND version=?').bind(JSON.stringify(s),row.version).run();if(res.meta.changes)return json({ok:true});}return json({error:'Concurrent change; try again'},409);
 }
 return json({error:'Not found'},404);
 }catch(e){console.error(e);return json({error:'Request failed. Check database setup or input.'},500)}}};

