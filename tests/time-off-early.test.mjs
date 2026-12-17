import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs';
import vm from 'node:vm';
import worker from '../regional.mjs';
import {schedule,daily,monthlyAudit,rotationPlan,availablePool,truckPool,today} from '../public/schedule.mjs';
import {overview} from '../public/overview.mjs';
const driver={id:'d',first:'Test',last:'Driver',shift:'D',phone:'',truck:'101',partner:'',start:'2020-01-01',anchor:'2026-12-01',reset:0,secondOff:6,rotation:'6/1',padMode:'single',pad:'',terminated:null};
test('additional time off preserves ordinary days off and the underlying rotation',()=>{
 for(const rotation of ['21/7','6/1','5/2']){
 const original={...driver,rotation},d={...original,leavePeriods:[{kind:'timeoff',from:'2026-12-10',to:'2026-12-15',reason:'Personal request'}]};
 const state={drivers:[d],overrides:{},holidays:[],earlyReports:{'d|2026-12-09':{active:true,minutes:30,reason:'No reason given'}}};
 let count=0;for(let i=10;i<=15;i++){const day='2026-12-'+i,code=schedule(original,day).code,expected=['D','N','T'].includes(code)?'P':code;assert.equal(schedule(d,day).code,expected);assert.equal(availablePool(state,day).length,0);assert.equal(truckPool(state,day,'101').length,0);if(expected==='P')count++;}
 assert.deepEqual(rotationPlan(d,'2026-12-16'),rotationPlan(original,'2026-12-16'));
 assert.equal(schedule(d,'2026-12-16').code,schedule(original,'2026-12-16').code);
 const a=monthlyAudit(state,d,'2026-12','2026-12-17');assert.equal(a.counts.P,count);assert.equal(a.earlyDays,1);assert.equal(a.earlyMinutes,30);assert.equal(a.absentDays,0);assert.equal(daily(state,'2026-12-09')[0].code,'D');
 const o=overview([state,{drivers:[],holidays:[],overrides:{}}],'2026-12','2026-12-17');assert.equal(o.regions[0].performance[0].early,1);assert.ok(!JSON.stringify(o).includes('No reason given'));
 }
});
test('regional management can record time off and early departure, with protected reasons and corrections',async()=>{
 const db=new DatabaseSync(':memory:');db.exec(fs.readFileSync(new URL('../migrations/0001_init.sql',import.meta.url),'utf8'));
 const env={ADMIN_PASSWORD:'test-admin',DAY_LEAD_PASSWORD:'test-lead',NIGHT_LEAD_PASSWORD:'test-lead',SESSION_SECRET:'a-test-only-long-random-value-at-least-32',DB:{prepare(sql){const p=db.prepare(sql);return{bind(...args){return{first:async()=>p.get(...args),run:async()=>({meta:{changes:Number(p.run(...args).changes)}})}},first:async()=>p.get()}}}};
 const origin='https://test.example',req=(path,method='GET',data,cookie='')=>worker.fetch(new Request(origin+'/api/'+path,{method,headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/json','CF-Connecting-IP':'extra-timeoff-test'},...(data===undefined?{}:{body:JSON.stringify(data)})}),env);
 const login=async(role,password)=>(await req('login','POST',{role,password})).headers.get('Set-Cookie').split(';')[0];
 const admin=await login('admin','test-admin'),lead=await login('D','test-lead');const day=today(),d={...driver,anchor:day,reset:(new Date(day+'T00:00:00Z').getUTCDay()+1)%7},tomorrow=new Date(Date.parse(day)+86400000).toISOString().slice(0,10);
 assert.equal((await req('state','PUT',{version:0,data:{drivers:[d],holidays:[],overrides:{}}},admin)).status,200);
 const p={id:'d',kind:'timeoff',from:tomorrow,to:tomorrow,reason:'Family commitment',reporter:'Manager',note:'private note'};
 assert.equal((await req('leave','POST',p,lead)).status,403);assert.equal((await req('leave','POST',{...p,to:''},admin)).status,400);
 const response=await req('leave','POST',p,admin);assert.equal(response.status,200);const {leaveId}=await response.json();assert.equal((await req('leave','POST',p,admin)).status,409);
 const early={id:'d',day,active:true,reason:'No reason given',minutes:45,reporter:'Manager',note:'private early note'};
 assert.equal((await req('early','POST',early,lead)).status,403);assert.equal((await req('early','POST',{...early,reason:'Invalid'},admin)).status,400);assert.equal((await req('early','POST',early,admin)).status,200);assert.equal((await req('early','POST',early,admin)).status,409);assert.equal((await req('absence','POST',{...early,reason:'Sick'},admin)).status,409);
 const l=await (await req('state','GET',undefined,lead)).json();assert.deepEqual(l.earlyReports['d|'+day],{active:true,minutes:45});assert.deepEqual(l.drivers[0].leavePeriods,[{from:tomorrow,to:tomorrow,kind:'timeoff'}]);assert.ok(!JSON.stringify(l).includes('private'));
 let a=await (await req('state','GET',undefined,admin)).json();assert.equal(a.earlyReports['d|'+day].reason,'No reason given');assert.equal(a.drivers[0].leavePeriods[0].reason,'Family commitment');
 assert.equal((await req('state','PUT',{version:a.version,data:{...a,earlyReports:{}}},admin)).status,200);
 assert.equal((await req('early','POST',{...early,active:false,note:'Entry corrected'},admin)).status,200);a=await (await req('state','GET',undefined,admin)).json();assert.equal(a.earlyReports['d|'+day].active,false);assert.ok(a.audit.some(e=>e.action==='Early departure corrected'&&e.correctionNote==='Entry corrected'));assert.ok(a.audit.some(e=>e.action==='Early departure reported'));
 assert.equal((await req('leave','POST',{id:'d',kind:'timeoff',leaveId,action:'cancel',reporter:'Manager'},admin)).status,200);
 a=await (await req('state','GET',undefined,admin)).json();assert.equal(schedule(a.drivers[0],tomorrow).code,schedule(d,tomorrow).code);
});
test('submit handler identifies forms even when driver field shadows form.id',async()=>{
 const app=fs.readFileSync(new URL('../public/app.mjs',import.meta.url),'utf8'),handler=app.split('\n').find(s=>s.startsWith("document.addEventListener('submit'"));let fn,form;const calls=[];
 vm.runInNewContext(handler,{document:{addEventListener:(_,f)=>fn=f},FormData:class{constructor(t){assert.equal(t,form)}},role:'admin',saveLeave:async()=>calls.push('timeoff'),leavePayload:()=>({kind:'timeoff'}),saveEarly:async()=>calls.push('early'),earlyPayload:()=>({id:'d'}),leaveFeedback:m=>{throw Error(m)},earlyFeedback:m=>{throw Error(m)},msg:m=>{throw Error(m)}});
 for(const id of ['driverLeaveForm','earlyDepartureForm']){form={id:{value:'d'},getAttribute:()=>id};await fn({target:form,preventDefault(){}})}
 assert.deepEqual(calls,['timeoff','early']);
});
