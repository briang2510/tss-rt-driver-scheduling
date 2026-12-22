// This handler is called only by the regional router after its same-origin and admin checks.
const reply=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}})
const validHash=s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s)
const validRanges=arr=>Array.isArray(arr)&&arr.every(pair=>Array.isArray(pair)&&pair.length===2&&pair.every(t=>Number.isSafeInteger(t)&&t>0&&t<=253402300799)&&pair[0]<=pair[1])
const maxSize=64*1024*1024
export async function sourceRequest(req,env){
 const {DB:db,AUDIT_FILES:bucket,AUDIT_REGION:region}=env
 if(!bucket||!['swapp','nepa'].includes(region))return reply({error:'Private audit storage is not connected. Use a one-time upload or check the AUDIT_FILES binding.'},503)
 const url=new URL(req.url),sha=url.searchParams.get('sha')
 if(sha!==null&&!validHash(sha))return reply({error:'Invalid source ID'},400)
 const path='rt-audit/'+region+'/'+sha
 await db.prepare(`CREATE TABLE IF NOT EXISTS rt_sources(
 sha TEXT PRIMARY KEY,kind TEXT NOT NULL,filename TEXT NOT NULL,bytes INTEGER NOT NULL,
 first INTEGER NOT NULL,last INTEGER NOT NULL,n INTEGER NOT NULL,
 manager TEXT NOT NULL,importer TEXT NOT NULL,created TEXT NOT NULL,people TEXT NOT NULL,coverage TEXT NOT NULL)`).run()
 if(req.method==='GET'&&!sha){
  const cursor=url.searchParams.get('after')||''
  const rows=(await db.prepare('SELECT sha,kind,filename,bytes,first,last,n,importer,created,people FROM rt_sources WHERE sha>? ORDER BY sha LIMIT 200').bind(cursor).all()).results
  return reply({rows:rows.map(r=>({...r,people:JSON.parse(r.people)})),next:rows.length===200?rows.at(-1).sha:null})
 }
 if(!sha)return reply({error:'Choose a file'},400)
 const existing=await db.prepare('SELECT filename,kind,bytes FROM rt_sources WHERE sha=?').bind(sha).first()
 if(req.method==='GET'){
  if(!existing)return reply({error:'Saved source not found'},404)
  if(url.searchParams.has('index')){
   const row=await db.prepare('SELECT coverage FROM rt_sources WHERE sha=?').bind(sha).first()
   return new Response(row.coverage,{headers:{'Content-Type':'application/json','Cache-Control':'private, no-store'}})
  }
  const object=await bucket.get(path)
  if(!object||object.size!==existing.bytes)return reply({error:'Original unavailable. Audit stopped. Verify the source in R2.'},409)
  return new Response(object.body,{headers:{'Content-Type':'application/octet-stream','Content-Disposition':'attachment','X-Content-Type-Options':'nosniff','Cache-Control':'private, no-store'}})
 }
 if(!['PUT','POST'].includes(req.method))return reply({error:'Unsupported method'},405)
 await db.prepare('CREATE TABLE IF NOT EXISTS rt_auditors (id TEXT PRIMARY KEY,name TEXT NOT NULL,title TEXT NOT NULL,created TEXT NOT NULL,retired TEXT)').run()
 const manager=url.searchParams.get('manager')||''
 const m=await db.prepare('SELECT id,name,title FROM rt_auditors WHERE id=? AND retired IS NULL').bind(manager).first()
 if(!m)return reply({error:'Choose an active management reviewer before saving files.'},403)
 if(existing)return reply({duplicate:true,filename:existing.filename})
 if(req.method==='PUT'){
  const size=Number(req.headers.get('Content-Length'))
  if(!req.body||!Number.isSafeInteger(size)||size<1||size>maxSize)return reply({error:'Use a nonempty file up to 64 MiB. Split larger exports by month.'},413)
  // R2 verifies the digest before storing. A retry can finish indexing an interrupted upload.
  const obj=await bucket.put(path,req.body,{sha256:sha,onlyIf:{etagDoesNotMatch:'*'},httpMetadata:{contentType:'application/octet-stream'}})
  if(!obj&&!(await bucket.head(path)))return reply({error:'Unable to confirm storage. Retry this upload.'},503)
  return reply({stored:true})
 }
 const limit=1500000
 if(Number(req.headers.get('Content-Length'))>limit)return reply({error:'Index too large. Split the export by date.'},413)
 let body
 try{body=await req.json()}catch{return reply({error:'Invalid index'},400)}
 const {kind,filename,bytes,n,coverage}=body||{}
 if(!['eld','trip'].includes(kind)||typeof filename!=='string'||!/^([^\\/\x00-\x1F]){1,245}\.(csv|xlsx)$/i.test(filename)||!Number.isSafeInteger(n)||n<1||!Array.isArray(coverage)||!coverage.length)return reply({error:'Invalid file metadata or no records.'},400)
 let first=Infinity,last=0
 for(const row of coverage){
  if(typeof row?.name!=='string'||row.name.length>250||!validRanges(row.spans)||!row.spans.length||!validRanges(row.active))return reply({error:'Invalid time coverage'},400)
  for(const [a,b] of row.spans){first=Math.min(first,a);last=Math.max(last,b)}
 }
 const index=JSON.stringify(coverage)
 if(new TextEncoder().encode(index).length>limit)return reply({error:'Index too large. Split this export by date.'},413)
 const people=JSON.stringify([...new Set(coverage.map(x=>x.name))])
 if(people.length>64000)return reply({error:'Too many names. Split this export by driver group.'},413)
 const obj=await bucket.head(path)
 if(!obj||obj.size!==bytes)return reply({error:'Original file not verified. Retry this upload.'},409)
 const result=await db.prepare('INSERT OR IGNORE INTO rt_sources (sha,kind,filename,bytes,first,last,n,manager,importer,created,people,coverage) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
 .bind(sha,kind,filename,bytes,first,last,n,m.id,m.name+' • '+m.title,new Date().toISOString(),people,index).run()
 return reply({duplicate:!result.meta.changes,filename})
}

// Keep the source references on a filed record consistent with this region's catalog.
// One-time uploads have no server copy and retain only their submitted manifest.
export async function verifyManifest(db,sources){
 if(!Array.isArray(sources)||sources.some(s=>!s||typeof s!=='object'))return false
 const saved=sources.filter(s=>s.library)
 if(!saved.length)return true
 if(saved.some(s=>!validHash(s.sha256)))return false
 const ids=saved.map(s=>s.sha256)
 if(new Set(ids).size!==ids.length)return false
 const rows=(await db.prepare('SELECT sha,kind,filename,bytes,importer,created FROM rt_sources WHERE sha IN (SELECT value FROM json_each(?))').bind(JSON.stringify(ids)).all()).results
 const indexed=new Map(rows.map(r=>[r.sha,r]))
 return saved.every(s=>{
  const r=indexed.get(s.sha256)
  return r&&r.kind===s.kind&&r.filename===s.file&&r.bytes===s.bytes&&r.importer===s.importer&&r.created===s.imported
 })
}
