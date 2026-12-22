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
 assert.equal((await request({action:'retire',manager})).status,200)
 assert.equal((await request({...review,id:crypto.randomUUID()})).status,409)
 const result=await (await request(null,cookie,'?id='+review.id)).json()
 assert.equal(JSON.parse(result.record).reviewer.name,entry.name)
 assert.equal(db.prepare('SELECT version FROM app_state').get().version,2)
})
