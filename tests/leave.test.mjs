import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs';
import worker from '../regional.mjs';
import {schedule,daily,monthlyAudit,rotationPlan,availablePool,truckPool,relief,today} from '../public/schedule.mjs';
import {overview} from '../public/overview.mjs';
const driver=(rotation='21/7')=>({id:'a',first:'Test',last:'Driver',shift:'D',phone:'',truck:'101',partner:'',start:'2026-01-01',anchor:'2026-12-01',reset:0,secondOff:6,rotation,padMode:'single',pad:'',terminated:null});
test('leave overlays all rotations and restores original schedule and assignments, including work overrides',()=>{
 for(const rotation of ['21/7','6/1','5/2']){
  const d=driver(rotation),original=structuredClone(d);
  d.leavePeriods=[{from:'2026-12-05',to:'2026-12-20',reason:'Medical'}];
  const state={drivers:[d],overrides:{'a|2026-12-07':{code:'W'}},absences:{'a|2026-12-07':{active:true}},lateReports:{'a|2026-12-07':{active:true,minutes:12}},holidays:[]};
  assert.equal(schedule(d,'2026-12-07',state.overrides).code,'LV');
  assert.equal(schedule(d,'2026-12-07',state.overrides).underlyingCode,'D');
  assert.equal(daily(state,'2026-12-07')[0].code,'LV');
  assert.equal(relief(state,'2026-12-07').length,1);
  assert.equal(availablePool(state,'2026-12-07').length,0);
  assert.equal(truckPool(state,'2026-12-07','101').length,0);
  assert.deepEqual(rotationPlan(d,'2026-12-21'),rotationPlan(original,'2026-12-21'));
  assert.deepEqual(schedule(d,'2026-12-21'),schedule(original,'2026-12-21'));
  const audit=monthlyAudit(state,d,'2026-12','2026-12-31');
  assert.equal(audit.counts.LV,16);assert.equal(audit.absentDays,0);assert.equal(audit.lateDays,0);assert.equal(audit.lateMinutes,0);
  const view=overview([state,{drivers:[],holidays:[],overrides:{}}],'2026-12','2026-12-31');assert.equal(view.regions[0].days[6].counts.LV,1);assert.equal(view.regions[0].days[6].counts.D,0);assert.equal(view.regions[0].performance[0].leave,16);assert.ok(!JSON.stringify(view).includes('Medical'));
  d.leavePeriods[0].to='';assert.equal(schedule(d,'2027-03-01').code,'LV');d.leavePeriods[0].cancelled=true;assert.deepEqual(schedule(d,'2027-03-01'),schedule(original,'2027-03-01'));
 }
});
test('regional API restricts leave edits, protects reason and notes, preserves history and allows return',async()=>{
 const db=new DatabaseSync(':memory:');db.exec(fs.readFileSync(new URL('../migrations/0001_init.sql',import.meta.url),'utf8'));
 const env={ADMIN_PASSWORD:'test-admin',DAY_LEAD_PASSWORD:'test-lead',NIGHT_LEAD_PASSWORD:'test-lead',SESSION_SECRET:'a-test-only-long-random-value-at-least-32',DB:{prepare(sql){const p=db.prepare(sql);return{bind(...args){return{first:async()=>p.get(...args),run:async()=>({meta:{changes:Number(p.run(...args).changes)}})}},first:async()=>p.get()}}}};
 const origin='https://test.example';const req=(path,method='GET',data,cookie='')=>worker.fetch(new Request(origin+'/api/'+path,{method,headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/json','CF-Connecting-IP':'leave-test'},...(data===undefined?{}:{body:JSON.stringify(data)})}),env);
 const login=async(role,password)=>(await req('login','POST',{role,password})).headers.get('Set-Cookie').split(';')[0];
 const admin=await login('admin','test-admin'),lead=await login('D','test-lead');
 const d={...driver('6/1'),start:'2020-01-01',anchor:today(),reset:(new Date(today()+'T00:00:00Z').getUTCDay()+1)%7};
 assert.equal((await req('state','PUT',{version:0,data:{drivers:[d],holidays:[],overrides:{}}},admin)).status,200);
 const payload={id:'a',from:today(),to:'',reason:'Family',note:'Confidential note',reporter:'Manager'};
 assert.equal((await req('leave','POST',payload,lead)).status,403);
 assert.equal((await req('leave','POST',{...payload,reason:'invalid'},admin)).status,400);
 const created=await req('leave','POST',payload,admin);assert.equal(created.status,200);const {leaveId}=await created.json();
 assert.equal((await req('leave','POST',payload,admin)).status,409);
 for(const cookie of ['',lead]){const pub=await (await req('state','GET',undefined,cookie)).json();assert.deepEqual(pub.drivers[0].leavePeriods,[{from:today(),to:''}]);assert.ok(!JSON.stringify(pub).includes('Confidential note'));assert.ok(!JSON.stringify(pub).includes('Family'))}
 assert.equal((await req('absence','POST',{id:'a',day:today(),active:true,reporter:'Manager'},admin)).status,400);
 let a=await (await req('state','GET',undefined,admin)).json();assert.equal(a.drivers[0].leavePeriods[0].reason,'Family');a.drivers[0].leavePeriods=[];
 assert.equal((await req('state','PUT',{version:a.version,data:a},admin)).status,200);
 a=await (await req('state','GET',undefined,admin)).json();assert.equal(a.drivers[0].leavePeriods.length,1);
 assert.equal((await req('leave','POST',{...payload,leaveId,to:today()},admin)).status,200);
 a=await (await req('state','GET',undefined,admin)).json();const tomorrow=new Date(Date.parse(today())+86400000).toISOString().slice(0,10);assert.equal(schedule(a.drivers[0],tomorrow).code,schedule(d,tomorrow).code);assert.equal(a.drivers[0].anchor,d.anchor);
 assert.equal((await req('leave','POST',{id:'a',leaveId,action:'cancel',reporter:'Manager',note:'Entered in error'},admin)).status,200);
 a=await (await req('state','GET',undefined,admin)).json();assert.equal(a.drivers[0].leavePeriods[0].cancelled,true);assert.ok(a.audit.some(x=>x.action==='Leave cancelled'&&x.before.reason==='Family'));assert.equal(schedule(a.drivers[0],today()).code,schedule(d,today()).code);
});
