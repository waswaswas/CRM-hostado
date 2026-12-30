// No network, credentials, Supabase instance or test recipient required.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { resolve } = require('node:path')
const { randomUUID } = require('node:crypto')
const ts = require('typescript')

function load(path, imports = {}) {
  const code = ts.transpileModule(readFileSync(resolve(__dirname,'../..',path),'utf8'),{
    compilerOptions:{ target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.CommonJS },
  }).outputText
  const exports = {}
  new Function('require','exports',code)(name=>{
    assert(Object.hasOwn(imports,name), 'Unexpected dependency: '+name)
    return imports[name]
  }, exports)
  return exports
}
const model = load('lib/tickets/model.ts')
const send = load('lib/tickets/send.ts',{'./model':model,'./signature':load('lib/tickets/signature.ts',{'./model':model,htmlparser2:require('htmlparser2')})})
const org = randomUUID(), me = randomUUID(), ticket = randomUUID()
const command = {kind:'send',subject:'Service',body:'Hello, <sales> & team\nRegards',address:'User@example.org',key:randomUUID()}
const input = {org,ticket,revision:7,command}
const config = {from:{email:'team@example.org',name:'Sales'}}

test('creates an email-only contact or uses an existing GMS contact',()=>{
  const base = {kind:'create',assigned:me,subject:'Setup',service:'Hosting'}
  assert.equal(model.validate({org,command:{...base,email:'abc+new@example.org'}}),null)
  assert.equal(model.validate({org,command:{...base,clientId:randomUUID()}}),null)
  assert.ok(model.validate({org,command:base}))
})
test('only one address, one subject line and a non-empty message',()=>{
  for (const bad of [{address:'a@example.org,b@example.org'},{address:'display <foo@example.org>'},
    {address:'a@example.org\nBcc: other@example.org'},{subject:'hi\r\nCc: other@example.org'},
    {body:' '},{key:'bad'}]) assert.ok(model.validate({...input,command:{...command,...bad}}))
  assert.equal(model.validate(input),null)
})
test('unknown commands, missing revision, invalid status, missing outcome and past dates are rejected',()=>{
  for(const cmd of [{kind:'unexpected'},{kind:'status',status:'constructor'},{kind:'status',status:'closed'},
    {kind:'remind',title:'Call',due:'2015-09-10T12:00Z'},{kind:'note',body:''}])
    assert.ok(model.validate({...input,command:cmd}))
  assert.ok(model.validate({...input,revision:undefined}))
  assert.equal(model.validate({...input,command:{kind:'status',status:'closed',outcome:'Declined'}}),null)
})
test('sharing an email requires the corresponding sender or recipient to match the contact',()=>{
  const mail={from_email:' User@example.org ',to_email:'team@example.org',direction:'inbound'}
  assert.equal(model.matchesMailbox('user@example.org',mail),true)
  assert.equal(model.matchesMailbox('team@example.org',mail),false)
  assert.equal(model.matchesMailbox('team@example.org',{...mail,direction:'outbound'}),true)
  assert.equal(model.matchesMailbox('other@example.org',mail),false)
  assert.equal(model.matchesMailbox(null,mail),false)
})
test('today uses Sofia time across UTC midnight, excluding closed tickets',()=>{
  const t = {status:'new',reminder:{due_at:'2026-07-01T22:15:00Z'}}
  const now=new Date('2026-07-02T00:01:00Z')
  assert.equal(model.isDue(t,'today',now),true)
  assert.equal(model.isDue(t,'overdue',now),true)
  assert.equal(model.isDue({...t,status:'closed'},'today',now),false)
  assert.equal(model.isDue({...t,reminder:null},'none',now),true)
})
test('search combines ticket number, service, Cyrillic name and address',()=>{
  const t={client:{name:'Ана Георгиева',email:'Ana@Example.org'},number:28,service:'VPS'}
  assert.ok(model.matches(t,'ана #28 vps @example'))
  assert.ok(!model.matches(t,'#29'))
})

function harness({actor=me,organization=org,permissions=['tickets','email'],reject=null,mailbox=config,
  mailResult={success:true,messageId:'msg'},failFinish=false}={}){
  const events=[]
  const db={rpc:async(name,args)=>{
    events.push({name,args})
    if(name==='gms_ticket_allowed') return {data:permissions.includes(args.permission)}
    if(name==='gms_ticket_change')return reject?{error:{message:reject}}:{data:ticket}
    assert.equal(name,'gms_ticket_finish')
    return failFinish?{error:{message:'unconfirmed'}}:{data:null}
  }}
  const organizations={getCurrentOrganizationId:async()=>organization,getOrganizationEmailConfigForSendingById:async()=>({config:mailbox})}
  const server=load('lib/tickets/server.ts',{
    'server-only':{},'@/lib/supabase/admin':{createAdminClient:()=>db},
    '@/lib/supabase/server':{createClient:async()=>({auth:{getUser:async()=>({data:{user:actor?{id:actor}:null}})}})},
    '@/app/actions/organizations':organizations,'./model':model
  })
  const actions=load('app/actions/tickets.ts',{
    'next/cache':{revalidatePath:()=>{}},'@/lib/organization-mail':organizations,
    '@/lib/tickets/model':model,'@/lib/tickets/server':server,'@/lib/tickets/send':send,
    '@/lib/email-provider':{sendEmail:async (args,conf)=>{assert.equal(conf,config);events.push({name:'smtp',args});return mailResult}}
  })
  return {events,actions,server}
}
test('missing user, forged organization, missing Tickets or Emails cannot send',async()=>{
  for(const args of [{actor:null},{organization:randomUUID()},{permissions:[]},{permissions:['tickets']},{mailbox:null}]){
    const h=harness(args)
    assert.equal((await h.actions.updateTicket(input)).ok,false)
    assert.ok(h.events.every(x=>x.name==='gms_ticket_allowed'))
  }
})
test('a ticket-only teammate can add a note but never send it',async()=>{
  const h=harness({permissions:['tickets']})
  assert.equal((await h.actions.updateTicket({...input,command:{kind:'note',body:'Internal'}})).ok,true)
  assert.deepEqual(h.events.map(e=>e.name),['gms_ticket_allowed','gms_ticket_change'])
})
test('recipient change, pending, opt-out, stale revision, closed ticket and active sequence all stop before SMTP',async()=>{
  for(const reject of ['ticket_recipient','ticket_pending','ticket_blocked','ticket_changed','ticket_closed','ticket_sequence']){
    const h=harness({reject})
    assert.equal((await h.actions.updateTicket(input)).ok,false)
    assert.equal(h.events.filter(x=>x.name==='smtp').length,0)
  }
})
test('the server reserves once, sends only escaped content, then confirms using the same key',async()=>{
  const h=harness()
  assert.deepEqual(await h.actions.updateTicket({...input,command:{...command,html:'not trusted',cc:['x@example.org']}}),{ok:true,id:ticket})
  assert.deepEqual(h.events.slice(2).map(x=>x.name),['gms_ticket_change','smtp','gms_ticket_finish'])
  const [reservation,smtp,done]=h.events.slice(2).map(e=>e.args)
  assert.equal(reservation.p_actor,me)
  assert.equal(reservation.p_org,org)
  assert.equal(reservation.p_version,7)
  assert.equal(smtp.to,'user@example.org')
  assert.equal(smtp.cc,undefined)
  assert.ok(smtp.html.includes('&lt;sales&gt; &amp; team<br>'))
  assert.equal(reservation.p_cmd.html,smtp.html)
  assert.deepEqual(done,{p_org:org,p_ticket:ticket,p_mail:command.key,p_ok:true,p_provider:'msg'})
})
test('a negative SMTP response finalizes as failed, never as sent',async()=>{
  const h=harness({mailResult:{success:false}})
  assert.equal((await h.actions.updateTicket(input)).ok,false)
  assert.equal(h.events.at(-1).args.p_ok,false)
})
test('uncertain confirmation never calls the transport again',async()=>{
  const h=harness({failFinish:true})
  const result=await h.actions.updateTicket(input)
  assert.equal(result.ok,false)
  assert.match(result.message,/unconfirmed/)
  assert.equal(h.events.filter(x=>x.name==='smtp').length,1)
})
test('opt-outs are checked per organization with trimmed and normalized addresses',async()=>{
  const h=harness()
  const db={from(name){assert.equal(name,'ticket_opt_outs');return this},select(){return this},
    eq(key,value){assert.deepEqual([key,value],['organization_id',org]);return this},
    in(key,value){assert.deepEqual([key,value],['address',['alex@example.org']]);return this},
    limit(){return {data:[{}]}}}
  assert.equal(await h.server.isSuppressed(db,org,[' Alex@Example.org ','alex@example.org',null]),true)
})

test('dashboard access follows Tickets independently of access to the other modules', async()=>{
  for (const [role,grants,expected] of [
    ['owner',[],true], ['admin',[],true], ['viewer',['tickets'],true],
    ['moderator',['clients','email'],false], [null,['tickets'],false],
  ]){
    const db={
      auth:{getUser:async()=>({data:{user:{id:me}}})},
      from(table){
        return {select(){return this},eq(){return this},
          maybeSingle:async()=>({data:role?{role}:null}),
          then(resolve){assert.equal(table,'organization_permissions');resolve({data:grants.map(feature=>({feature,has_access:true}))})}
        }
      }
    }
    const actions=load('app/actions/organizations.ts',{
      '@/lib/supabase/server':{createClient:async()=>db},
      '@/lib/feature-permission-access':{},'next/cache':{},'next/headers':{},'next/navigation':{},
    })
    assert.equal((await actions.getDashboardPermissionContext(org)).hasTickets,expected)
    assert.equal(actions.getOrganizationEmailConfigForSendingById,undefined)
  }
})
test('ticket reminders check current team access before sending, including after revocation',async()=>{
  for(const access of [true,false,'error']){
    const sent=[]
    const tables={
      notification_preferences:[{user_id:me,reminder_emails_enabled:true,reminder_emails_at_due:true}],
      clients:[{id:'client',name:'Example',organization_id:org}],
      reminders:[{id:'r',client_id:'client',organization_id:org,ticket_id:ticket,title:'Next call',due_at:new Date(Date.now()-10000).toISOString()}],
      user_profiles:{email:'team@example.org'},reminder_email_sends:null,
    }
    const admin={
      from(name){
        assert.ok(Object.hasOwn(tables,name))
        return { select(){return this},eq(){return this},is(){return this},in(){return this},lte(){return this},
          then(resolve){resolve({data:tables[name]})},maybeSingle(){return this},insert:async()=>({}) }
      },
      rpc:async(name,args)=>{
        assert.equal(name,'gms_ticket_allowed')
        assert.deepEqual(args,{org,actor:me,permission:'tickets'})
        return access==='error'?{error:{}}:{data:access}
      },
    }
    const actions=load('app/actions/reminder-emails.ts',{
      '@/lib/supabase/admin':{getAdminConfigError:()=>null,createAdminClient:()=>admin},
      '@/lib/organization-mail':{getOrganizationEmailConfigForSendingById:async()=>({config})},
      '@/lib/notification-preferences':{normalizeNotificationPreferences:x=>x},
      '@/lib/email-provider':{sendEmail:async mail=>{sent.push(mail);return {success:true}}},
      'next/headers':{headers:async()=>({get:()=>null})}
    })
    await actions.processReminderEmails()
    assert.equal(sent.length,access===true?1:0)
    if(sent.length)assert.ok(sent[0].html.includes('/tickets/'+ticket))
  }
})

test('Hostado shares a client timeline with active admins, not inactive members or another organization', async () => {
  const { canUseClientActivity } = load('lib/client-activity.ts', {
    'server-only': {}, '@/app/actions/organizations': {getHostadoOrganizationId: async () => org},
  })
  const client = randomUUID(), owner = randomUUID()
  let role = 'admin', active = true
  const db = { from(table) {
    const row = table === 'clients'
      ? {id:client, owner_id:owner, organization_id:org, is_deleted:false}
      : {organization_id:org, user_id:me, role, is_active:active}
    let matches = true
    return {
      select(){return this},
      eq(k,v){matches &&= row[k] === v; return this},
      async maybeSingle(){return {data:matches ? row : null}},
    }
  }}
  assert.equal(await canUseClientActivity(db,org,me,client),true)
  assert.equal(await canUseClientActivity(db,randomUUID(),me,client),false)
  active=false
  assert.equal(await canUseClientActivity(db,org,me,client),false)
  active=true; role='viewer'
  assert.equal(await canUseClientActivity(db,org,me,client),false)
  assert.equal(await canUseClientActivity(db,org,owner,client),true)
})

test('personal reminder email only reaches its active author, even for a client owned by another person',async()=>{
  for(const active of [true,false]){
    const sent=[], owner=randomUUID()
    const prefs = user_id=>({user_id,reminder_emails_enabled:true,reminder_emails_at_due:true})
    const tables={
      notification_preferences:[prefs(owner),prefs(me)],
      clients:[{id:'client',owner_id:owner,is_deleted:false,name:'Example',organization_id:org}],
      reminders:[{id:'r',client_id:'client',organization_id:org,author_id:me,done:false,ticket_id:null,
        title:'Private call',due_at:new Date(Date.now()-10000).toISOString()}],
      organization_members:[{user_id:me,is_active:active,organization_id:org}],
      user_profiles:[{id:me,email:'author@example.org'},{id:owner,email:'owner@example.org'}],
      reminder_email_sends:[],
    }
    const admin={from(name){
      let data=tables[name]
      return { select(){return this},eq(k,v){data=data.filter(r=>r[k]===v);return this},
        is(k,v){return this.eq(k,v)},in(k,v){data=data.filter(r=>v.includes(r[k]));return this},
        lte(){return this},then(resolve){resolve({data})},maybeSingle(){data=data[0]||null;return this},
        insert:async()=>({})}
    }}
    const actions=load('app/actions/reminder-emails.ts',{
      '@/lib/supabase/admin':{getAdminConfigError:()=>null,createAdminClient:()=>admin},
      '@/lib/organization-mail':{getOrganizationEmailConfigForSendingById:async()=>({config})},
      '@/lib/notification-preferences':{normalizeNotificationPreferences:x=>x},
      '@/lib/email-provider':{sendEmail:async mail=>{sent.push(mail.to);return {success:true}}},
      'next/headers':{headers:async()=>({get:()=>null})}
    })
    await actions.processReminderEmails()
    assert.deepEqual(sent,active?['author@example.org']:[])
  }
})

test('Hostado shares client notes with Clients users, keeps changes with the author and Quick notes with the account', async () => {
  const author = randomUUID(), client = randomUUID(), otherOrg = randomUUID()
  let allowed = true, currentOrg = org
  const tables = {
    clients: [{ id: client, organization_id: org, owner_id: author, is_deleted: false }],
    client_notes: [author, me].map(author_id => ({ id: randomUUID(), client_id: client, author_id, organization_id: org })),
    user_quick_notes: [author, me].map(user_id => ({ id: randomUUID(), user_id })),
  }
  const db = {
    auth: { getUser: async () => ({ data: { user: { id: me } } }) },
    from(table) {
      let rows = tables[table]
      return {
        select() { return this }, order() { return this },
        eq(key, value) { rows = rows.filter(row => row[key] === value); return this },
        maybeSingle: async () => ({ data: rows[0] || null }),
        then(resolve) { resolve({ data: rows }) },
      }
    },
  }
  const imports = { '@/lib/supabase/server': { createClient: async () => db }, 'next/cache': {} }
  const notes = load('app/actions/notes.ts', {
    ...imports,
    './organizations': {
      getCurrentOrganizationId: async () => currentOrg,
      isHostadoOrganization: async id => id === org,
      hasFeaturePermission: async (id, feature) => id === org && feature === 'clients' && allowed,
    },
  })
  const quick = load('app/actions/quick-notes.ts', imports)
  const shared = await notes.getNotesForClient(client)
  assert.deepEqual(shared.map(n => [n.author_id, n.can_edit]), [[author, false], [me, true]])
  assert.deepEqual((await quick.getQuickNotes()).map(n => n.user_id), [me])
  allowed = false
  assert.deepEqual(await notes.getNotesForClient(client), [])
  await assert.rejects(notes.createNote({ client_id: client, content: 'denied' }), /Client not found/)
  currentOrg = otherOrg
  assert.deepEqual(await notes.getNotesForClient(client), [])
  assert.deepEqual((await quick.getQuickNotes()).map(n => n.user_id), [me])
})
