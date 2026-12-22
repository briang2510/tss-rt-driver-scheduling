import {DatabaseSync} from 'node:sqlite'
import regional from '../regional.mjs'
const db=new DatabaseSync(':memory:')
db.exec("CREATE TABLE app_state(id INTEGER PRIMARY KEY,version INT,data TEXT);CREATE TABLE login_attempts(key TEXT PRIMARY KEY,count INT,bucket INT)")
const drivers=['Day','Night'].map((last,i)=>({id:'d'+i,first:'Test',last,shift:i?'N':'D',reset:0,start:'2026-01-01',anchor:'2026-11-10',rotation:'6/1',truck:'101'}))
db.prepare('INSERT INTO app_state VALUES(1,2,?)').run(JSON.stringify({drivers,trucks:[],overrides:{},absences:{},holidays:[],audit:[]}))
const env={ADMIN_PASSWORD:'local-test',SESSION_SECRET:crypto.randomUUID(),DAY_LEAD_PASSWORD:'D',NIGHT_LEAD_PASSWORD:'N',DB:{prepare(sql){const q=db.prepare(sql);let args=[];return{bind(...x){args=x;return this},first(){return q.get(...args)},all(){return{results:q.all(...args)}},run(){return{meta:q.run(...args)}}}}}}
const origin='https://test.invalid'
const login=await regional.fetch(new Request(origin+'/api/login',{method:'POST',headers:{origin},body:JSON.stringify({role:'admin',password:'local-test'})}),env)
const cookie=login.headers.get('set-cookie').split(';')[0]
import test from 'node:test'
import assert from 'node:assert/strict'
const request=(data,session=cookie,path='')=>regional.fetch(new Request(origin+'/api/driver-audit'+path,{method:data?'POST':'GET',headers:{origin,cookie:session},body:data?JSON.stringify(data):undefined}),env)
test('regional audit history requires management, an active reviewer and a current schedule',async()=>{
 assert.equal((await request(null,'')).status,403)
 const lead=await regional.fetch(new Request(origin+'/api/login',{method:'POST',headers:{origin},body:JSON.stringify({role:'D',password:'D'})}),env)
 assert.equal((await request(null,lead.headers.get('set-cookie').split(';')[0])).status,403)
 const entry={action:'add',name:'Example Reviewer',title:'Fleet Manager'}
 const {id:manager}=await (await request(entry)).json()
 assert.ok(manager)
 assert.equal((await request(entry)).status,409)
 const review={id:crypto.randomUUID(),action:'finalize',scope:'Day shift',mode:'D',from:'2025-01-01',to:'2025-01-02',sources:[{file:'test.csv'}],exceptions:[{decision:'Approved off',note:''}],manager,version:2,changes:[],checks:[],totals:{},coverage:[]}
 assert.equal((await request(review)).status,400)
 review.exceptions[0].note='Dispatch confirmed'
 assert.equal((await request({...review,version:1})).status,409)
 assert.equal((await request(review)).status,200)
 assert.equal((await request(review)).status,409)
 const second=(await (await request({...entry,name:'Second Reviewer'})).json()).id
 const change={action:'revise',manager:second,id:review.id,kind:'schedule',index:0,revision:0,value:'Unapproved off',reason:'Dispatch correction 11'}
 assert.equal((await request(change,'')).status,403)
 assert.equal((await request(change,lead.headers.get('set-cookie').split(';')[0])).status,403)
 assert.equal((await request({...change,reason:' '})).status,400)
 assert.equal((await request({...change,index:3})).status,400)
 assert.equal((await request(change)).status,200)
 assert.equal((await request(change)).status,409)
 assert.equal((await request({...change,revision:1,value:'Approved off',reason:'Later approval'})).status,200)
 const snapshot=await (await request(null,cookie,'?id='+review.id)).json()
 assert.equal(JSON.parse(snapshot.record).exceptions[0].decision,'Approved off')
 assert.deepEqual(snapshot.revisions.map(x=>x.value),['Unapproved off','Approved off'])
 assert.equal(snapshot.revisions[0].reviewer.name,'Second Reviewer')
 assert.equal((await (await request(null,cookie,'?search=Example')).json()).history[0].revisions,2)
 assert.equal((await (await request(null,cookie,'?search=absent')).json()).history.length,0)
 assert.equal((await request({action:'retire',manager})).status,200)
 assert.equal((await request({...review,id:crypto.randomUUID()})).status,409)
 const result=await (await request(null,cookie,'?id='+review.id)).json()
 assert.equal(JSON.parse(result.record).reviewer.name,entry.name)
 assert.equal(db.prepare('SELECT version FROM app_state').get().version,2)
})

test('Chad reviews each attendance exception independently before signing a driver, including in a group',async()=>{
 const add=async name=>(await (await request({action:'add',name,title:'Fleet Operations Manager'})).json()).id
 const manager=await add('Filing Reviewer'),chad=await add('Chad Kerns')
 const id=crypto.randomUUID()
 const coverage=drivers.map(d=>({id:d.id,name:d.first+' '+d.last}))
 const exceptions=[0,0,1].map((i,j)=>({...coverage[i],date:'2025-02-0'+(j+1),reason:j?'Scheduled shift without matching work':'Called off',attendanceType:j?'':'Called off',note:'Dispatch record '+j,decision:'Data unavailable'}))
 const body={id,mode:'both',scope:'Both shifts',action:'finalize',from:'2025-02-01',to:'2025-02-03',version:2,manager,coverage,exceptions,sources:[{file:'example.csv'}],changes:[],checks:[]}
 assert.equal((await request(body)).status,200)
 const directory=async()=> (await (await request(null,cookie,'?view=drivers')).json()).audits.find(a=>a.id===id).drivers
 const task={action:'revise',id,revision:0,kind:'attendance',driverId:'d0',index:0,value:'Entry reviewed',manager:chad,reason:'Dispatch file reviewed'}
 const sign={...task,kind:'signoff',index:-1,value:'Audit reviewed'}
 const post=async change=>(await request(change)).status
 assert.deepEqual((await directory()).map(d=>d.pending),[2,1])
 assert.equal(await post({...task,manager}),403)
 assert.equal(await post({...task,driverId:'d1'}),400)
 assert.equal(await post(sign),409)
 assert.equal(await post(task),200)
 assert.equal(await post({...sign,revision:1}),409)
 assert.equal(await post({...task,index:1,revision:1}),200)
 assert.equal(await post({...sign,revision:2}),200)
 const done=await directory()
 assert.ok(done[0].signed)
 assert.equal(done[1].signed,null)
 assert.equal(await post({...task,revision:3,kind:'schedule',value:'Verified work',manager}),200)
 const edited=await directory()
 assert.equal(edited[0].signed,null)
 assert.equal(edited[0].pending,1)
 assert.equal(await post({...task,revision:3}),409)
 assert.equal(await post({...task,revision:4}),200)
 assert.equal(await post({action:'retire',manager:chad}),200)
 assert.equal(await post({...sign,revision:5}),409)
})

test('driver list pages include older group records and keep identical names separate by roster ID',async()=>{
 const add=db.prepare('INSERT INTO rt_reviews VALUES(?,?,?,?,?,?,?)')
 for(let i=0;i<107;i++){
  const a={coverage:[{id:'alpha',name:'Example Driver'},{id:'beta',name:'Example Driver'}],checks:[],exceptions:[]}
  add.run('group-'+i,'2025-02-01T12:00:00Z','Reviewer','Group','2025-01-01','2025-01-31',JSON.stringify(a))
 }
 const seen=new Set()
 let cursor=''
 for(let k=0;k<6;k++){
  const page=await (await request(null,cookie,'?view=drivers'+cursor)).json()
  for(const a of page.audits)if(a.id.startsWith('group-')){
   assert.deepEqual(a.drivers.map(x=>x.id),['alpha','beta'])
   assert.ok(!seen.has(a.id))
   seen.add(a.id)
  }
  if(!page.more)break
  const last=page.audits.at(-1)
  cursor='&before='+encodeURIComponent(last.created)+'&lastId='+encodeURIComponent(last.id)
 }
 assert.equal(seen.size,107)
})

test('non-Chad runs persist once as pending drafts, including incomplete schedule decisions',async()=>{
 const add=async name=>(await (await request({action:'add',name,title:'Supervisor'})).json()).id
 const manager=await add('Draft Preparer'),chad=await add('Kerns, Chad'),other=await add('Other Reviewer')
 const person={id:'d1',name:'Test Night'},id=crypto.randomUUID()
 const exception={...person,reason:'Possible missed shift',attendanceType:'Possible missed shift',date:'2025-01-02',options:['Approved off','Data unavailable']}
 const run={action:'autosave',id,manager,draftVersion:0,writeId:crypto.randomUUID(),scope:'Night shift',mode:'N',from:'2025-01-01',to:'2025-01-02',
  coverage:[person],version:2,printSnapshot:'draft-copy',workspace:'computed-evidence',sources:[{file:'Test.csv'}],checks:[],changes:[],exceptions:[exception]}
 const post=async body=>(await request(body)).status
 const read=async()=>JSON.parse((await (await request(null,cookie,'?id='+id)).json()).record)
 const list=async()=> (await (await request(null,cookie,'?search='+id)).json()).history
 assert.equal((await request(run,'')).status,403)
 assert.equal(await post({...run,manager:chad}),400)
 assert.equal(await post({...run,manager:other,version:0}),409)
 assert.equal(await post({...run,sources:[]}),400)
 assert.equal((await list()).length,0)
 const saved=await (await request(run)).json()
 assert.equal(saved.draft,true)
 assert.equal(saved.version,1)
 assert.deepEqual(await (await request(run)).json(),saved)
 assert.equal((await read()).draft,true)
 assert.equal((await list()).length,1)
 assert.equal((await list())[0].draft,1)
 const entry=(await (await request(null,cookie,'?view=drivers')).json()).audits.find(d=>d.id===id)
 assert.equal(entry.draft,1)
 assert.equal(entry.drivers[0].signed,null)
 assert.equal(entry.drivers[0].pending,1)
 const edit={action:'revise',manager:chad,revision:0,id,index:0,driverId:'d1',kind:'attendance',value:'Entry reviewed',reason:'Verified'}
 assert.equal(await post(edit),409)
 const update={...run,workspace:undefined,draftVersion:1,writeId:crypto.randomUUID()}
 assert.equal(await post({...update,action:'finalize'}),400)
 assert.equal(await post({...update,manager:other}),403)
 assert.equal(await post({...update,scope:'Other scope'}),409)
 assert.equal(await post({...update,exceptions:[]}),409)
 const decision={decision:'Approved off',note:'Dispatch confirmation'}
 const applied={...update,manager:chad,exceptions:[{...exception,...decision}],changes:[{exception:0,...decision}]}
 assert.equal(await post(applied),200)
 assert.equal(await post(update),409)
 const active=await read()
 assert.equal(active.workspace,run.workspace)
 assert.equal(active.manager,manager)
 assert.equal(active.lastEditor.id,chad)
 assert.equal(active.changes[0].reviewer.id,chad)
 const file={...applied,action:'finalize',draftVersion:2,writeId:crypto.randomUUID(),printSnapshot:'reviewed-copy'}
 assert.equal(await post({...file,changes:[]}),409)
 assert.equal(await post(file),200)
 assert.equal(await post(file),200)
 assert.equal(await post({...applied,draftVersion:2,writeId:crypto.randomUUID()}),409)
 assert.equal((await list()).length,1)
 assert.equal((await list())[0].draft,null)
 const report=await read()
 assert.equal(report.reviewer.id,manager)
 assert.equal(report.lastEditor.id,chad)
 assert.equal(report.workspace,undefined)
 assert.equal(report.printSnapshot,'reviewed-copy')
 assert.equal(await post(edit),200)
})

test('a clean individual draft needs Chad review without manufacturing a time-off decision',async()=>{
 const manager=(await (await request({action:'add',name:'Test Coordinator',title:'Coordinator'})).json()).id
 const id=crypto.randomUUID()
 const run={id,manager,scope:'Individual',mode:'one',driver:'d0',coverage:[{id:'d0',name:'Test Day'}],version:2,from:'2025-01-02',to:'2025-01-02',
  action:'autosave',writeId:crypto.randomUUID(),draftVersion:0,exceptions:[],changes:[],checks:[],printSnapshot:'copy',workspace:'work',sources:[{file:'data.csv'}]}
 assert.equal((await request(run)).status,200)
 const entry=(await (await request(null,cookie,'?view=drivers')).json()).audits.find(d=>d.id===id)
 assert.deepEqual(entry.drivers,[{id:'d0',name:'Test Day',pending:0,required:0,signed:null}])
 assert.equal(entry.draft,1)
 const put=()=>request({...run,draftVersion:1,writeId:crypto.randomUUID()})
 assert.deepEqual((await Promise.all([put(),put()])).map(r=>r.status).sort(),[200,409])
})
