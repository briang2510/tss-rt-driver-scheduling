// Build the US Letter pages once, then use the same DOM for the viewer and the printer.
// All report markup comes from the escaped audit renderer or its restored snapshot.
const viewerStyle=`
#reportDialog{width:min(1160px,97vw);height:94vh;height:94dvh;max-height:96dvh;max-width:98vw;border:0;border-radius:12px;padding:0;color:#17334a;background:#dce4eb;box-shadow:0 16px 68px #10233550}
#reportDialog[open]{display:flex;flex-direction:column}
#reportDialog::backdrop{background:#081f32ad}
#reportDialog .toolbar{background:white;padding:12px 16px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;border-bottom:1px solid #b4c5d1}
#reportDialog .toolbar strong{font-size:17px}
#reportDialog .toolbar span{flex:1;min-width:9em;overflow-wrap:anywhere}
#reportDialog .tools{display:flex;gap:8px;align-items:center;justify-content:center;flex-wrap:wrap;padding:8px 12px;background:#edf3f7}
#reportDialog .tools label{display:flex;align-items:center}
#reportDialog button,#reportDialog select{padding:7px 10px}
#reportDialog button:disabled{cursor:default}
#viewerMessage:not(:empty){background:#ffefda;padding:10px 14px;color:#842114}
#rtStage{flex:1;overflow:auto;padding:14px;overscroll-behavior:contain}
#rtScale{margin:auto;overflow:hidden;box-shadow:0 3px 13px #28445d36}
#rtScale .rtSheet{transform-origin:top left}
#rtMeasure{position:fixed;left:-12000px;top:0;visibility:hidden;pointer-events:none;height:1px;width:816px;overflow:hidden}
#rtOutput,#paper{display:none}
.rtSheet{box-sizing:border-box;width:8.5in;height:11in;background:white;color:#17334a;padding:29pt 42pt 23pt;display:grid;grid-template-rows:21pt 1fr 19pt;gap:11pt;font:10.3pt/1.35 Arial,Helvetica,sans-serif;text-align:left;overflow-wrap:anywhere;letter-spacing:normal}
.rtHead,.rtFoot{display:flex;gap:10pt;align-items:center;justify-content:space-between}
.rtHead{font-size:10pt;border-bottom:1pt solid #17334a;font-weight:bold}
.rtHead span:last-child{color:#0b6473;font-size:9pt}
.rtFoot{border-top:.6pt solid #8499a9;font-size:8pt}
.rtFoot span:last-child{white-space:nowrap}
.rtBody{min-height:0;min-width:0;display:flow-root}
.rtBody h1{font-size:21pt;line-height:1.12;margin:4pt 0}
.rtBody h3{font-size:12pt;line-height:1.22;margin:11pt 0 4pt}
.rtBody>:first-child{margin-top:0}
.rtBody p{color:inherit;margin:4pt 0 7pt}
.rtBody dl{display:grid;grid-template-columns:95pt 1fr;gap:4pt;margin:12pt 0}
.rtBody dt{font-weight:bold}.rtBody dd{margin:0}
.rtBody .scroll{overflow:visible}
.rtBody table{width:100%;max-width:100%;font-size:8.6pt;line-height:1.25;border-collapse:collapse}
.rtBody th,.rtBody td{padding:4pt;border:.5pt solid #bdcbd6;overflow-wrap:anywhere}
.rtBody th{background:#e5edf2;color:#17334a}
.rtBody .entry{padding:6pt 0;border-top:1px solid #acbdc9;font-size:9pt}
.rtBody small{display:block;font-size:9pt;color:#35495a}
.rtBody .sign p{margin-top:14pt}
.rtBody .exhibit{margin-bottom:9pt}
@media(max-width:610px){#reportDialog{height:98dvh;width:98vw}#reportDialog .toolbar,#reportDialog .tools{gap:5px;padding:8px;font-size:12px}#reportDialog .toolbar span{order:3;flex-basis:100%}#reportDialog .toolbar strong{flex:1;font-size:14px}#rtStage{padding:6px}#reportDialog button,#reportDialog select{padding:7px}}
@media print{
 #reportDialog,#rtMeasure,.ui,#report,#paper{display:none!important}
 #rtOutput{display:block!important}
 .rtSheet{break-after:page;print-color-adjust:exact;-webkit-print-color-adjust:exact}
 .rtSheet:last-child{break-after:auto}
}`

function sheets(stage,area,packet){
 const pages=[]
 const input=document.createElement('template')
 input.innerHTML=packet.html
 const mark=String(packet.id).replace(/[^a-z0-9-]/gi,'').slice(0,12)
 const version=packet.draft?'DRAFT • Not filed':'Rev '+packet.revision+(packet.archived?' • Historical copy':'')
 let body
 function page(){
  const sheet=document.createElement('article')
  sheet.className='rtSheet'
  sheet.innerHTML='<div class="rtHead"><span></span><span>RT DRIVER AUDIT</span></div><div class="rtBody"></div><div class="rtFoot"><span></span><span></span></div>'
  sheet.querySelector('.rtHead span').textContent='TSS / RESOURCE TRANSPORT   |   '+area
  sheet.querySelector('.rtFoot span').textContent='CONFIDENTIAL   |   RT Driver Audit   |   ID '+mark+'   |   '+version
  pages.push(sheet);stage.replaceChildren(sheet);body=sheet.querySelector('.rtBody')
 }
 const fits=()=>body.scrollHeight<=body.clientHeight&&body.scrollWidth<=body.clientWidth
 function advance(){
  const last=body.lastElementChild
  const carry=last?.matches('h1,h3,.exhibit')&&body.childElementCount>1?last:null
  page()
  if(carry)body.append(carry)
 }
 // Exceptional long notes or oversized table cells must remain legible and complete.
 function splitText(text){
  while(text){
   const block=document.createElement('p')
   body.append(block)
   let lo=0,hi=text.length
   while(lo<hi){
    const n=Math.ceil((lo+hi)/2)
    block.textContent=text.slice(0,n)
    if(fits())lo=n
    else hi=n-1
   }
   if(lo===0){
    block.remove()
    if(!body.childElementCount)throw Error('Unable to fit a report line on Letter paper.')
    page();continue
   }
   if(lo<text.length){
    const space=text.lastIndexOf(' ',lo)
    if(space>lo*.75)lo=space+1
   }
   block.textContent=text.slice(0,lo)
   text=text.slice(lo)
   if(text)page()
  }
 }
 function grid(table){
  const rows=Array.from(table.tBodies[0].rows),head=table.tHead
  let current
  function start(){
   const block=document.createElement('div');block.className='scroll'
   const part=table.cloneNode(false)
   if(head)part.append(head.cloneNode(true))
   current=part.createTBody()
   block.append(part);body.append(block)
  }
  for(const tr of rows){
   if(!current)start()
   current.append(tr)
   if(fits())continue
   tr.remove()
   if(!current.rows.length)current.closest('.scroll').remove()
   if(body.childElementCount)advance()
   start();current.append(tr)
   if(!fits()){
    current.closest('.scroll').remove();current=null
    for(const [i,cell] of Array.from(tr.cells).entries()){
     const label=head?.rows[0]?.cells[i]?.textContent
     splitText((label?label+' — ':'')+cell.textContent)
    }
   }
  }
 }
 function place(node){
  if(node.nodeType===3&&!node.textContent.trim())return
  if(node.nodeType===3){
   const span=document.createElement('div');span.textContent=node.textContent;node=span
  }
  if(node.classList.contains('exhibit')&&body.childElementCount)page()
  const table=node.querySelector(':scope > table')
  if(table?.tBodies[0]?.rows.length){grid(table);return}
  body.append(node)
  if(fits())return
  node.remove()
  if(body.childElementCount)advance()
  body.append(node)
  if(fits())return
  node.remove()
  if(node.children.length&&node.matches('div,dl')){
   for(const child of [...node.childNodes])place(child)
  }else splitText(node.textContent)
 }
 try{
  page()
  for(const node of [...input.content.childNodes])place(node)
  pages.forEach((sheet,i)=>{sheet.querySelector('.rtFoot span:last-child').textContent='Page '+(i+1)+' of '+pages.length})
  return pages
 }finally{stage.replaceChildren()}
}

export function reportViewer(root,host,area){
 const box=document.createElement('div')
 box.innerHTML=`<style>${viewerStyle}</style>
 <dialog id="reportDialog" aria-labelledby="viewerTitle">
  <div class="toolbar"><strong id="viewerTitle">Report preview</strong><span id="viewerInfo"></span><button id="viewerPrint">Print / Save PDF</button><button id="closeViewer" class="alt" autofocus>Close preview</button></div>
  <div class="tools"><button id="pageBack" class="alt">Previous</button><label>Page <select id="viewPage"></select> <span id="pageCount"></span></label><button id="pageNext" class="alt">Next</button>
   <label>Zoom <select id="viewZoom"><option value="fit">Fit page</option><option value="width">Fit width</option><option value="1">100%</option><option value="1.25">125%</option><option value="1.5">150%</option></select></label></div>
  <div id="viewerMessage" role="alert"></div><div id="rtStage" tabindex="0"><div id="rtScale"></div></div>
 </dialog><div id="rtMeasure" aria-hidden="true"></div><div id="rtOutput"></div>`
 root.append(box)
 const $=id=>root.getElementById(id),dialog=$('reportDialog'),stage=$('rtStage'),scale=$('rtScale'),output=$('rtOutput')
 const printStyle=document.createElement('style')
 printStyle.textContent='@media print{body>header,body>footer,body>nav,#message,.tabs{display:none!important}html,body,main,#app,#shopAudit{padding:0!important;margin:0!important;max-width:none!important;background:white!important}@page{size:letter portrait;margin:0}}'
 host.append(printStyle)
 let pages=[],current=0,source=null
 function size(){
  if(!dialog.open||!scale.firstElementChild)return
  const zoom=$('viewZoom').value
  const width=(stage.clientWidth-32)/816,height=(stage.clientHeight-32)/1056
  const ratio=zoom==='fit'?Math.min(width,height,1):zoom==='width'?width:Number(zoom)
  const factor=Math.max(.12,ratio)
  scale.style.width=Math.ceil(816*factor)+'px';scale.style.height=Math.ceil(1056*factor)+'px'
  scale.firstElementChild.style.transform='scale('+factor+')'
 }
 function show(n){
  if(n<0||n>=pages.length)return
  current=n
  $('viewPage').value=String(n)
  $('pageBack').disabled=!n;$('pageNext').disabled=n===pages.length-1
  scale.replaceChildren(pages[n]);size()
  stage.scrollTo(0,0)
 }
 const observer=new ResizeObserver(size)
 dialog.onclose=()=>{observer.disconnect();scale.replaceChildren();source=null;pages=[]}
 $('closeViewer').onclick=()=>dialog.close()
 $('viewPage').onchange=()=>show(Number($('viewPage').value))
 $('pageNext').onclick=()=>show(current+1)
 $('pageBack').onclick=()=>show(current-1)
 $('viewZoom').onchange=size
 dialog.onkeydown=e=>{
  if(e.target.tagName==='SELECT')return
  if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();show(current+(e.key==='ArrowLeft'?-1:1))}
 }
 function print(items){
  const copies=items.map(page=>{const p=page.cloneNode(true);p.style.transform='';return p})
  output.replaceChildren(...copies)
  window.addEventListener('afterprint',clear,{once:true})
  try{window.print()}catch(e){clear();throw e}
 }
 function clear(){output.replaceChildren()}
 $('viewerPrint').onclick=async()=>{
  const target=source
  if(!target?.check)return
  $('viewerPrint').disabled=true
  try{
   await target.check()
   if(host.isConnected&&dialog.open&&target===source)print(pages)
  }catch(e){$('viewerMessage').textContent=e.message}finally{$('viewerPrint').disabled=false}
 }
 function open(packet,send=false){
  clear()
  if(!host.isConnected)return
  const result=sheets($('rtMeasure'),area,packet)
  if(send){if(!packet.draft)print(result);return}
  source=packet;pages=result
  $('viewerInfo').textContent=packet.label+' • US Letter'
  $('viewerMessage').textContent=''
  $('viewerPrint').hidden=!!packet.draft
  $('viewPage').replaceChildren(...pages.map((_,i)=>new Option(String(i+1),String(i))))
  $('pageCount').textContent='of '+pages.length
  $('viewZoom').value=window.innerWidth<610?'width':'fit'
  dialog.showModal();observer.observe(stage);show(0)
 }
 return {open,clear}
}
