import test from 'node:test'
import assert from 'node:assert/strict'
import {read,audit} from '../public/shop-audit.mjs'
const file=(s,k)=>read(new File([s],k+'.csv'),k)
const logs=await file(`Entry Type,Driver,Date,Start Time,End Time,Status,Vehicles
Overview,"Example, Alex","Nov 10, 2026",-,-,-,100
Status Change,-,-,4:00:00 PM EST,12:00:00 AM EST,ON DUTY,-
Overview,"Example, Alex","Nov 11, 2026",-,-,-,100
Status Change,-,-,12:00:00 AM EST,3:00:00 AM EST,DRIVING,-
Status Change,-,-,3:00:00 AM EST,3:02:00 AM EST,OFF DUTY,-
Status Change,-,-,3:02:00 AM EST,5:00:00 AM EST,ON DUTY,-
Status Change,-,-,5:00:00 AM EST,9:00:00 AM EST,OFF DUTY,-`,'eld')
const trips=await file(`Driver,Asset,Start Time,End time,End Location
Alex Example,Vehicle-100,"Nov 10, 2026 6:00 PM","Nov 10, 2026 8:00 PM",Yard
Alex Example,Vehicle-100,"Nov 11, 2026 1:00 AM","Nov 11, 2026 3:00 AM",Yard`,'trip')
const run=(t=trips,l=logs)=>audit(l,t,{drivers:[]},'Yard').out[0]
test('night shift and final return include intervening break only in elapsed time',()=>{
 const r=run()
 assert.equal(r.workDay,'2026-11-10')
 assert.equal(r.shift,'N')
 assert.equal(r.span,13*3600)
 assert.equal(r.after,7200)
 assert.equal(r.on,7080)
 assert.match(r.flags.join(),/Left again/)
 assert.match(r.flags.join(),/Back on duty/)
})
test('missing, wrong shop, wrong truck, later departure or incomplete log cannot create a matched interval',()=>{
 for(const t of [[],[{...trips[1],vehicle:'99'}],[...trips,{...trips[1],start:trips[1].end+100,end:trips[1].end+800,loc:'Plant'}]])assert.equal(run(t).after,null)
 assert.equal(run(trips,logs.slice(0,-1)).span,null)
})
test('zero counts and duplicate rows do not double totals',()=>{
 const t={...trips[1],end:logs.at(-1).start}
 assert.equal(run([t,t],[...logs,...logs]).after,0)
})
test('fall clock change uses actual elapsed time',async()=>{
 const [r]=await file('Driver,Date,Status,Start Time,End Time,Duration\nExample,11/1/2026,OFF DUTY,12:00:00 AM EDT,12:00:00 AM EST,25:00:00','eld')
 assert.equal(r.end-r.start,90000)
})

import {inspectShift,unionSeconds} from '../public/shop-audit.mjs'
test('union does not double count nested, touching or overlapping windows',()=>{
 assert.equal(unionSeconds([[4,10],[2,8],[5,6],[10,13],[15,17]]),13)
})
test('no matching trips are a coverage gap with separate On Duty hours',()=>{
 const x=inspectShift(run([]))
 assert.equal(x.noTrip,8*3600+7080)
 assert.equal(x.review,null)
 assert.equal(x.open,null)
 assert.equal(x.items[0].kind,'Record reconciliation')
})
test('review includes first and last gaps, excludes rest and a conflicting intermediate gap',()=>{
 const r=run(),x=inspectShift(r)
 assert.equal(x.review,7200+7080)
 assert.equal(x.items.find(i=>i.kind==='Between trips').count,false)
 const id=x.items.find(i=>i.kind==='Shop return').id
 const marks=new Map([[id,{status:'Work verified',note:''}]])
 assert.equal(inspectShift(r,{},marks).open,x.review)
 marks.get(id).note='Dispatch confirmed inspection'
 assert.equal(inspectShift(r,{},marks).open,7200)
 assert.equal(inspectShift(r,{},marks).review,x.review)
})
test('changing a location classification never changes the underlying event',()=>{
 const r=run(),a=r.evidence.filter(t=>!t.status)
 a[0].loc=a[1].from='Loading site'
 const x=r.evidence.find(t=>t.status==='DRIVING')
 x.status='ON DUTY'
 const cfg={gap:400,location:30,sites:'Loading site'}
 const gap=c=>inspectShift(r,c).items.find(i=>i.kind==='Between trips')
 assert.equal(gap(cfg).flag,false)
 assert.equal(gap({...cfg,watch:'Loading site'}).flag,true)
 assert.equal(gap({...cfg,watch:'Loading site'}).seconds,18000)
 assert.equal(a[0].loc,'Loading site')
})
test('conflicting truck, gaps and missing final status cannot inflate review hours',()=>{
 assert.equal(inspectShift(run([{...trips[1],vehicle:'999'}])).review,null)
 assert.equal(inspectShift(run(trips,logs.slice(0,-1))).review,null)
 const copy=structuredClone(logs);copy[1].start+=80
 assert.equal(inspectShift(run(trips,copy)).review,null)
})
test('short returns to duty and trip overlap with rest are described but never counted as work',()=>{
 const r=run([trips[0],{...trips[1],end:trips[1].end+90}])
 const check=inspectShift(r)
 for(const kind of ['Trip during rest','Brief Off Duty interval']){
  const item=check.items.find(x=>x.kind===kind)
  assert.equal(item.count,false)
  assert.equal(item.seconds,0)
 }
})
test('unassigned use during a gap excludes the truck from matched review seconds',()=>{
 const x=run([...trips,{...trips[0],name:'unassigned',start:trips[0].end+10,end:trips[0].end+600}])
 assert.equal(x.after,null)
 assert.equal(inspectShift(x).review,null)
})

import {reconcile} from '../public/shop-audit.mjs'
const d={id:'a',first:'Alex',last:'Example',shift:'N',anchor:'2026-11-10',start:'2026-10-01',rotation:'6/1',reset:0,truck:'100'}
const args={mode:'one',driver:'a',from:'2026-11-01',to:'2026-11-11'}
const compare=(driver=d,opts=args,state={})=>reconcile({drivers:[driver],overrides:{},...state},logs,trips,[run()],opts)
test('anchor, shift filter and missing day never auto-classify an absence',()=>{
 const r=compare()
 assert.equal(r.coverage[0].days,2)
 assert.equal(r.coverage[0].first,d.anchor)
 assert.equal(r.exceptions.length,1)
 assert.equal(r.exceptions[0].date,'2026-11-11')
 assert.equal(r.exceptions[0].decision,undefined)
 assert.ok(r.exceptions[0].options.includes('Unapproved off'))
 assert.equal(compare(d,{...args,mode:'D'}).names.length,0)
})
test('approved time off, leave, effective reset, termination and holiday suppress absent-day prompts',()=>{
 for(const kind of ['timeoff','leave'])assert.equal(compare({...d,leavePeriods:[{kind,from:'2026-11-11'}]}).exceptions.length,0)
 assert.equal(compare({...d,terminated:'2026-11-11'}).exceptions.length,0)
 assert.equal(compare({...d,rotationHistory:[{from:'2026-11-11',reset:3}]}).exceptions.length,0)
 assert.equal(compare(d,args,{overrides:{'a|2026-11-11':{code:'H'}}}).exceptions.length,0)
})
test('activity on leave requires reconciliation without disclosing leave reasons',()=>{
 const r=compare({...d,leavePeriods:[{kind:'leave',from:'2026-11-10',reason:'private'}]})
 assert.equal(r.exceptions.length,1)
 assert.ok(!r.exceptions[0].options.includes('Unapproved off'))
 assert.ok(!JSON.stringify(r).includes('private'))
})
test('off-only coverage with an empty trip export still includes expected roster days',async()=>{
 const empty=await file('Driver,Asset,Start Time,End time,End Location\n','trip')
 const r=reconcile({drivers:[d]},[],empty,[],args)
 assert.equal(r.exceptions.length,2)
 assert.equal(r.out.length,0)
})

test('call-offs and no-shows use active attendance records even with time-off conflicts',()=>{
 for(const reason of ['Called off','No call / no show']){
  const state={absences:{'a|2026-11-11':{active:true,reason,note:'confidential'}}}
  const r=compare({...d,leavePeriods:[{kind:'timeoff',from:'2026-11-11'}]},args,state)
  assert.equal(r.exceptions[0].attendanceType,reason)
  assert.match(r.exceptions[0].source,/Approved time off/)
  assert.doesNotMatch(JSON.stringify(r),/confidential/)
  state.absences['a|2026-11-11'].active=false
  assert.equal(compare(d,args,state).exceptions[0].attendanceType,'Incomplete records')
 }
})
test('ELD off-duty coverage is a possible missed day, never a recorded call-off',()=>{
 const a=Date.parse('2026-11-11T22:00:00Z')/1000
 const result=reconcile({drivers:[d]},[{name:'alex example',start:a,end:a+43200,status:'OFF DUTY',src:'source'}],[],[],{...args,from:'2026-11-11'})
 assert.equal(result.exceptions[0].attendanceType,'Possible missed shift')
 assert.equal(result.exceptions[0].decision,undefined)
})
