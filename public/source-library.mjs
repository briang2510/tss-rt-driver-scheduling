import {fullName,rotationPlan,schedule,today} from './schedule.mjs'

function mergeRanges(pairs){
 const result=[]
 for(const [start,end] of pairs.sort((a,b)=>a[0]-b[0])){
  const prev=result.at(-1)
  if(prev&&start<=prev[1])prev[1]=Math.max(prev[1],end)
  else result.push([start,end])
 }
 return result
}

// Readiness asks only whether a named trip intersects a scheduled 05:00–17:00
// or 17:00–05:00 window. Coalesce gaps strictly inside the same Eastern segment
// to bound fleet indexes by driver-days. Never use these intervals for elapsed time.
const tripClock=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'numeric',day:'numeric',hour:'numeric',hourCycle:'h23'})
function segment(t){
 const parts=tripClock.formatToParts(t*1000)
 const hour=Number(parts.find(p=>p.type==='hour').value)
 return parts.filter(p=>['year','month','day'].includes(p.type)).map(p=>p.value).join('/')+'-'+(hour<5?0:hour<17?1:2)
}
function tripPresence(pairs){
 const result=[]
 for(const [start,end] of pairs){
  const last=result.at(-1)
  if(last&&last[1]>last[0]&&end>start&&segment(last[1]-1)===segment(start))last[1]=end
  else result.push([start,end])
 }
 return result
}

// The index is for screening only. Audits always re-read the original, hash-checked bytes.
export function buildCoverage(kind,records){
 const groups=new Map()
 for(const r of records){
  if(!groups.has(r.name))groups.set(r.name,{name:r.name,spans:[],active:[]})
  const g=groups.get(r.name)
  g.spans.push([r.start,r.end])
  if(kind==='eld'&&['ON DUTY','DRIVING','YARD MOVE'].includes(r.status))g.active.push([r.start,r.end])
 }
 for(const g of groups.values()){
  g.spans=mergeRanges(g.spans)
  if(kind==='trip')g.spans=tripPresence(g.spans)
  g.active=mergeRanges(g.active)
 }
 return [...groups.values()]
}
const nextDay=d=>new Date(Date.parse(d)+86400000).toISOString().slice(0,10)
function during(ranges,start,end,full=false){
 let lo=0,hi=ranges.length
 while(lo<hi){
  const mid=(lo+hi)>>1
  if(ranges[mid][1]<=start)lo=mid+1
  else hi=mid
 }
 const p=ranges[lo]
 return !!p&&(full?p[0]<=start&&p[1]>=end:p[0]<end&&p[1]>p[0])
}

export function readiness(state,sources,from,to,{stamp,driverName},now=Date.now()/1000){
 const groups=new Map(),names=new Map(),times=new Map()
 for(const d of state.drivers)names.set(driverName(d),(names.get(driverName(d))||0)+1)
 for(const {kind,coverage} of sources)for(const row of coverage){
  if(!groups.has(row.name))groups.set(row.name,{eld:[],active:[],trip:[]})
  const g=groups.get(row.name)
  for(const p of row.spans)if(p[1]>p[0])g[kind].push(p)
  for(const p of row.active)if(p[1]>p[0])g.active.push(p)
 }
 for(const g of groups.values())for(const k of Object.keys(g))g[k]=mergeRanges(g[k])
 const clock=key=>{
  if(!times.has(key))times.set(key,stamp(key))
  return times.get(key)
 }
 return state.drivers.map(d=>{
  const name=driverName(d),g=groups.get(name)||{eld:[],active:[],trip:[]}
  const row={d,count:0,eld:[],trip:[],rest:[],pending:[],issue:''}
  if(!d.anchor)row.issue='Missing anchor'
  else if(names.get(name)>1)row.issue='Duplicate name'
  for(let day=[from,d.anchor,d.start].filter(Boolean).sort().at(-1);!row.issue&&day<=to&&(!d.terminated||day<d.terminated);day=nextDay(day)){
   const plan=schedule(d,day,state.overrides)
   if(!['D','N','T','A'].includes(plan.code)||day<rotationPlan(d,day).anchor)continue
   const night=([plan.code,plan.underlyingCode].find(x=>x==='D'||x==='N')||d.shift)==='N'
   const start=clock(day+(night?' 17:00':' 05:00')),end=clock(night?nextDay(day)+' 05:00':day+' 17:00')
   if(end>now){row.pending.push(day);continue}
   row.count++
   if(!during(g.eld,start,end,true))row.eld.push(day)
   else if(!during(g.active,start,end))row.rest.push(day)
   if(!during(g.trip,start,end))row.trip.push(day)
  }
  return row
 })
}

const kinds=['eld','trip'],labels={eld:'ELD',trip:'Trip History'}
const fail=m=>{throw Error(m)}
const uploads=($)=>kinds.flatMap(kind=>[...$(kind).files].map(file=>({kind,file})))
export function mountLibrary({$,v,region,roster,state,esc,table,date,stamp,driverName,read,fingerprint,selectDriver,task}){
 const url='/'+region+'/api/audit-sources'
 const names=new Set(roster.map(driverName)),excluded=new Set()
 let catalog=[],loaded=false
 $('library').innerHTML=`
 <style>
 #library{border-left:4px solid #087f81;padding:10px 14px;background:#f1f7fa;margin:14px 0}
 #library h3{margin-top:0}#library .scroll{max-height:340px;background:white;margin:8px 0}
 #library th{position:sticky;top:0}#library td{overflow-wrap:anywhere}
 #library summary{font-weight:650;margin:8px 0}#library .inline{display:flex;align-items:center;flex-direction:row;font-weight:500}
 #libStatus,#libResult{overflow-wrap:anywhere;white-space:pre-line;font-weight:600}
 #libStatus:empty,#libResult:empty{display:none}#libRows input{width:18px;height:18px}
 </style>
 <h3>Samsara Data Library · ${region.toUpperCase()}</h3>
 <p>Save all trucks’ Trip History once. Add one or more drivers’ ELD exports now or later. Saved originals are shared with this region’s management team. Use only exports for this region.</p>
 <div class="row"><button id="saveUploads">Save uploads to library</button><button class="alt" id="libRefresh">Refresh library</button><button class="alt" id="checkReady">Check fleet readiness</button></div>
 <p id="libStatus" role="status"></p><small id="libVersions" class="waiting"></small><p id="libResult" role="status"></p>
 <details id="libPanel"><summary id="libSummary">View saved files</summary>
 <p>All saved files are selected by default. Clear a checkmark to exclude a superseded file from this audit. Search only changes what you see.</p>
 <div class="row"><label>Find files<input type="search" id="libFind" placeholder="Driver, file or ID"></label><button class="alt" id="libAll">Select all</button><button class="alt" id="libNone">Select none</button></div>
 <div id="libRows"></div></details>
 <div id="libReady"></div>
 <label class="inline"><input id="peers" type="checkbox" checked>Include other drivers’ ELDs for individual audit comparisons</label>
 <small>Audits with saved records use checked exports near the audit dates plus any uploads still in the fields above. A file with identical contents counts once. One-time audits use only the upload fields.</small>`
 const message=(s,bad=false)=>{const el=$('libStatus');el.textContent=s;el.className=bad?'c3':'done'}
 async function request(query='',options={}){
  const response=await fetch(url+query,{cache:'no-store',...options})
  if(!response.ok){
   const detail=await response.json().catch(()=>null)
   fail(detail?.error||'Storage request failed ('+response.status+'). Try Refresh library or run a one-time audit.')
  }
  return response
 }
 function summary(){
  const selected=catalog.filter(r=>!excluded.has(r.sha))
  const versions=selected.length-new Set(selected.map(x=>x.filename.toLowerCase())).size
  $('libVersions').textContent=versions?'Multiple selected versions share a filename. Check dates and file IDs below. Uncheck superseded versions before running.':''
  $('libSummary').textContent=catalog.length+' saved files · '+selected.filter(x=>x.kind==='trip').length+' Trip History and '+selected.filter(x=>x.kind==='eld').length+' ELD selected'
 }
 function render(){
  summary()
  const q=v('libFind').trim().toLowerCase().replaceAll(',','').split(/\s+/)
  const shown=catalog.filter(r=>q.every(x=>[r.filename,r.sha,labels[r.kind],...r.people].join(' ').toLowerCase().includes(x)))
  const counts=new Map()
  for(const r of catalog)counts.set(r.filename,(counts.get(r.filename)||0)+1)
  $('libRows').innerHTML=shown.length?table('Use|Original file|Records · Eastern dates|Driver names|Saved by|Copy',shown.map(r=>{
   const unknown=r.people.filter(x=>!names.has(x))
   const more=unknown.length?'<small class="waiting">'+unknown.length+' unmatched or unassigned</small>':''
   const warning=counts.get(r.filename)>1?'<small class="waiting">Different versions · check dates and IDs</small>':''
   return ['<input type="checkbox" aria-label="Include '+esc(r.filename)+'" data-use="'+r.sha+'" '+(excluded.has(r.sha)?'':'checked')+'>',
    esc(r.filename)+'<small>'+labels[r.kind]+' · '+r.sha.slice(0,12)+'</small>'+warning,
    r.n.toLocaleString()+'<small>'+date(r.first)+' to '+date(r.last)+'</small>',
    (r.people.length===1?esc(r.people[0]||'Unassigned'):'<details><summary>'+r.people.length+' names</summary>'+r.people.map(x=>esc(x||'Unassigned')).join('<br>')+'</details>')+more,
    esc(r.importer)+'<small>'+esc(new Date(r.created).toLocaleString('en-US',{timeZone:'America/New_York'}))+' ET</small>',
    '<button class="driverLink" data-copy="'+r.sha+'">Download</button>']
  })):'<p>'+(catalog.length?'No files match your search.':'No saved originals yet.')+'</p>'
 }
 function clearReadiness(){$('libReady').textContent=''}
 async function refresh(){
  loaded=false
  clearReadiness()
  const all=[]
  let after=''
  do{
   const page=await (await request('?after='+after,{signal:AbortSignal.timeout(30000)})).json()
   all.push(...page.rows)
   after=page.next
  }while(after)
  catalog=all.sort((a,b)=>b.created.localeCompare(a.created))
  render()
  loaded=true
 }
 async function original(r){
  const f=new File([await (await request('?sha='+r.sha)).blob()],r.filename)
  const meta=await fingerprint(f)
  if(meta.sha256!==r.sha||meta.bytes!==r.bytes)fail('Verification failed for '+r.filename+'. Check the retained original.')
  return f
 }
 function action(fn){
  return ()=>task(async()=>{
   $('err').textContent=''
   message('Checking library…')
   try{await fn()}catch(e){message(e.message,true)}
  })
 }
 $('libRefresh').onclick=action(async()=>{await refresh();message('Library refreshed.')})
 $('libFind').oninput=render
 $('libRows').onchange=e=>{
  const sha=e.target.dataset.use
  if(!sha)return
  if(e.target.checked)excluded.delete(sha)
  else excluded.add(sha)
  summary();clearReadiness()
 }
 $('libRows').onclick=e=>{
  const row=catalog.find(x=>x.sha===e.target.dataset.copy)
  if(!row)return
  action(async()=>{
   const link=document.createElement('a')
   link.href=URL.createObjectURL(await original(row));link.download=row.filename
   link.click();setTimeout(()=>URL.revokeObjectURL(link.href),30000)
   message('Verified original · '+row.filename)
  })()
 }
 $('libNone').onclick=()=>{for(const r of catalog)excluded.add(r.sha);render();clearReadiness()}
 $('libAll').onclick=()=>{excluded.clear();render();clearReadiness()}
 for(const id of ['from','to'])$(id).addEventListener('input',clearReadiness)
 for(const id of ['week','month'])$(id).addEventListener('click',clearReadiness)
 $('saveUploads').onclick=action(async()=>{
  const manager=v('manager'),files=uploads($)
  if(!manager)fail('Select your name from the management roster before saving.')
  if(!files.length)fail('Choose at least one ELD or Trip History export above.')
  let saved=0,duplicate=0,errors=0
  const notes=[]
  $('libResult').textContent=''
  for(const {kind,file} of files){
   message('Checking '+file.name+'…')
   try{
    if(!/\.(csv|xlsx)$/i.test(file.name)||file.size>64*1024*1024)fail('Choose a CSV or XLSX file up to 64 MiB. Split larger files by month.')
    const rows=await read(file,kind)
    if(!rows.length)fail('No data rows found.')
    const {sha256:sha}=await fingerprint(file)
    const body=JSON.stringify({filename:file.name,kind,bytes:file.size,n:rows.length,coverage:buildCoverage(kind,rows)})
    if(new Blob([body]).size>1500000)fail('Too many entries for one index. Split this export by date.')
    const query='?sha='+sha+'&manager='+encodeURIComponent(manager)
    let result=await (await request(query,{method:'PUT',body:file})).json()
    if(!result.duplicate)result=await (await request(query,{method:'POST',headers:{'Content-Type':'application/json'},body})).json()
    if(result.duplicate){duplicate++;notes.push(file.name+' · already saved as '+result.filename)}
    else saved++
    const inferred=rows.filter(r=>r.dstBasis)
    if(inferred.length)notes.push('Clock change · inferred Eastern offsets for '+inferred.length+' trips in '+file.name+' ('+inferred.slice(0,10).map(r=>r.src.slice(file.name.length+3)).join(', ')+(inferred.length>10?', …':'')+'). Check the audit for details.')
    excluded.delete(sha)
   }catch(e){errors++;notes.push(e.message.startsWith(file.name)?e.message:file.name+' · '+e.message)}
  }
  if(!errors)$('eld').value=$('trip').value=''
  $('libResult').textContent=[saved+' saved · '+duplicate+' duplicates skipped · '+errors+' failed',...notes].join('\n')
  $('libResult').className=errors?'c3':'done'
  await refresh()
  message(errors?'Correct failed uploads or clear the fields before auditing.':'Your saved files are ready to select.',!!errors)
 })
 function selected(from,to){
  // Include adjoining dates for overnight work, preceding rest and trailing Off Duty.
  const start=stamp(from+' 00:00')-86400,end=stamp(nextDay(nextDay(to))+' 00:00')+86400
  return catalog.filter(x=>!excluded.has(x.sha)&&x.last>=start&&x.first<end)
 }
 $('checkReady').onclick=action(async()=>{
  const from=v('from'),to=v('to')
  clearReadiness()
  if(!from||!to||from>to||to>today())fail('Enter From and To dates through today.')
  if(!loaded)await refresh()
  const list=selected(from,to),sources=[]
  for(const row of list){
   message('Checking file '+(sources.length+1)+' of '+list.length+'…')
   sources.push({kind:row.kind,coverage:await (await request('?sha='+row.sha+'&index=1')).json()})
  }
  const rows=readiness({...state,drivers:roster},sources,from,to,{stamp,driverName})
  const dates=a=>a.length?'<details><summary class="waiting">'+a.length+(a.length===1?' date':' dates')+'</summary>'+a.join('<br>')+'</details>':'—'
  const ok=r=>!r.issue&&r.count&&!r.eld.length&&!r.trip.length&&!r.rest.length
  const results=rows.map(r=>[
   esc(fullName(r.d))+'<small>'+esc(r.d.shift==='N'?'Night':'Day')+'</small>',
   r.issue||((ok(r)?'<em class="done">Records present</em>':r.count?'Check records':'No completed shifts')+'<small>'+r.count+' scheduled</small>'),
   dates(r.eld),dates(r.trip),dates(r.rest),dates(r.pending),
   r.issue?'—':'<button class="driverLink" data-audit="'+esc(r.d.id)+'">Select driver</button>'
  ])
  $('libReady').innerHTML='<h3>Fleet audit readiness · '+from+' to '+to+'</h3>'+
   '<p>'+rows.filter(ok).length+' drivers with ELD coverage and attributed trips for every completed scheduled shift. Checked '+list.length+' selected saved files. Unsaved uploads are excluded.</p>'+
   '<small>Coverage uses 5 a.m. and 5 p.m. Eastern shift boundaries, including overnight shifts. Rest only means no On Duty, Driving or Yard Move entry in a fully covered window. No trip can reflect training, time off or an unmatched name. Check the original records before drawing conclusions.</small>'+
   table('Driver|Status|ELD gaps|No named trip|Rest only|In progress / upcoming|Audit',results)
  message(list.length?'Readiness checked against the regional roster.':'No selected saved files near these dates.',!list.length)
 })
 $('libReady').onclick=e=>{
  const d=roster.find(x=>x.id===e.target.dataset.audit)
  if(d)selectDriver(d)
 }
 async function collect(params,progress){
  if(!loaded)await refresh()
  const {from,to,driver}=params
  const driverKey=driver&&driverName(roster.find(d=>d.id===driver))
  const all=selected(from,to).filter(r=>!driverKey||$('peers').checked||r.kind==='trip'||r.people.includes(driverKey))
  const lists={eld:[],trip:[]},manifest=[],seen=new Set()
  const files=[...all,...uploads($)]
  if(!all.length)fail('No checked saved files near these dates. Select files, refresh the library or use a one-time audit.')
  for(const [i,r] of files.entries()){
   const {kind}=r
   progress('Verifying file '+(i+1)+' of '+files.length+'…')
   const f=r.sha?await original(r):r.file
   const meta=r.sha?{file:r.filename,bytes:r.bytes,sha256:r.sha,library:true,imported:r.created,importer:r.importer}:await fingerprint(f)
   if(seen.has(meta.sha256))continue
   seen.add(meta.sha256)
   const label=f.name.replace(/(\.[^.]+)$/,' ['+meta.sha256.slice(0,12)+']$1')
   const data=await read(new File([f],label),kind)
   for(const row of data)if(kind!=='eld'||!driverKey||$('peers').checked||row.name===driverKey)lists[kind].push(row)
   manifest.push({...meta,kind})
  }
  if(!lists.eld.length||!lists.trip.length)fail('Use at least one ELD and one Trip History export with records. Add missing files or check your dates and file selection.')
  if(driverKey&&!lists.eld.some(r=>r.name===driverKey))fail('No matching ELD name for this driver. Check the spelling or add the individual ELD file.')
  return {lists:[lists.eld,lists.trip],manifest}
 }
 // Initial listing never fetches original files or changes upload selections.
 const initial=refresh().then(()=>{
  if($('run').disabled)for(const el of $('libRows').querySelectorAll('button,input'))el.disabled=true
 }).catch(e=>message(e.message,true))
 return {collect,initial,clearReadiness}
}
