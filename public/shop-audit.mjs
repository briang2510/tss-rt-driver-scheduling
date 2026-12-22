import {schedule} from './schedule.mjs'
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
function stamp(input){
 let s=clean(input),z=s.match(/ E([DS])T$/i)?.[1]?.toUpperCase()
 s=s.replace(/ E[DS]T$/i,'')
 const wall=/^\d+(\.\d+)?$/.test(s)?Math.round((+s-25569)*86400):Date.parse(s+' UTC')/1000
 if(!Number.isFinite(wall))fail('Unrecognized date or time '+input)
 const iso=new Date(wall*1000).toISOString().slice(0,19).replace('T',' ')
 const times=(z?[z==='D'?4:5]:[4,5]).map(h=>wall+h*3600).filter(t=>local(t)===iso)
 if(times.length!==1)fail('Missing or ambiguous Eastern time '+input+' — supply EST or EDT')
 return times[0]
}
function onDate(day,v){
 if(/^\d+(\.\d+)?$/.test(v))return stamp(+v<1?(/^\d+$/.test(day)?+day:Date.parse(day+' UTC')/86400000+25569)+(+v):v)
 return stamp((/^\d{1,2}:/.test(v)?(/^\d+$/.test(day)?new Date((day-25569)*86400000).toISOString().slice(0,10)+' ':day+' '):'')+v)
}
export async function read(file,kind){
 const sheets=/\.xlsx$/i.test(file.name)?await workbook(file):[csv(await file.text())]
 const data=[]
 for(const rows of sheets){
  const i=rows.findIndex(row=>row.map(key).includes(kind==='eld'?'status':'end location'))
  if(i<0)continue
  const h=rows[i].map(key)
  for(const col of (kind==='eld'?['driver','date','status','start time','end time']:['driver','start time','end time','end location','asset']))if(!h.includes(col))fail('Missing column '+col)
  let driver='',day='',vehicle=''
  for(let j=i+1;j<rows.length;j++){
   const row=rows[j],get=k=>clean(row[h.indexOf(k)]),src=file.name+' · row '+(j+1)
   if(!row.some(Boolean))continue
   try{
    if(kind==='trip'){
     const start=stamp(get('start time')),end=stamp(get('end time'))
     if(end<start)fail('Trip ends before start')
     data.push({name:person(get('driver')),vehicle:truck(get('asset')),start,end,loc:get('end location'),from:get('start location'),src})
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
 if(!data.length)fail(file.name+' • No matching '+kind+' rows. Use Samsara Hours of Service or Trip History.')
 return data
}

const active=r=>['ON DUTY','DRIVING','YARD MOVE'].includes(r.status)
function distinct(rows){
 const map=new Map()
 for(const {src,...r} of rows)map.set(JSON.stringify(r),{...r,src})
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
 for(const r of distinct(eld)){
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
   const vehicles=uniq(travel.map(t=>t.vehicle).filter(Boolean))
   const notes=uniq(block.map(r=>r.remark).filter(r=>r&&r!=='-'))
   const lastTrip=travel.at(-1),returns=travel.filter(t=>atShop(t.loc))
   if(returns.some(t=>travel.indexOf(t)<travel.length-1))flags.push('Left again after shop return')
   if(vehicles.length>1)flags.push('Truck change')
   if(plan?.truck&&vehicles.some(v=>truck(plan.truck)!==v))flags.push('Schedule truck differs')
   if(vehicles.some(v=>byVehicle.get(v).some(t=>t.name!==name&&t.vehicle===v&&t.start<end+3600&&t.end>start-3600)))flags.push('Shared truck • check handoff')
   if(block.some((r,i)=>r.status==='OFF DUTY'&&active(block[i+1]||{})&&r.end-r.start<=300))flags.push('Back on duty within 5 min')
   if(end-start>16*3600)flags.push('Check shift boundaries')
   let match=valid
   function conflict(s){match=false;flags.push(s)}
   if(!lastTrip)conflict('No matching trips')
   else{
    if(!lastTrip.vehicle||!atShop(lastTrip.loc))conflict('Final shop return unverified')
    if(lastTrip.end>end||travel.some(t=>t.start<start-60))conflict('Trip outside ELD span')
    if(travel.some((t,i)=>i&&t.start<travel[i-1].end))conflict('Trip overlap')
    if(travel.some(t=>byVehicle.get(t.vehicle).some(o=>o.name!==name&&o.vehicle===t.vehicle&&o.start<t.end&&o.end>t.start)))conflict('Conflicting vehicle use')
    if(byVehicle.get(lastTrip.vehicle).some(t=>!t.name||['-','unassigned','unknown'].includes(t.name)?t.vehicle===lastTrip.vehicle&&t.start>=lastTrip.end&&t.start<end:false))conflict('Unassigned movement')
    if(block.some(r=>r.status==='DRIVING'&&(r.start>lastTrip.end+60||r.end>lastTrip.end+600)))conflict('Later ELD driving')
    const units=uniq(block.flatMap(r=>r.vehicle.split(/[,;]/).map(truck)).filter(v=>v&&v!=='-'))
    if(units.length&&!units.includes(lastTrip.vehicle))conflict('ELD and trip truck differ')
   }
   const arrival=match?lastTrip.end:null,after=match?end-arrival:null
   const on=match?sum(block.filter(r=>r.status==='ON DUTY').map(r=>Math.max(0,Math.min(end,r.end)-Math.max(arrival,r.start)))):null
   const target=stamp((shift==='N'?new Date(Date.parse(workDay)+86400000).toISOString().slice(0,10):workDay)+(shift==='N'?' 05:00:00':' 17:00:00'))
   if(match&&arrival<target&&Math.abs(end-target)<=900)flags.push('Early return • off within 15 min of '+(shift==='N'?'05:00':'17:00'))
   const assignment=plan?.padMode==='multiple'?'':key(plan?.pad)
   out.push({name,workDay,shift,assignment,start,end:valid?end:null,arrival,after,on,span:valid?end-start:null,vehicles,flags:uniq(flags),notes,
    evidence:[...block,...(next?[next]:[]),...travel].sort((a,b)=>a.start-b.start)})
  }
  for(const [i,r] of logs.entries())if(active(r)){
   if(begin>=0&&(r.start-logs[last].end>=rest*3600||r.start-logs[i-1].end>=rest*3600)){finish();begin=-1}
   if(begin<0)begin=i
   last=i
  }
  if(begin>=0)finish()
 }
 return {out:out.sort((a,b)=>a.start-b.start),unmatched:all.filter(t=>!used.has(t)),duplicates:eld.length-distinct(eld).length+trips.length-all.length}
}


const duration=n=>n==null?'—':Math.floor(Math.round(n)/3600)+':'+pad(Math.floor(Math.round(n)/60)%60)+':'+pad(Math.round(n)%60)
const clock=(t,d)=>t==null?'—':(date(t)===d?'':date(t).slice(5)+' ')+local(t).slice(11)
const display=s=>esc(s.replace(/\b[a-z]/g,v=>v.toUpperCase()))
const table=(heads,rows)=>'<div class="scroll"><table><thead><tr>'+heads.split('|').map(t=>'<th>'+t+'</th>').join('')+'</tr></thead><tbody>'+rows.map(r=>'<tr>'+r.map(c=>'<td>'+c+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>'
const total=(rows,k)=>rows.some(r=>r[k]!=null)?duration(sum(rows.map(r=>r[k]??0))):'—'
const avg=rows=>rows.length?duration(sum(rows.map(r=>r.after))/rows.length):'—'
export function mountAudit(host,state,region,verify){
 const root=host.attachShadow({mode:'open'})
 root.innerHTML='<style>'+
 ':host{display:block;color:#193449;font:14px/1.45 system-ui}*{box-sizing:border-box}h2,h3{margin:12px 0 6px}section{background:white;padding:16px;border-radius:10px;border:1px solid #ccd9e2;margin:10px 0}label{display:grid;gap:4px;font-weight:600}input,select,button{background:white;border:1px solid #aebfca;color:inherit;padding:9px;max-width:100%;border-radius:6px;font:inherit}button{background:#095769;color:white;cursor:pointer;font-weight:700}button:disabled{opacity:.55}button.alt{background:#37536c}.row{display:flex;gap:12px;flex-wrap:wrap;align-items:end}small,p{color:#475d70}small{display:block}.scroll{overflow:auto}table{width:100%;border-collapse:collapse;font-size:13px;font-variant-numeric:tabular-nums}td,th{text-align:left;padding:9px;border-bottom:1px solid #dbe4ea;vertical-align:top}th{background:#16364d;color:white}tr:nth-child(even){background:#f2f6fa}b{font-size:19px;display:block}.k{padding:10px;border-left:4px solid #087f81;background:#f3f8fa;flex:1}em{font-style:normal;font-weight:700}.c0{color:#12633e}.c1{color:#856300}.c2{color:#af4900}.c3,.c4,#err{color:#9b2631}.c4{text-decoration:underline}summary{cursor:pointer}#people label{display:inline-block;margin:6px}input[type=number]{width:78px}#err{font-weight:bold}'+
 '#paper{display:none}@media print{.ui,#report{display:none!important}#paper{display:block;color:#17334a;font:10.3pt/1.35 Arial,Helvetica,sans-serif;overflow-wrap:anywhere}#paper h1{font-size:23pt;line-height:1.1;margin:0 0 4pt}#paper h3{font-size:13pt;margin:14pt 0 4pt;break-after:avoid}#paper p{color:#17334a;margin:4pt 0 7pt;orphans:3;widows:3}#paper dl{display:grid;grid-template-columns:95pt auto;gap:5pt;margin:15pt 0}#paper dt{font-weight:bold}#paper dd{margin:0}#paper .scroll{overflow:visible}#paper table{font-size:8.6pt;line-height:1.25}#paper th,#paper td{padding:4pt;border:0.5pt solid #bdcbd6}#paper th{background:#e5edf2;color:#17334a}#paper tr,.sign,.entry{break-inside:avoid}#paper .entry{padding:6pt 0;border-top:1px solid #acbdc9;font-size:9pt}#paper .exhibit{break-before:page}#paper small{font-size:9pt;color:#35495a}#paper .sign p{margin-top:14pt}}</style>'+
 '<section class="ui"><h2>RT Driver Audit</h2>Choose one or more Samsara exports in each field. Include the following day for overnight work. Use Eastern time and one region per batch. Files stay in this tab and clear when you leave this section.'+
 '<div class="row"><label>Hours of Service<input multiple type="file" accept=".csv,.xlsx" id="eld"></label><label>Trip History<input multiple type="file" accept=".csv,.xlsx" id="trip"></label></div>'+
 '<div class="row"><label>Exact shop names, separated by ;<input id="shop" value="'+(region==='swapp'?'Barnesville Yard':'')+'"></label><label>New shift after rest (hours)<input type="number" id="rest" min="1" max="24" value="6"></label><button id="run">Run audit</button><button class="alt" id="clear">Clear files</button></div><p id="err" role="status"></p></section>'+
 '<section id="controls" class="ui" hidden><div class="row"><label>Shift<select id="shift"><option value="">Both shifts</option><option value="D">Day shift</option><option value="N">Night shift</option></select></label><label>Period<select id="period"><option>All dates</option><option>Week</option><option>Month</option><option>Custom</option></select></label><label>Start / date in period<input type="date" id="from"></label><label>Through<input type="date" id="to"></label><label>Driver<select id="driver"></select></label></div>'+
 '<details><summary>Choose a group of drivers</summary><div id="people"></div></details>'+
 '<details><summary>Review levels in minutes • all intervals shown</summary><div class="row">'+['Routine through','Monitor through','Review through','Extended through'].map((l,i)=>'<label>'+l+'<input id="t'+i+'" type="number" min="0" value="'+[20,30,60,120][i]+'"></label>').join('')+' Priority review above the last limit</div></details>'+
 '<h3>Prepared by</h3><div class="row"><label>Full name (required)<input id="author" required maxlength="100" autocomplete="off"></label><label>Job title (required)<input id="position" required maxlength="130" autocomplete="off"></label></div><p>Enter the name and job title of the person running this audit. Both appear on the statement and signature page.</p><div class="row"><label>Print layout<select id="layout"><option>Summary and shifts</option><option>Summary only</option><option>Include event history</option></select></label><button id="print">Print / Save PDF</button></div></section><div id="report"></div><article id="paper">Use RT Driver Audit to enter your name and job title, then choose Print / Save PDF.</article>'
 const $=id=>root.getElementById(id),v=id=>$(id).value
 const style=document.createElement('style')
 const area=region==='swapp'?'SOUTHWEST APPALACHIA':'NORTHEAST PENNSYLVANIA'
 style.textContent=`@media print{
 body>header,body>footer,body>nav,#message,.tabs{display:none!important}
 body,main,#app,#shopAudit{padding:0!important;margin:0!important;max-width:none!important;background:white!important}
 @page{size:letter portrait;margin:55pt 42pt 46pt;
 @top-left{content:"TSS / RESOURCE TRANSPORT   |   ${area}";font:bold 10pt Arial;color:#17334a;vertical-align:bottom;border-bottom:1pt solid #17334a;padding-bottom:6pt;margin-bottom:12pt;width:100%}
 @bottom-left{content:"CONFIDENTIAL  |  RT Driver Audit  |  Internal management use only";font:8pt Arial;color:#17334a;border-top:1px solid #acbdc9;margin-top:12pt}
 @bottom-right{content:"Page " counter(page) " of " counter(pages);font:8pt Arial;color:#17334a;border-top:1px solid #acbdc9;margin-top:12pt}
 }}`
 host.append(style)
 const prompt=$('paper').textContent
 function clearPaper(){$('paper').textContent=prompt}
 root.addEventListener('input',e=>{clearPaper();if(['author','position'].includes(e.target.id))e.target.setCustomValidity('')})
 let batch,files,shop,rest,names
 function reset(){clearPaper();$('author').value=$('position').value='';batch=null;$('controls').hidden=true;$('report').innerHTML='';$('err').textContent=''}
 for(const id of ['eld','trip','shop','rest'])$(id).oninput=reset
 $('clear').onclick=()=>{reset();$('eld').value=$('trip').value='';$('people').innerHTML=$('driver').innerHTML='';names=files=null}
 $('run').onclick=async()=>{
  reset();for(const id of ['run','clear','eld','trip','shop','rest'])$(id).disabled=true
  try{
   if(!$('eld').files.length||!$('trip').files.length)fail('Choose both Hours of Service and Trip History files.')
   shop=v('shop');rest=+v('rest')
   if(rest<1||rest>24)fail('Choose 1 to 24 hours of rest between shifts.')
   $('err').textContent='Reading local files…'
   await verify()
   const lists=await Promise.all(['eld','trip'].map(async k=>(await Promise.all([...$(k).files].map(f=>read(f,k)))).flat()))
   if(!host.isConnected)return
   batch=audit(...lists,state,shop,rest)
   if(!batch.out.length)fail('No active shifts in these logs.')
   files=['eld','trip'].flatMap(k=>[...$(k).files].map(f=>f.name)).join(' • ')
   names=uniq(batch.out.map(r=>r.name)).sort()
   $('driver').innerHTML='<option value="">All drivers</option>'+names.map((n,i)=>'<option value="'+i+'">'+display(n)+'</option>').join('')
   $('people').innerHTML=names.map((n,i)=>'<label><input type="checkbox" value="'+i+'">'+display(n)+'</label>').join('')
   $('from').value=batch.out[0].workDay;$('to').value=batch.out.at(-1).workDay;$('period').value='All dates'
   $('controls').hidden=false;paint()
  }catch(e){$('err').textContent=e.message}finally{for(const id of ['run','clear','eld','trip','shop','rest'])$(id).disabled=false}
 }
 $('controls').onchange=e=>{
  if(e.target.id==='driver')$('people').querySelectorAll('input').forEach(c=>c.checked=false)
  if(e.target.type==='checkbox')$('driver').value=''
  if(e.target.id==='to'||e.target.id==='from'&&v('period')==='All dates')$('period').value='Custom'
  paint()
 }
 function identified(){
  for(const id of ['author','position']){
   const field=$(id)
   field.setCustomValidity(/\p{L}/u.test(field.value)?'':'Enter your '+(id==='author'?'full name':'job title')+' before printing.')
   if(!field.reportValidity()){field.focus();return false}
  }
  return true
 }
 $('print').onclick=async()=>{
  clearPaper()
  if(!identified())return
  try{
   await verify()
   if(!host.isConnected||!batch||!identified()||!paint(true))return
   window.addEventListener('afterprint',clearPaper,{once:true})
   window.print()
  }catch(e){clearPaper();$('err').textContent=e.message}
 }
 function paint(printing=false){
  clearPaper()
  $('report').innerHTML='';$('err').textContent=''
  let from=v('from'),to=v('to')
  const mode=v('period'),limits=[0,1,2,3].map(i=>+v('t'+i))
  if(limits.some((n,i)=>!v('t'+i)||n<0||i&&n<=limits[i-1]))return $('err').textContent='Use increasing minute limits.',false
  if(mode==='All dates'){from=batch.out[0].workDay;to=batch.out.at(-1).workDay}
  if(from&&['Week','Month'].includes(mode)){
   const d=new Date(from)
   if(mode==='Week'){d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);from=d.toISOString().slice(0,10);d.setUTCDate(d.getUTCDate()+6)}
   else{d.setUTCDate(1);from=d.toISOString().slice(0,10);d.setUTCMonth(d.getUTCMonth()+1,0)}
   to=d.toISOString().slice(0,10)
  }
  $('from').value=from;$('to').value=to
  const selected=v('driver')!==''?[names[+v('driver')]]:[...$('people').querySelectorAll(':checked')].map(c=>names[+c.value])
  const base=batch.out.filter(r=>r.workDay>=from&&r.workDay<=to&&(!v('shift')||v('shift')===r.shift))
  const rows=base.filter(r=>!selected.length||selected.includes(r.name))
  if(!rows.length)return $('err').textContent='No matching shifts. Check dates and driver selection.',false
  const matched=rows.filter(r=>r.after!=null),levels=['Routine','Monitor','Review','Extended','Priority review']
  function level(r){return limits.filter(n=>r.after>n*60).length}
  const drivers=uniq(rows.map(r=>r.name)).sort()
  let html='<section><strong>RESOURCE TRANSPORT &nbsp; / &nbsp; '+region.toUpperCase()+' &nbsp; / &nbsp; CONFIDENTIAL</strong><h2>RT Driver Audit • '+$('shift').selectedOptions[0].textContent+'</h2>'+from+' through '+to+' • Eastern time • '+esc(shop)+' • '+drivers.length+' driver(s)'+
  '<div class="row">'+[['Shifts',rows.length],['Full shift time',total(rows,'span')],['Matched returns',matched.length+' / '+rows.length],['Elapsed after return',total(rows,'after')],['On Duty after return',total(rows,'on')],['Mean per match',avg(matched)]].map(([k,n])=>'<div class="k">'+k+'<b>'+n+'</b></div>').join('')+'</div>'+
  '<p>Durations are h:mm:ss. Full shift includes breaks. Only matched final trips contribute to return totals and averages. A dash means unavailable. Time after arrival may include inspections, repairs, paperwork or other work. Records alone cannot establish unworked time, pay or intent.</p>'+
  table('Driver|Shifts|Complete|Shift hours|Matched|Elapsed after|On Duty after|Avg. elapsed|Extended or higher',drivers.map(n=>{
   const a=rows.filter(r=>r.name===n),m=a.filter(r=>r.after!=null),count=m.filter(r=>level(r)>=3).length
   return [display(n),a.length,a.filter(r=>r.span!=null).length,total(a,'span'),m.length,total(m,'after'),total(m,'on'),avg(m),count>=2?'<em class="c3">'+count+' repeated</em>':count]
  }))
  html+='<p>'+levels.map((l,i)=>l+' '+(i===4?'&gt; '+limits[3]:'≤ '+limits[i])+' min').join(' • ')+'</p>'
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
  html+='<small>Batch checks • '+batch.duplicates+' duplicate rows removed • '+batch.unmatched.length+' trip rows outside matched driver windows. Incomplete spans excluded from hours.</small>'
  if(!selected.length&&!v('shift')&&mode==='All dates'&&batch.unmatched.length)html+='<details class="ui"><summary>Inspect unassigned or unmatched trips</summary>'+table('Driver|Truck|End|Destination|Source',batch.unmatched.map(t=>[display(t.name),esc(t.vehicle),local(t.end),esc(t.loc),esc(t.src)]))+'</details>'
  if(v('layout')==='Include event history')for(const r of rows)html+='<h3>'+display(r.name)+' • '+r.workDay+'</h3>'+table('Start|End|Event|Location / remark|Source',r.evidence.map(t=>[local(t.start),local(t.end),esc(t.status||'Trip '+t.vehicle),esc([t.from,t.loc,t.remark].filter(Boolean).join(' • ')),esc(t.src)]))
  $('report').innerHTML=html+'<small>Imported files • '+esc(files)+'</small></section>'
  if(printing){
   const by=esc(clean(v('author')))+', '+esc(clean(v('position')))
   const scope=$('shift').selectedOptions[0].textContent
   const sources=uniq(rows.flatMap(r=>r.evidence.map(t=>t.src.replace(/ · row \d+$/,''))))
   const readable=d=>new Date(d+'T12:00:00Z').toLocaleDateString('en-US',{timeZone:'UTC',dateStyle:'long'})
   const reportDate=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',dateStyle:'long'}).format(new Date())
   const summary=v('layout')==='Summary only',events=v('layout')==='Include event history'
   const ordered=[...rows].sort((a,b)=>a.name.localeCompare(b.name)||a.start-b.start)
   const stampText=t=>t==null?'—':local(t)
   let doc='<h1>Confidential Statement of Facts</h1>RT Driver Audit &nbsp; | &nbsp; '+scope+
    '<dl><dt>'+(drivers.length===1?'Employee':'Group')+'</dt><dd>'+(drivers.length===1?display(drivers[0]):drivers.length+' drivers listed below')+'</dd>'+
    '<dt>Prepared by</dt><dd>'+by+'</dd><dt>Review period</dt><dd>'+(from===to?readable(from):readable(from)+' through '+readable(to))+' (shift start dates)</dd><dt>Report date</dt><dd>'+reportDate+'</dd><dt>Subject</dt><dd>ELD duty status and final vehicle return to '+esc(shop)+'</dd></dl>'+
    '<h3>1. Purpose and scope</h3><p>This review compares Samsara Hours of Service records with driver-attributed Trip History entries. It measures elapsed time from the final matched shop arrival to the last transition to Off Duty and identifies periods for management review.</p>'+
    '<h3>2. Summary of recorded activity</h3><p>The review covered '+rows.length+(rows.length===1?' shift':' shifts')+'. Matched final returns totaled '+matched.length+'. Unreconciled shifts totaled '+(rows.length-matched.length)+'. Complete shifts totaled '+total(rows,'span')+' including breaks. Time after matched returns totaled '+total(matched,'after')+' elapsed and '+total(matched,'on')+' recorded as On Duty. The mean elapsed interval was '+avg(matched)+' per matched shift.</p>'+
    table('Driver|Shifts|Matched|Full span|Elapsed after|On Duty after|Mean elapsed|Extended or higher',drivers.map(n=>{
     const a=rows.filter(r=>r.name===n),m=a.filter(r=>r.after!=null)
     return [display(n),a.length,m.length,total(a,'span'),total(m,'after'),total(m,'on'),avg(m),m.filter(r=>level(r)>=3).length]
    }))+
    '<p>All times are Eastern. Durations use hours, minutes and seconds. A dash indicates unavailable data. Incomplete spans are excluded from full hours. Unmatched returns are excluded from return totals and means.</p>'
   if(!summary){
    doc+='<h3>3. Chronological duty-status and trip review</h3>'
    for(const r of ordered){
     const peers=base.filter(p=>p.name!==r.name&&p.shift===r.shift&&r.assignment&&p.assignment===r.assignment&&p.after!=null)
     doc+='<div class="entry"><strong>'+display(r.name)+' &nbsp; | &nbsp; '+r.workDay+' &nbsp; | &nbsp; '+(r.shift==='D'?'Day':'Night')+' shift &nbsp; | &nbsp; Unit '+esc(r.vehicles.join(', ')||'unavailable')+'</strong>'+
      table('On Duty|Final shop return|Off Duty|Full span|Elapsed after|On Duty after',[[stampText(r.start),stampText(r.arrival),stampText(r.end),duration(r.span),duration(r.after),duration(r.on)]])+
      '<strong>'+(r.after==null?'Return unverified':levels[level(r)])+'</strong>'+esc(r.flags.length?' • '+r.flags.join(' • '):'')+
      (r.notes.length?'<small>Log remarks — '+esc(r.notes.join(' • '))+'</small>':'')+
      (r.assignment?'<small>Scheduled pad — '+esc(r.assignment)+' • Other drivers on this shift and pad averaged '+avg(peers)+' across '+peers.length+' matched shifts.</small>':'')+'</div>'
    }
   }
   const n=summary?3:4
   doc+='<h3>'+n+'. Record reconciliation and sources</h3><p>Shifts are separated by '+rest+' hours of rest. Scheduled shift assignments take precedence. For inferred shifts, starts before 11:00 are classified as day and later starts as night. Check inferred assignments and incomplete records against dispatch.</p>'+
    '<p>Review levels in minutes • '+levels.map((l,i)=>l+(i===4?' above '+limits[3]:' through '+limits[i])).join(' • ')+'. These levels prioritize review. They do not establish whether the driver performed work, received pay or acted intentionally.</p>'+
    '<small>Source files for these shifts — '+esc(sources.join(' • '))+'</small>'+(events?'<p>Exhibit A contains the underlying entries for the selected shifts.</p>':'')+
    '<div class="sign"><h3>'+(n+1)+'. Submission</h3><p>Submitted for Fleet Operations management review. Inspections, maintenance, paperwork and other work may occur after arrival. The records do not establish when the employee left the premises.</p>'+
    '<p><strong>Prepared by</strong> &nbsp; '+by+'</p><p>Signature ___________________________________ &nbsp; Date __________________</p><p>Received by _________________________________ &nbsp; Date __________________</p></div>'
   if(events){
    doc+='<h3 class="exhibit">Exhibit A &nbsp; | &nbsp; Supporting duty and trip records</h3>'
    for(const r of ordered)doc+='<h3>'+display(r.name)+' • '+r.workDay+'</h3>'+table('Start|End|Event|Location and remarks|Source',r.evidence.map(t=>[local(t.start),local(t.end),esc(t.status||'Trip '+t.vehicle),esc([t.from,t.loc,t.remark].filter(Boolean).join(' • ')),esc(t.src)]))
   }
   $('paper').innerHTML=doc
  }
  return true
 }
}
