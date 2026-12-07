import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {overview} from '../public/overview.mjs';
import {codes,weekdays} from '../public/schedule.mjs';
const src=fs.readFileSync(new URL('../public/overall.mjs',import.meta.url),'utf8');
const fn=src.slice(src.indexOf('function fleetBlock('),src.indexOf("app.addEventListener('click'"));
test('overall calendar shows off rotation for selected region scope and shift counts on selected day',()=>{
 const date='2026-12-07';const make=(id,last,shift,anchor)=>({id,last,first:'Test',shift,truck:id,rotation:'21/7',anchor,start:'2026-01-01',reset:3});
 const states=[{drivers:[make('1','Alpha','D','2026-11-16'),make('2','Zulu','N','2026-11-16'),make('3','Working','D','2026-12-01')],overrides:{}},{drivers:[make('4','Bravo','N','2026-11-16')],overrides:{}}];
 const render=mode=>{const data=overview(states,'2026-12',date);const app={};const selected=()=>data.regions.filter(r=>mode==='both'||r.id===mode);const days=()=>selected().map(r=>({...r.days.find(x=>x.day===date),region:r.id}));vm.runInNewContext(fn+'\nrender()', {app,document:{getElementById:()=>({})},data,date,mode,selected,days,stat:(l,v)=>`<div>${l}: ${v}</div>`,codes,weekdays,cats:['D','N','R','F','O','H','P','T','A'],E:x=>String(x??'')});return app.innerHTML};
 const cell=html=>html.match(/<button data-day="2026-12-07"[^>]*>.*?<\/button>/)[0];
 const both=render('both');assert.match(cell(both),/class="O">O 3/);assert.match(both,/Day shift off rotation: 1/);assert.match(both,/Night shift off rotation: 1/);assert.match(both,/Off rotation \(2\)/);assert.match(both,/Alpha, Test/);assert.match(both,/Bravo, Test/);
 const swapp=render('SWAPP');assert.match(cell(swapp),/class="O">O 2/);assert.doesNotMatch(swapp,/Bravo, Test/);
 const nepa=render('NEPA');assert.match(cell(nepa),/class="O">O 1/);assert.doesNotMatch(nepa,/Alpha, Test/);
 states[0].overrides['1|'+date]={code:'W'};assert.match(cell(render('both')),/class="O">O 2/);
});
