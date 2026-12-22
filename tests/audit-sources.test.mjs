import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {verifyManifest} from '../audit-sources.mjs'
import worker from '../worker.mjs'
import {buildCoverage,readiness} from '../public/source-library.mjs'
import {driverName,stamp,read,audit} from '../public/shop-audit.mjs'

const day='2026-11-10',next='2026-11-11'
const d={first:'Alex',last:'Example',id:'driver',shift:'N',rotation:'6/1',anchor:day,start:'2026-01-01',reset:0}
const drivers=[d],state={drivers,overrides:{}},util={stamp,driverName}
const name='alex example',start=stamp(day+' 17:00'),end=stamp(next+' 05:00')
const row=(a,b,status='ON DUTY')=>({name,start:a,end:b,status})
const index=(kind,...rows)=>({kind,coverage:buildCoverage(kind,rows)})
const trip=index('trip',row(end-600,end-300))
test('readiness joins adjoining ELD exports, including midnight breaks, and finds gaps on either side',()=>{
 const midnight=stamp(next+' 00:00')
 const a=index('eld',row(start,midnight),row(start,midnight))
 const b=index('eld',row(midnight,end-1200,'OFF DUTY'),row(end-1200,end,'DRIVING'))
 const [r]=readiness(state,[a,b,trip],day,next,util,end+86401)
 assert.deepEqual([r.count,r.eld,r.trip,r.rest],[2,[next],[next],[]])
 const [gap]=readiness(state,[a,index('eld',row(midnight+1,end)),trip],day,day,util,end)
 assert.deepEqual(gap.eld,[day])
 const [pending]=readiness(state,[],day,day,util,end-1)
 assert.deepEqual([pending.count,pending.pending,pending.eld],[0,[day],[]])
})
test('approved time off, anchors, ambiguous names and off-only coverage remain distinct',()=>{
 const sources=[index('eld',row(start,end,'OFF DUTY')),index('trip',{...row(start,end),name:''})]
 const [r]=readiness(state,sources,'2026-11-08',day,util,end)
 assert.deepEqual([r.count,r.eld,r.rest,r.trip],[1,[],[day],[day]])
 const leave={...d,leavePeriods:[{kind:'timeoff',from:day,to:day}]}
 assert.equal(readiness({drivers:[leave]},sources,day,day,util,end)[0].count,0)
 assert.equal(readiness({drivers:[d,{...d,id:'d2'}]},sources,day,day,util,end)[0].issue,'Duplicate name')
 assert.equal(readiness({drivers:[{...d,anchor:''}]},sources,day,day,util,end)[0].issue,'Missing anchor')
})
test('scheduled coverage respects the Eastern daylight saving transition',()=>{
 const from='2026-10-31',to='2026-11-01'
 const a=stamp(from+' 17:00'),b=stamp(to+' 05:00')
 const roster={drivers:[{...d,anchor:from}]}
 assert.equal(b-a,13*3600)
 assert.deepEqual(readiness(roster,[index('eld',row(a,a+12*3600))],from,from,util,b)[0].eld,[from])
 assert.deepEqual(readiness(roster,[index('eld',row(a,b))],from,from,util,b)[0].eld,[])
})
test('exact rows imported twice count once, changed overlapping trip data is unresolved',async()=>{
 const logs=await read(new File([`Driver,Date,Start Time,End Time,Status,Vehicles
Alex Example,11/10/2026,5:00 PM,11:00 PM,ON DUTY,100
Alex Example,11/10/2026,11:00 PM,11:59 PM,OFF DUTY,100`],'eld.csv'),'eld')
 const trips=await read(new File([`Driver,Asset,Start Time,End time,End Location
"Example, Alex",Vehicle-100,"Nov 10, 2026 6:00 PM","Nov 10, 2026 8:00 PM",Yard`],'trips.csv'),'trip')
 const repeat={...trips[0],src:'second.csv · row 2'}
 const result=audit([...logs,...logs],[...trips,repeat],state,'Yard')
 assert.equal(result.duplicates,3)
 assert.equal(result.out[0].after,3*3600)
 assert.equal(audit(logs,[...trips,{...repeat,end:repeat.end+60}],state,'Yard').out[0].after,null)
})

function database(){
 const db=new DatabaseSync(':memory:')
 db.exec('CREATE TABLE login_attempts(key TEXT PRIMARY KEY,count INT,bucket INT)')
 return {prepare(sql){
  const stmt=db.prepare(sql)
  let values=[]
  return {bind(...args){values=args;return this},first:()=>stmt.get(...values),all:()=>({results:stmt.all(...values)}),run:()=>({meta:stmt.run(...values)})}
 }}
}
const digest=bytes=>createHash('sha256').update(bytes).digest('hex')
function fixture(){
 const objects=new Map()
 const bucket={
  async put(key,body,options){
   assert.equal(options.onlyIf.etagDoesNotMatch,'*')
   const bytes=Buffer.from(await new Response(body).arrayBuffer())
   assert.equal(digest(bytes),options.sha256)
   if(objects.has(key))return null
   const v={size:bytes.length,body:bytes}
   objects.set(key,v)
   return v
  },get:key=>objects.get(key),head:key=>objects.get(key)
 }
 const env={DB:database(),NEPA_DB:database(),SESSION_SECRET:crypto.randomUUID(),AUDIT_FILES:bucket}
 for(const prefix of ['','NEPA_'])for(const key of ['ADMIN','DRIVER','DAY_LEAD','NIGHT_LEAD'])env[prefix+key+'_PASSWORD']=crypto.randomUUID()
 const host='https://local.invalid'
 const request=(region,session,path='audit-sources',method='GET',body,origin=host)=>worker.fetch(new Request(host+'/'+region+'/api/'+path,{method,headers:{origin,cookie:session,...(body?{'Content-Length':String(Buffer.byteLength(body))}:{})},body}),env)
 async function session(region,role='admin'){
  let cookie=''
  for(const r of (role==='driver'?['driver']:['driver',role])){
   const key=({D:'DAY_LEAD',driver:'DRIVER',admin:'ADMIN'})[r]
   const password=env[(region==='nepa'?'NEPA_':'')+key+'_PASSWORD']
   const res=await request(region,cookie,'login','POST',JSON.stringify({role:r,password}))
   assert.equal(res.status,200)
   cookie=res.headers.get('set-cookie').split(';')[0]
  }
  return cookie
 }
 return {objects,env,request,session}
}
test('regional management only, invalid origins rejected and missing storage fails safely',async()=>{
 const {env,request,session}=fixture()
 for(const cookie of ['',await session('swapp','driver'),await session('swapp','D'),await session('nepa')]){
  assert.equal((await request('swapp',cookie)).status,403)
 }
 const admin=await session('swapp')
 assert.equal((await request('swapp',admin,'audit-sources','PUT','a','https://outside.invalid')).status,403)
 assert.equal((await request('swapp',admin,'audit-sources?sha=bad')).status,400)
 env.AUDIT_FILES=null
 assert.equal((await request('swapp',admin)).status,503)
})
test('regional catalog, content-addressed originals, retries, duplicate protection and downloads',async()=>{
 const {session,request,objects,env}=fixture()
 const admin=await session('swapp'),nepa=await session('nepa')
 const run=(...args)=>request('swapp',admin,...args)
 const add=await run('driver-audit','POST',JSON.stringify({action:'add',name:'Local Reviewer',title:'Manager'}))
 const {id}=await add.json()
 const raw='synthetic export',sha=digest(raw),base='audit-sources?sha='+sha,path=base+'&manager='+id
 const meta={kind:'trip',n:1,filename:'fleet.xlsx',bytes:raw.length,coverage:trip.coverage}
 const save=changes=>run(path,'POST',JSON.stringify({...meta,...changes}))
 assert.equal((await run(base,'PUT',raw)).status,403)
 assert.equal((await save()).status,409)
 assert.equal((await run(path,'PUT',raw)).status,200)
 assert.equal((await run(path,'PUT',raw)).status,200)
 assert.equal((await run(base)).status,404)
 assert.equal((await save({filename:'../a.csv'})).status,400)
 assert.equal((await save({coverage:[]})).status,400)
 assert.equal((await save({bytes:100})).status,409)
 assert.equal((await (await save()).json()).duplicate,false)
 assert.equal((await (await save({filename:'other.csv'})).json()).duplicate,true)
 assert.equal((await (await run(path,'PUT',raw)).json()).duplicate,true)
 const {rows}=await (await run()).json()
 assert.equal(rows.length,1)
 const source={file:rows[0].filename,sha256:sha,bytes:raw.length,library:true,kind:'trip',importer:rows[0].importer,imported:rows[0].created}
 assert.equal(await verifyManifest(env.DB,[source]),true)
 assert.equal(await verifyManifest(env.DB,[{...source,file:'renamed.xlsx'}]),false)
 assert.equal(await verifyManifest(env.DB,[source,source]),false)
 assert.equal(await verifyManifest(env.DB,[{...source,sha256:digest('other')}]),false)
 assert.equal(rows[0].filename,'fleet.xlsx')
 assert.deepEqual(rows[0].people,[name])
 assert.deepEqual(await (await run(base+'&index=1')).json(),trip.coverage)
 const downloaded=await run(base)
 assert.match(downloaded.headers.get('Cache-Control'),/no-store/)
 assert.equal(await downloaded.text(),raw)
 assert.equal((await request('nepa',nepa,base)).status,404)
 assert.equal((await (await request('nepa',nepa)).json()).rows.length,0)
 assert.deepEqual([...objects.keys()],['rt-audit/swapp/'+sha])
 objects.clear()
 assert.equal((await run(base)).status,409)
})
test('trip indexes compact large fleets without adding movement in a neighboring shift',()=>{
 const before=row(start-7200,start-7100),morning=row(start-3600,start)
 const after=row(end,end+60)
 const data=index('trip',before,morning,after)
 assert.equal(data.coverage[0].spans.length,2)
 assert.deepEqual(readiness(state,[data],day,day,util,end)[0].trip,[day])
 const withNight=index('trip',before,morning,after,row(start+600,start+700))
 assert.deepEqual(readiness(state,[withNight],day,day,util,end)[0].trip,[])
})
