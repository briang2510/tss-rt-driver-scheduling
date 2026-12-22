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
