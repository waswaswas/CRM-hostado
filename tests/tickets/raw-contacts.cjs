// Only synthetic records and an in-memory PostgreSQL database. No external services.
const assert = require('node:assert/strict')
const { randomUUID: id } = require('node:crypto')
const { readFileSync } = require('node:fs')
const { resolve } = require('node:path')
const { test } = require('node:test')
const ts = require('typescript')
const read = file => readFileSync(resolve(__dirname,'../..',file),'utf8')
function load(file, imports = {}) {
  const script = ts.transpileModule(read(file), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText
  const exports = {}
  new Function('require','exports',script)(key => {
    assert(Object.hasOwn(imports,key),key)
    return imports[key]
  },exports)
  return exports
}
const model = load('lib/tickets/model.ts')
const leads = load('lib/tickets/dotbot/leads.ts',{'../model':model})
const { sample, preview, mapping, validBatch, batches } = leads
const source = {filename:'Test.xlsx',sheet:'Leads'}
const rows = preview(sample,0).filter(r=>!r.reason).map(r=>r.lead)
const [a,b,c] = rows
test('17 columns, missing addresses, reordered headers, recurring IDs and malformed input',()=>{
  assert.equal(rows.length,3)
  assert.equal(b.business_email,'')
  assert.equal(a.score,'92.5')
  assert.equal(a.deadline_time_sofia,'14:30')
  assert.equal(preview(sample,0)[3].reason,'Duplicate ID')
  const flipped = {...sample,rows:sample.rows.map(r=>({...r,values:r.values.slice().reverse()}))}
  assert.deepEqual(preview(flipped,0),preview(sample,0))
  assert.match(mapping({values:['lead_id']}).error,/Missing/)
  assert.match(mapping({values:[...leads.columns,'status']}).error,/Repeated/)
  assert.equal(validBatch(source,rows),true)
  assert.equal(validBatch(source,[a,{...a,lead_id:'different-project'}]),true)
  for(const entry of [{...a,business_email:'a@b.test,c@d.test'},{...a,score:'a'},{...a,lead_id:''},
    {...a,deadline_time_sofia:'25:00'},{...a,deadline_date:'2027-02-29'},{...a,notes:42},{...a,unknown:true},null])
    assert.equal(validBatch(source,[entry]),false)
  assert.equal(validBatch(source,[a,a]),false)
  const large = Array.from({length:301}, (_,i)=>({...a,lead_id:'demo-'+i,notes:'Тест'.repeat(1600)}))
  assert(batches(large).every(chunk=>validBatch(source,chunk)))
  assert.equal(batches(large).flat().length,301)
})
test('Outreach defaults to live only in Vercel production and respects explicit overrides',()=>{
  const mod=ts.transpileModule(read('lib/tickets/server.ts'),{
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}
  }).outputText
  function mode(env) {
    const server={}
    new Function('require','exports','process',mod)(()=>({}),server,{env})
    return server.dotbotMode()
  }
  assert.equal(mode({VERCEL_ENV:'production'}),'enabled')
  assert.equal(mode({VERCEL_ENV:'production',GMS_DOTBOT_MODE:'off'}),'off')
  assert.equal(mode({VERCEL_ENV:'preview',NODE_ENV:'production'}),'off')
  assert.equal(mode({NODE_ENV:'development'}),'preview')
  assert.equal(mode({NODE_ENV:'development',GMS_DOTBOT_MODE:'enabled'}),'enabled')
})
test('preview blocks list, import and ticket actions before the database',async()=>{
  let called = false
  const actions = load('app/actions/dotbot.ts',{
    'next/cache':{}, '@/lib/tickets/dotbot/leads':leads,
    '@/lib/tickets/model':model,'@/lib/tickets/server':{TicketError:Error,dotbotMode:()=> 'preview',ticketSession(){called=true}}
  })
  const results=await Promise.all([actions.listLeads(id(),'',0,'all'),actions.saveLeads(id(),source,rows),
    actions.startLead(id(),id(),1,'Hello','Hosting',a.business_email)])
  assert(results.every(x=>!x.ok))
  assert(!called)
})
test('raw outreach, manual qualification, client reuse, suppression, isolation and history',async()=>{
  const {PGlite} = require('@electric-sql/pglite')
  const db = new PGlite()
  const org=id(), other=id(), actor=id(), staff=id()
  const query=async(q,args=[]) => (await db.query(q,args)).rows
  const one=async(q,args) => (await query(q,args))[0]
  const call=async(name,args) => (await one('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as data',args)).data
  const store=(values,o=org)=>call('gms_lead_import',[o,actor,source.filename,source.sheet,JSON.stringify(values)])
  const list=(q='',f='all',o=org)=>call('gms_lead_list',[o,actor,q,0,f])
  const open=(l,email=l.business_email)=>call('gms_lead_start',[org,actor,l.id,l.revision,'Test outreach','Hosting',email])
  const change=(t,revision,cmd,who=actor)=>call('gms_outreach_change',[org,who,t,revision,JSON.stringify({...cmd,outreach:true})])
  const counts=()=>one('select (select count(*) from clients) clients,(select count(*) from tickets) tickets,(select count(*) from emails) emails')
  try {
    await db.exec('create role gms_local superuser login; set role gms_local;')
    for(const f of ['tests/tickets/fixture.sql','supabase/migration_gms_tickets.sql','supabase/migration_dotbot_leads.sql','supabase/migration_outreach_contacts.sql','supabase/migration_outreach_templates.sql','supabase/migration_outreach_signatures.sql','supabase/migration_raw_sources.sql','supabase/migration_raw_bookmarks.sql']) await db.exec(read(f))
    const outsider=id()
    await query('insert into auth.users values($1),($2),($3)',[actor,staff,outsider])
    await db.exec('set role service_role;')
    await query('insert into organizations(id) values($1),($2)',[org,other])
    await query("insert into organization_members values($1,$2,true,'owner'),($1,$3,true,'member')",[org,actor,staff])
    await query("insert into organization_permissions values($1,$2,'tickets',true)",[org,staff])
    await assert.rejects(store(rows,other),/lead_forbidden/)
    await query('insert into organization_members values($1,$2,true,\'owner\')',[other,actor])
    await query('insert into ticket_opt_outs(organization_id,address) values($1,$2)',[org,c.business_email])
    assert.deepEqual(await store(rows),{saved:2,blocked:1})
    assert.deepEqual(await store(rows),{saved:0,blocked:1})
    assert.deepEqual(await store(rows,other),{saved:3,blocked:0})
    assert.equal((await list('','missing')).total,1)
    assert.equal((await list('','all',other)).total,3)
    const raw=(await list('aurora')).rows[0]
    assert.equal(raw.notes,a.notes)
    assert.deepEqual(await counts(),{clients:0,tickets:0,emails:0})
    const update={...a,reported_date_sofia:'2031-02-01',need:'Updated'}
    assert.equal((await store([{...update,business_email:'changed@example.test'}])).saved,0)
    assert.equal((await store([update])).saved,1)
    assert.equal((await store([a])).saved,0)
    await assert.rejects(open(raw),/lead_missing/)
    const lead=(await list('Updated')).rows[0],ticket=await open(lead),address=a.business_email
    // Identical Dotbot IDs and email addresses in different organizations stay independent.
    const foreign = (await list('aurora','all',other)).rows[0]
    assert.notEqual(foreign.id,lead.id)
    assert.equal(foreign.business_email,address)
    await assert.rejects(call('gms_lead_list',[other,staff,'',0,'all']),/lead_forbidden/)
    await assert.rejects(open(foreign),/lead_missing/)
    for (const kind of ['note','promote','send']) {
      const command = JSON.stringify({kind,outreach:true,address,body:'Wrong organization'})
      await assert.rejects(call('gms_outreach_change',[other,actor,ticket,1,command]),/ticket_missing/)
    }
    await assert.rejects(query('update tickets set raw_id=$1 where id=$2',[foreign.id,ticket]),/tickets_lead_fk/)
    assert.equal(await open(lead),ticket)
    assert.equal((await store([{...update,reported_date_sofia:'2032-01-01'}])).saved,0)
    assert.deepEqual(await counts(),{clients:0,tickets:1,emails:0})
    const key=id(),send={kind:'send',subject:'Synthetic',body:'Test',address,key,sender:'test@example.test',html:'Test'}
    await assert.rejects(change(ticket,1,send,staff),/ticket_forbidden/)
    await assert.rejects(change(ticket,1,{...send,address:'wrong@example.test'}),/ticket_recipient/)
    await change(ticket,1,send)
    const promote={kind:'promote',address}
    await assert.rejects(change(ticket,2,promote),/ticket_pending/)
    await assert.rejects(call('gms_outreach_finish',[other,ticket,key,true,'wrong-org']),/ticket_pending/)
    await call('gms_outreach_finish',[org,ticket,key,true,'local-simulation'])
    await change(ticket,3,{kind:'incoming',body:'Interested'})
    await change(ticket,4,{kind:'remind',title:'Review',due:'2099-01-01T10:00:00Z'})
    await assert.rejects(change(ticket,5,promote,staff),/ticket_forbidden/)
    assert.deepEqual(await counts(),{clients:0,tickets:1,emails:1})
    assert.equal((await one('select client_id from emails')).client_id,null)
    await change(ticket,5,promote)
    await assert.rejects(change(ticket,5,promote),/ticket_changed/)
    const person=await one('select * from clients')
    assert.equal(person.client_type,'presales')
    assert.equal(person.email,address)
    for (const table of ['tickets','emails','interactions','reminders'])
      assert.equal((await one('select client_id from '+table)).client_id,person.id,table)
    assert.equal((await one("select body from ticket_events where kind='incoming'")).body,'Interested')
    assert.equal((await list('','clients')).total,1)
    assert.equal((await list()).total,1)
    const missing=(await list('nova')).rows[0]
    await assert.rejects(open(missing,''),/ticket_recipient/)
    await assert.rejects(open(missing,address),/lead_in_clients/)
    const known='existing@example.test'
    await query("insert into clients(organization_id,owner_id,name,email,client_type,status) values($1,$2,'Existing',$3,'customer','active')",[org,actor,known])
    await assert.rejects(open(missing,known),/lead_in_clients/)
    await store([{...a,lead_id:'duplicate-client',business_email:known}])
    const duplicate=(await list(known)).rows[0]
    assert.equal(duplicate.known,true)
    assert.equal((await list(known,'eligible')).total,0)
    await assert.rejects(open(duplicate),/lead_in_clients/)
    const manage=(row,cmd,who=actor,o=org)=>call('gms_raw_manage',[o,who,row.id,row.revision,JSON.stringify(cmd)])
    await manage(duplicate,{kind:'promote',email:known})
    assert.equal((await one('select client_type from clients where email=$1',[known])).client_type,'customer')
    const email='raw@example.test'
    const manual=await change(null,null,{kind:'create',assigned:staff,email,subject:'Test',service:'Hosting'},staff)
    assert.equal((await one('select client_id from tickets where id=$1',[manual])).client_id,null)
    await change(manual,1,{kind:'block',address:email})
    await assert.rejects(change(manual,2,{...send,key:id(),address:email}),/ticket_blocked/)
    await assert.rejects(change(manual,2,{kind:'promote',address:email}),/ticket_blocked/)
    assert.deepEqual(await counts(),{clients:2,tickets:2,emails:1})
    // Exercise the real Next server actions and mail reservation, replacing only
    // authentication, SMTP transport, cache invalidation and PostgREST transport.
    const rpc=async(name,args)=>{
      assert.match(name,/^gms_(ticket_allowed|raw_manage|raw_bookmark|raw_assign|raw_contacts_page|outreach_(change|finish)|lead_(list|start|import))$/)
      const keys=Object.keys(args)
      const sql='select public.'+name+'('+keys.map((k,i)=>k+' => $'+(i+1)).join(',')+') as data'
      try { return await one(sql,keys.map(k=>['p_rows','p_cmd'].includes(k)?JSON.stringify(args[k]):args[k])) }
      catch(error) { return {error} }
    }
    const server=load('lib/tickets/server.ts',{
      'server-only':{},'@/lib/supabase/admin':{createAdminClient:()=>({rpc})},
      '@/lib/supabase/server':{createClient:async()=>({auth:{getUser:async()=>({data:{user:{id:actor}}})}})},
      '@/app/actions/organizations':{getCurrentOrganizationId:async()=>org},'./model':model
    })
    const shared={'next/cache':{revalidatePath(){}},'@/lib/tickets/server':{...server,dotbotMode:()=> 'enabled'},'@/lib/tickets/model':model}
    const actions=load('app/actions/dotbot.ts',{...shared,'@/lib/tickets/dotbot/leads':leads})
    const recipients=[]
    const {updateTicket}=load('app/actions/tickets.ts',{...shared,
      '@/lib/tickets/send':load('lib/tickets/send.ts',{'./model':model,'./signature':load('lib/tickets/signature.ts',{'./model':model,htmlparser2:require('htmlparser2')})}),
      '@/lib/organization-mail':{getOrganizationEmailConfigForSendingById:async()=>({config:{from:{name:'Demo',email:'demo@local.example'}}})},
      '@/lib/email-provider':{sendEmail:async msg=>{recipients.push(msg.to);return {success:true,messageId:'mock'}}}
    })
    const synthetic={...a,business_email:'demo@test.example',lead_id:'test-api'}
    // The owner belongs to both organizations, but only one is selected in GMS.
    assert.equal((await actions.listLeads(other,'',0,'all')).ok,false)
    assert.equal((await actions.startLead(org,foreign.id,foreign.revision,'Demo','SEO',address)).ok,false)
    const foreignTicket=await call('gms_lead_start',[other,actor,foreign.id,foreign.revision,'Test','SEO',address])
    const promoteForeign={org,ticket:foreignTicket,revision:1,command:{kind:'promote',address}}
    assert.equal((await updateTicket(promoteForeign)).ok,false)
    assert.equal((await updateTicket({...promoteForeign,org:other})).ok,false)
    assert.equal((await updateTicket({...promoteForeign,command:{...send,key:id()}})).ok,false)
    assert.deepEqual(recipients,[])
    assert.equal((await list('','clients',other)).total,0)
    assert.equal((await list('','open',other)).total,1)
    assert.equal((await actions.saveLeads(other,source,[synthetic])).ok,false)
    assert.equal((await actions.saveLeads(org,source,[synthetic])).saved,1)
    const listed=await actions.listLeads(org,synthetic.lead_id,0,'email')
    assert.equal(listed.total,1)
    const created=await actions.startLead(org,listed.rows[0].id,listed.rows[0].revision,'Demo','SEO',synthetic.business_email)
    assert.equal(created.ok,true)
    assert.equal((await updateTicket({org,ticket:created.ticket,revision:1,command:{...send,key:id(),address:synthetic.business_email}})).ok,true)
    assert.deepEqual(recipients,[synthetic.business_email])
    assert.equal((await counts()).clients,2)
    assert.equal((await updateTicket({org,ticket:created.ticket,revision:3,command:{kind:'promote',address:synthetic.business_email}})).ok,true)
    assert.equal((await counts()).clients,3)
    assert.equal((await actions.listLeads(org,synthetic.lead_id,0,'clients')).total,1)
    // Only saved raw contacts can start a new conversation.
    const start={kind:'create',assigned:actor,subject:'Test',service:'SEO'}
    for(const cmd of [{...start,clientId:person.id},{...start,email:'new@example.test'}])
      assert.equal((await updateTicket({org,command:cmd})).ok,false)
    const manualEntry={kind:'add',name:'Demo',company:'Project',email:'direct@example.test',phone:'123',website:'',need:'Test',notes:''}
    assert.equal((await actions.manageRaw(other,null,null,manualEntry)).ok,false)
    // Source is an exact, org-scoped filter before pagination, independent of free text.
    const group=Array.from({length:27},(_,i)=>({...b,lead_id:'group-'+i,source_platform:'Freelance.bg',company_or_project:'group-'+i}))
    const exact={...a,lead_id:'exact-source',source_platform:'Freelancer',need:'Freelance.bg',business_email:'exact@demo.example'}
    assert.equal((await store([...group,exact])).saved,28)
    await store([{...b,lead_id:'unrelated',source_platform:'Foreign only'}],other)
    const queryPage=(page,source='Freelance.bg',query='',filter='all')=>actions.listLeads(org,query,page,filter,source)
    const p0=await queryPage(0),p1=await queryPage(1)
    assert.equal(p0.total,27)
    assert.equal(p0.rows.length,25)
    assert.equal(p1.rows.length,2)
    assert.equal(new Set([...p0.rows,...p1.rows].map(r=>r.id)).size,27)
    assert.ok(p0.sources.includes('Freelancer') && !p0.sources.includes('Foreign only'))
    assert.equal((await queryPage(0,'Freelance.bg','group-26','missing')).total,1)
    assert.equal((await queryPage(0,'Freelance.bg','','email')).total,0)
    assert.equal((await queryPage(0,'Freelancer','exact-source','email')).total,1)
    assert.equal((await queryPage(0,'x'.repeat(161))).ok,false)
    await assert.rejects(call('gms_raw_contacts_page',[other,staff,'',0,'all','']),/lead_forbidden/)
    // One team bookmark, independent of the source file, visible to permitted colleagues only.
    const marked=p1.rows[0]
    const bookmark=(value)=>actions.manageRaw(org,marked.id,marked.revision,{kind:'bookmark',value})
    const teamMarks=()=>call('gms_raw_contacts_page',[org,staff,'',0,'bookmarked','Freelance.bg'])
    assert.equal(marked.bookmarked,false)
    assert.equal((await bookmark('true')).ok,false)
    assert.equal((await bookmark(true)).ok,true)
    assert.equal((await bookmark(true)).ok,true)
    assert.deepEqual((await teamMarks()).rows.map(r=>r.id),[marked.id])
    assert.equal((await queryPage(0,'Freelance.bg',marked.lead_id,'bookmarked')).rows[0].bookmarked,true)
    assert.equal((await queryPage(0,'Freelancer','','bookmarked')).total,0)
    await assert.rejects(call('gms_raw_bookmark',[other,staff,marked.id,marked.revision,false]),/lead_forbidden/)
    await assert.rejects(call('gms_raw_bookmark',[other,actor,marked.id,marked.revision,false]),/lead_missing/)
    await assert.rejects(call('gms_raw_bookmark',[org,actor,marked.id,marked.revision+1,false]),/lead_missing/)
    await query("insert into organization_members values($1,$2,true,'member')",[org,outsider])
    await assert.rejects(call('gms_raw_contacts_page',[org,outsider,'',0,'bookmarked','']),/lead_forbidden/)
    await assert.rejects(call('gms_raw_bookmark',[org,outsider,marked.id,marked.revision,false]),/lead_forbidden/)
    await call('gms_raw_bookmark',[org,staff,marked.id,marked.revision,false])
    assert.equal((await queryPage(0,'Freelance.bg','','bookmarked')).total,0)
    assert.deepEqual((await queryPage(1)).rows,p1.rows)
    // Before a ticket exists, assignment belongs to the raw contact. Afterwards the ticket is authoritative.
    const testAddress='assign-team@example.test'
    const teamEntry=await actions.manageRaw(org,null,null,{...manualEntry,email:testAddress,name:'Team example'})
    const assignment=async()=> (await queryPage(0,'Manual',testAddress)).rows[0]
    const assignTo=(row,assigned)=>actions.manageRaw(org,row.id,row.revision,{
      kind:'assign',assigned,ticket:row.ticket_id,version:row.ticket_version
    })
    const unassigned=await assignment()
    assert.equal(unassigned.id,teamEntry.id)
    assert.equal(unassigned.assigned_to,null)
    assert.equal((await assignTo(unassigned,outsider)).ok,false)
    assert.equal((await assignTo(unassigned,actor)).ok,true)
    assert.equal((await assignTo(unassigned,staff)).ok,false)
    assert.equal((await assignTo(await assignment(),null)).ok,true)
    assert.equal((await assignTo(await assignment(),staff)).ok,true)
    const assigned=await assignment()
    assert.equal(assigned.assigned_to,staff)
    const teamTicket=await open(assigned)
    assert.equal(await open(assigned),teamTicket)
    const linked=await assignment()
    assert.equal(linked.assigned_to,staff)
    assert.equal(linked.ticket_id,teamTicket)
    assert.equal((await assignTo({...linked,ticket_id:foreignTicket},actor)).ok,false)
    assert.equal((await assignTo(linked,actor)).ok,true)
    assert.equal((await assignTo(linked,staff)).ok,false)
    assert.equal((await assignment()).assigned_to,actor)
    assert.equal((await one("select count(*) n from ticket_events where ticket_id=$1 and kind='assign'",[teamTicket])).n,1)
    await query("update tickets set status='closed',outcome='Other' where id=$1",[teamTicket])
    const closedTeam=await assignment()
    assert.equal(closedTeam.ticket_closed,true)
    assert.equal((await assignTo(closedTeam,staff)).ok,false)
    assert.equal(await open(closedTeam),teamTicket)
    assert.equal((await one('select count(*) n from tickets where organization_id=$1 and raw_id=$2',[org,assigned.id])).n,1)
    const entry=await actions.manageRaw(org,null,null,manualEntry)
    assert.equal(entry.ok,true)
    assert.equal((await actions.manageRaw(org,null,null,manualEntry)).ok,false)
    assert.ok((await queryPage(0,'Manual',manualEntry.email)).rows.some(r=>r.id===entry.id))
    const edit={...manualEntry,kind:'edit',name:'Updated entry'}
    const direct={kind:'promote',email:manualEntry.email}
    const first={id:entry.id,revision:1}
    await assert.rejects(manage(first,direct,staff),/ticket_forbidden/)
    for(const cmd of [edit,{kind:'delete'},{kind:'restore'},direct])
      await assert.rejects(manage(first,cmd,actor,other),/lead_missing/)
    assert.equal((await actions.manageRaw(org,entry.id,1,edit)).ok,true)
    assert.equal((await actions.manageRaw(org,entry.id,1,{kind:'delete'})).ok,false)
    assert.equal((await actions.manageRaw(org,entry.id,2,{kind:'delete'})).ok,true)
    assert.equal((await list(manualEntry.email)).total,0)
    const removed=(await list(manualEntry.email,'deleted')).rows[0]
    await assert.rejects(open(removed),/lead_missing/)
    await assert.rejects(manage(removed,direct),/lead_missing/)
    assert.equal((await actions.manageRaw(org,entry.id,3,{kind:'restore'})).ok,true)
    const active=(await list('Updated entry','eligible')).rows[0]
    const before=await counts()
    const result=await actions.manageRaw(org,active.id,active.revision,direct)
    assert.equal(result.ok,true)
    assert.equal((await actions.manageRaw(org,active.id,active.revision,direct)).ok,false)
    assert.deepEqual(await counts(),{...before,clients:before.clients+1})
    assert.equal((await list(manualEntry.email,'clients')).rows[0].client_id,result.id)
    assert.equal((await list(manualEntry.email,'all')).total,0)
    assert.equal((await one('select client_type from clients where id=$1',[result.id])).client_type,'presales')
    assert.deepEqual(recipients,[synthetic.business_email])
    // A soft-deleted client and its old raw conversion must not block a fresh conversation.
    await query('update clients set is_deleted=true where id=$1',[result.id])
    const fresh=await actions.manageRaw(org,null,null,manualEntry)
    assert.equal(fresh.ok,true)
    const lang={kind:'language',language:'INT'}
    assert.equal((await actions.manageRaw(org,fresh.id,1,{...lang,language:'EN'})).ok,false)
    await assert.rejects(manage({id:fresh.id,revision:1},lang,actor,other),/lead_missing/)
    assert.equal((await actions.manageRaw(org,fresh.id,1,lang)).ok,true)
    assert.equal((await actions.manageRaw(org,fresh.id,1,{...lang,language:'BG'})).ok,false)
    const eligible=(await list(manualEntry.email,'eligible')).rows[0]
    assert.equal(eligible.outreach_language,'INT')
    const newTicket=await open(eligible)
    await change(newTicket,1,{kind:'promote',address:manualEntry.email})
    const converted=await one('select client_id from tickets where id=$1',[newTicket])
    assert.notEqual(converted.client_id,result.id)
    assert.equal((await one('select is_deleted from clients where id=$1',[result.id])).is_deleted,true)
    assert.equal((await actions.manageRaw(org,null,null,manualEntry)).ok,false)
    await query('update clients set is_deleted=true where id=$1',[converted.client_id])
    const again=await actions.manageRaw(org,null,null,manualEntry)
    assert.equal(again.ok,true)
    assert.equal((await actions.manageRaw(org,again.id,1,direct)).ok,true)
    for (let slot=1;slot<=5;slot++) await query("insert into outreach_templates(organization_id,owner_id,slot,language,name,subject,body) values($1,$2,$3,'BG',$4,'Hello','Text')",[org,actor,slot,'Name '+slot])
    await assert.rejects(query("insert into outreach_templates(organization_id,owner_id,slot,language,name,subject,body) values($1,$2,6,'INT','Extra','Hi','Text')",[org,actor]),/check constraint/)
    await query("insert into outreach_templates(organization_id,owner_id,slot,language,name,subject,body) values($1,$2,1,'INT','Name 1','Hi','Text'),($3,$4,1,'INT','Name 1','Hi','Text')",[org,staff,other,actor])
    await db.exec('set role authenticated;')
    await assert.rejects(query('select * from outreach_templates'),/permission denied/)
    await assert.rejects(manage(first,direct),/permission denied/)
    await assert.rejects(query('select * from ticket_leads'),/permission denied/)
    await assert.rejects(list(),/permission denied/)
  } finally { await db.close() }
})


test('browser reader handles compressed and uncompressed xlsx, shared strings, hidden and formula rows',async()=>{
  const {JSDOM}=require('jsdom')
  const XLSX=require('xlsx')
  const dom=new JSDOM('')
  const reader=load('lib/tickets/dotbot/workbook.ts')
  const previous=global.DOMParser
  global.DOMParser=dom.window.DOMParser
  try {
    const data=sample.rows.map(row=>row.values)
    const sheet=XLSX.utils.aoa_to_sheet(data)
    sheet['!rows']=[{},{},{hidden:true}]
    sheet.G4={t:'s',v:'cached@test.example',f:'"cached@test.example"'}
    const workbook=XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(workbook,sheet,'Leads')
    XLSX.utils.book_append_sheet(workbook,XLSX.utils.aoa_to_sheet([['Private']]),'Skip')
    XLSX.utils.book_set_sheet_visibility(workbook,1,1)
    for(const compressed of [false,true]){
      const buffer=XLSX.write(workbook,{bookType:'xlsx',type:'array',compression:compressed,bookSST:compressed})
      const tabs=await reader.readWorkbook(buffer)
      assert.equal(tabs.length,1)
      assert.equal(tabs[0].hidden,1)
      const parsed=preview(tabs[0],0)
      assert.equal(parsed[0].lead.business_email,a.business_email)
      assert.equal(parsed[1].reason,'Formula or cell error')
      assert.equal(parsed[1].lead.business_email,'')
      assert.equal(parsed[1].lead.row,4)
    }
    await assert.rejects(reader.readWorkbook(new ArrayBuffer(16)),/xlsx/)
    await assert.rejects(reader.readWorkbook(new ArrayBuffer(reader.maxBytes+1)),/too large/)
  } finally { global.DOMParser=previous;dom.window.close() }
})

test('contact language, personalized templates, sender signature and simulated delivery', async()=>{
  const {checkDraft,personalize}=load('lib/tickets/templates.ts')
  const {deliver}=load('lib/tickets/send.ts',{'./model':model,'./signature':load('lib/tickets/signature.ts',{'./model':model,htmlparser2:require('htmlparser2')})})
  assert.equal(model.outreachLanguage({market:'INTL'}),'INT')
  assert.equal(model.outreachLanguage({market:'INT',outreach_language:'BG'}),'BG')
  assert.equal(model.outreachLanguage({}),'BG')
  const draft={name:'Demo',language:'BG',subject:'{{service}} · {{company}}',body:'{{greeting}}\n\nТест'}
  const ticket={client:{name:'Мария Демо',company:'A & B'},service:'Hosting'}
  assert.equal(checkDraft(draft),undefined)
  for(const item of [{body:'{{typo}}'},{language:'DE'},{name:''},{subject:'Line\n2'},{body:'a'.repeat(20001)}])
    assert.ok(checkDraft({...draft,...item}))
  assert.equal(personalize({...draft,language:'INT'},ticket).body,'Hello Мария Демо,\n\nТест')
  assert.equal(personalize(draft,{...ticket,recipientName:''}).body,'Здравейте,\n\nТест')
  const mail=personalize(draft,ticket)
  assert.equal(mail.subject,'Hosting · A & B')
  const body=mail.body+'\n\nAlex <Team>'
  assert.equal(body,'Здравейте, Мария Демо,\n\nТест\n\nAlex <Team>')
  const sent=[]
  const result=await deliver({kind:'send',subject:mail.subject,body,address:'demo@example.test',key:id()},{
    config:{from:{name:'Team',email:'team@example.test'}},reserve:async()=>id(),
    send:async msg=>{sent.push(msg);return {success:true}},finish:async()=>{}
  })
  assert.equal(result.ok,true)
  assert.equal(sent.length,1)
  assert.equal(sent[0].text,body)
  assert.match(sent[0].html,/Alex &lt;Team&gt;/)
})

test('personal template API scopes every read and write to the session, checks revisions and caps slots',async()=>{
  const {createClient}=require('@supabase/supabase-js')
  const org=id(),me=id(),other=id(),user=id(),key=id()
  const draft={name:'One',language:'BG',subject:'Hosting',body:'{{greeting}}'}
  const requests=[]
  let slots=0
  // Capture real PostgREST requests without allowing a connection.
  const db=createClient('https://example.invalid','local-test',{
    auth:{persistSession:false,autoRefreshToken:false},
    global:{fetch:async(url,init)=>{
      const u=new URL(url),table=u.pathname.split('/').pop()
      const method=init.method,query=Object.fromEntries(u.searchParams)
      const body=init.body && JSON.parse(init.body)
      requests.push({table,method,query,body})
      let data=[]
      if(table==='gms_ticket_allowed') data=true
      if(table==='outreach_templates'){
        if(method==='GET') data=Array.from({length:slots},(_,i)=>({slot:i+1}))
        else if(method==='POST') data={id:key}
        else if(query.revision==='eq.1' && query.id==='eq.'+key) data={id:key}
        else return new Response(JSON.stringify({code:'PGRST116',details:'The result contains 0 rows',message:'No matching row'}),{status:406})
      }
      return new Response(JSON.stringify(data),{status:200,headers:{'Content-Type':'application/json'}})
    }}
  })
  const server=load('lib/tickets/server.ts',{
    'server-only':{},'@/lib/supabase/admin':{createAdminClient:()=>db},
    '@/lib/supabase/server':{createClient:async()=>({auth:{getUser:async()=>({data:{user:{id:me}}})}})},
    '@/app/actions/organizations':{getCurrentOrganizationId:async()=>org},'./model':model
  })
  const {changeTemplate}=load('app/actions/outreach-templates.ts',{
    'next/cache':{revalidatePath(){}},'@/lib/tickets/model':model,
    '@/lib/tickets/server':{...server,dotbotMode:()=> 'enabled'},
    '@/lib/tickets/signature':load('lib/tickets/signature.ts',{'./model':model,htmlparser2:require('htmlparser2')}),
    '@/lib/tickets/templates':load('lib/tickets/templates.ts')
  })
  const add={kind:'add',draft:{...draft,owner_id:user,organization_id:other,slot:10}}
  const edit={kind:'edit',draft,id:key,revision:1}
  assert.equal((await changeTemplate(other,me,add)).ok,false)
  assert.equal((await changeTemplate(org,user,edit)).ok,false)
  assert.equal(requests.filter(r=>r.table==='outreach_templates').length,0)
  assert.deepEqual((await server.board(undefined,true)).library.templates,[])
  assert.equal((await changeTemplate(org,me,{kind:'add',draft:{...draft,signature_id:id()}})).ok,false)
  assert.equal((await changeTemplate(org,me,{kind:'add',draft:{...draft,signature_html:'<script>test()</script>'}})).ok,false)
  assert.equal((await changeTemplate(org,me,add)).ok,true)
  assert.equal((await changeTemplate(org,me,edit)).ok,true)
  assert.equal((await changeTemplate(org,me,{...edit,revision:2})).ok,false)
  assert.equal((await changeTemplate(org,me,{kind:'delete',id:key,revision:1})).ok,true)
  assert.equal((await changeTemplate(org,me,{kind:'delete',id:key,revision:2})).ok,false)
  slots=5
  assert.equal((await changeTemplate(org,me,add)).ok,false)
  const personal=requests.filter(r=>['outreach_templates','email_signatures'].includes(r.table))
  assert.equal(personal.filter(r=>r.method==='POST').length,1)
  assert.ok(personal.some(r=>r.table==='email_signatures'))
  for(const r of personal){
    if(r.method==='POST') assert.deepEqual(r.body,{...draft,owner_id:me,organization_id:org,slot:1,signature_id:null,signature_html:null})
    else {
      assert.equal(r.query.owner_id,'eq.'+me)
      assert.equal(r.query.organization_id,'eq.'+org)
      if(r.method!=='GET') assert.equal(r.query.id,'eq.'+key)
    }
  }
})

test('HTML signatures use the same safe preview, archive, plaintext alternative and SMTP body',async()=>{
  const signature=load('lib/tickets/signature.ts',{'./model':model,htmlparser2:require('htmlparser2')})
  const {deliver}=load('lib/tickets/send.ts',{'./model':model,'./signature':signature})
  const signatureHtml='<HTML><head><title>ignored</title></head><body><table><tr><td style="color:#1297f0;position:fixed"><strong>Alex</strong><br><a href="mailto:test@example.test">Contact</a><img width="132" src="https://example.test/logo.png" onerror="bad()"></td></tr></table><script>bad()</script><a href="javascript:bad()">Link</a></body></HTML>'
  const body='Hello <team>'
  const preview=signature.renderMail(body,signatureHtml)
  assert.match(preview.html,/Hello &lt;team&gt;/)
  assert.match(preview.html,/color:#1297f0/)
  assert.match(preview.html,/width="132"/)
  assert.match(preview.html,/mailto:test@example.test/)
  assert.doesNotMatch(preview.html,/position|script|onerror|bad\(|ignored/)
  assert.match(preview.text,/Alex\nContact/)
  assert.equal(signature.renderMail(body,'').html,model.emailHtml(body))
  assert.equal(signature.renderMail(body,'').text,body)
  const sent=[],stored=[]
  const result=await deliver({kind:'send',subject:'Demo',body,address:'demo@example.test',key:id(),signatureHtml},{
    config:{from:{name:'Team',email:'team@example.test'}},reserve:async cmd=>{stored.push(cmd);return id()},
    send:async msg=>{sent.push(msg);return {success:true}},finish:async()=>{}
  })
  assert.equal(result.ok,true)
  assert.equal(sent[0].html,preview.html)
  assert.equal(sent[0].text,preview.text)
  assert.equal(stored[0].html,preview.html)
  assert.equal(stored[0].body,preview.text)
})

test('sent HTML is scoped to the outbound ticket event and sanitized separately from delivery',async()=>{
  const {createClient}=require('@supabase/supabase-js')
  const org=id(),me=id(),ticket=id(),mail=id()
  const original='<div>Hello &amp; welcome</div><table><tr><td><strong>Alex</strong><img src="https://example.test/mark.png" onerror="bad()"></td></tr></table><script>bad()</script>'
  const row={id:mail,organization_id:org,client_id:null,body_text:'Hello & welcome Alex',body_html:original,direction:'outbound',is_deleted:false}
  const record={kind:'sent',email_id:mail,mail:row}
  let requested=false
  const db=createClient('https://example.invalid','local-test',{
    auth:{persistSession:false,autoRefreshToken:false},
    global:{fetch:async url=>{
      const u=new URL(url),table=u.pathname.split('/').pop()
      let data=[]
      if(table==='gms_ticket_allowed') data=true
      if(table==='tickets' && u.searchParams.has('raw.organization_id'))
        data=[{id:ticket,client_id:null,raw:{id:id(),contact_name:'Alex',email:'alex@example.test',data:{}}}]
      if(table==='ticket_events'){
        requested=u.searchParams.get('select').includes('body_html') && u.searchParams.get('organization_id')==='eq.'+org
        data=[record,{...record,kind:'link'},...[
          {direction:'inbound'},{is_deleted:true},{organization_id:id()},{client_id:id()},{id:id()},{body_html:null}
        ].map(fields=>({...record,mail:{...row,...fields}}))]
      }
      return new Response(JSON.stringify(data),{status:200,headers:{'Content-Type':'application/json'}})
    }}
  })
  const server=load('lib/tickets/server.ts',{
    'server-only':{},'@/lib/supabase/admin':{createAdminClient:()=>db},
    '@/lib/supabase/server':{createClient:async()=>({auth:{getUser:async()=>({data:{user:{id:me}}})}})},
    '@/app/actions/organizations':{getCurrentOrganizationId:async()=>org},'./model':model
  })
  const {selected}=await server.board(ticket,true)
  assert.ok(requested)
  assert.equal(selected.events[0].sentHtml,original)
  assert.equal(selected.events[0].body,row.body_text)
  assert.ok(selected.events.slice(1).every(event=>!event.sentHtml))
  const {cleanSentEmail}=load('lib/tickets/signature.ts',{'./model':model,htmlparser2:require('htmlparser2')})
  const safe=cleanSentEmail(selected.events[0].sentHtml)
  assert.match(safe,/Hello &amp; welcome/)
  assert.match(safe,/<strong>Alex<\/strong><img src="https:\/\/example.test\/mark.png"/)
  assert.doesNotMatch(safe,/script|onerror|bad\(/)
  assert.equal(cleanSentEmail('<script>bad()</script>'),'')
  assert.match(cleanSentEmail('<div>'+'a'.repeat(25000)+'</div>'+original),/mark.png/)
})
