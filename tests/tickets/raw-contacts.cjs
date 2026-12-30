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
    for(const f of ['tests/tickets/fixture.sql','supabase/migration_gms_tickets.sql','supabase/migration_dotbot_leads.sql','supabase/migration_outreach_contacts.sql']) await db.exec(read(f))
    await query('insert into auth.users values($1),($2)',[actor,staff])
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
      assert.match(name,/^gms_(ticket_allowed|raw_manage|outreach_(change|finish)|lead_(list|start|import))$/)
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
      '@/lib/tickets/send':load('lib/tickets/send.ts',{'./model':model}),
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
    const entry=await actions.manageRaw(org,null,null,manualEntry)
    assert.equal(entry.ok,true)
    assert.equal((await actions.manageRaw(org,null,null,manualEntry)).ok,false)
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
    await db.exec('set role authenticated;')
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
