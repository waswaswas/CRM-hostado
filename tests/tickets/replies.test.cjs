// Real MIME parser, synthetic messages and stubbed IMAP/Supabase. No access to a real inbox.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { randomUUID: id } = require('node:crypto')
const { EventEmitter } = require('node:events')
const { Readable } = require('node:stream')
const { simpleParser } = require('mailparser')
const ts = require('typescript')
function load(file, imports = {}) {
  const script = ts.transpileModule(readFileSync(file,'utf8'), {
    compilerOptions:{ target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.CommonJS, esModuleInterop:true }
  }).outputText
  const result = {}
  new Function('require','exports',script)(key => {
    assert(Object.hasOwn(imports,key),key)
    return imports[key]
  },result)
  return result
}
const model = load('lib/tickets/model.ts')
const server = { checked:r => { if (r.error) throw Error(r.error.message); return r.data } }
const replies = load('lib/tickets/replies.ts',{'node:crypto':require('node:crypto'),'server-only':{},'./model':model,'./server':server})
const org = id(), ticket = id(), me = id(), mailbox='sales@example.org', sender='person@example.test'
const date = new Date('2026-12-30T12:00:00Z')
const parent = { ticket, to:sender, sent:date.getTime()-2000 }
const index = new Map([['sent@example.org',parent],['other@example.org',{...parent,ticket:id()}]])
function mime(extra='In-Reply-To: <sent@example.org>',address=sender,to=mailbox) {
  return ['From: Person <'+address+'>','To: '+to,'Subject: Completely different',
    'Message-ID: <incoming@example.test>',extra,'Content-Type: text/plain; charset=UTF-8','','Тестов отговор'].join('\r\n')
}
async function match(source=mime(),scope=org) {
  return replies.matchReply(scope,mailbox,index,await simpleParser(source),date)
}

test('direct replies and References match exact thread independent of subject and case in addresses',async()=>{
  const direct = await match()
  assert.equal(direct.ticket,ticket)
  assert.ok(model.uuid(direct.id))
  assert.deepEqual(await match(mime('References: <prior@example.test> <sent@example.org>',sender.toUpperCase())),direct)
  assert.notEqual((await match(mime(),id())).id,direct.id)
  assert.notEqual((await match(mime().replace('incoming@','different@'))).id,direct.id)
})
test('unrelated, ambiguous, automated, wrong recipient and wrong sender messages are never shared',async()=>{
  for (const raw of [mime(''),mime('In-Reply-To: <unknown@example.org>'),mime(undefined,'other@example.test'),
    mime(undefined,sender,'other@example.org'),mime('References: <other@example.org> <sent@example.org>'),
    mime('Auto-Submitted: auto-replied\r\nIn-Reply-To: <sent@example.org>'),
    mime().replace('Message-ID: <incoming@example.test>',''),
    mime().replace('From: ','From: other@example.test, ')]) assert.equal(await match(raw),null)
  assert.equal(replies.matchReply(org,mailbox,index,await simpleParser(mime()),new Date(0)),null)
})
test('HTML-only replies are converted to text and oversized messages are bounded',async()=>{
  const m=await simpleParser(mime().replace('text/plain','text/html').replace('Тестов отговор','<b>Yes</b><img src="https://invalid.test/x">'))
  assert.match(replies.messageText(m),/Yes/)
  assert.doesNotMatch(replies.messageText(m),/<img|<b>/)
  assert.ok(replies.messageText({text:'a'.repeat(21000)}).length<=20000)
})
test('foreign organization, missing permission and non-live mode stop before mailbox access',async()=>{
  let calls=0, allowed=false, hostado=org, mode='enabled'
  const {checkOutreachReplies:check} = load('app/actions/outreach-replies.ts',{
    '@/app/actions/organizations':{getHostadoOrganizationId:async()=>hostado},
    '@/lib/tickets/server':{dotbotMode:()=>mode,ticketSession:async()=>({org,me,allowed:async p=>allowed&&p==='email'})},
    '@/lib/tickets/model':model,'@/lib/tickets/reply-inbox':{collectReplies:async()=>++calls}
  })
  assert.equal((await check(org)).ok,false)
  allowed=true
  assert.equal((await check(id(),ticket)).ok,false)
  assert.equal((await check(org,'bogus')).ok,false)
  hostado=id()
  assert.equal((await check(org)).ok,false)
  hostado=org;mode='preview'
  assert.equal((await check(org)).ok,false)
  assert.equal(calls,0)
  mode='enabled'
  assert.equal((await check(org,ticket)).count,1)
})

function fixture(){
  const raw=id(),mail=id()
  const t={id:ticket,raw_id:raw,client_id:null,status:'waiting',revision:4}
  const prior = {id:id(),ticket_id:ticket,email_id:mail,created_at:new Date(parent.sent).toISOString(),
    mail:{id:mail,provider_message_id:'<sent@example.org>',from_email:mailbox,to_email:sender,metadata:{gms_ticket:ticket}}}
  const events=new Map(),commands=[]
  const state={t,prior,events,commands,contact:sender,later:false}
  const { createClient }=require('@supabase/supabase-js')
  const db=createClient('https://example.invalid','local-test',{
    auth:{persistSession:false,autoRefreshToken:false},
    global:{fetch:async(url,init)=>{
      const u=new URL(url),table=u.pathname.split('/').pop(),q=Object.fromEntries(u.searchParams)
      const body=init.body && JSON.parse(init.body)
      let data=[]
      if(table==='gms_outreach_change'){
        assert.equal(body.p_org,org);assert.equal(body.p_ticket,ticket);assert.equal(body.p_version,4)
        commands.push(body.p_cmd);t.status='action';data=ticket
      } else if (table==='tickets' && init.method==='PATCH') {
        assert.equal(q.organization_id,'eq.'+org)
        assert.equal(q.id,'eq.'+ticket)
        assert.equal(q.revision,'eq.'+t.revision)
        assert.equal(q.pending_email_id,'is.null')
        assert.equal(body.revision,t.revision+1)
        assert.equal(body.outcome,null)
        assert.equal(body.status,'action')
        if(!state.changed){Object.assign(t,body);data=[{id:ticket}]}
      } else if (table==='offer_email_enrollments' && init.method==='PATCH') {
        assert.equal(q.organization_id,'eq.'+org)
        assert.equal(q.client_id,'eq.'+t.client_id)
        assert.equal(q.offer_id,'eq.'+t.offer_id)
        assert.equal(q.status,'eq.active')
        assert.equal(q.created_at,'lte.'+date.toISOString())
        assert.equal(body.status,'stopped')
        assert.equal(body.next_send_at,null)
        state.stopped=true
      } else if (table==='ticket_events' && init.method==='POST') {
        assert.equal(body.organization_id,org);assert.equal(body.ticket_id,ticket)
        if(events.has(body.id))return new Response('{"code":"23505"}',{status:409})
        events.set(body.id,body)
        return new Response(null,{status:201})
      } else {
        assert.equal(q.organization_id,'eq.'+org)
        if(table==='tickets') data=[t]
        else if(table==='ticket_leads'||table==='clients') data=[{email:state.contact}]
        else if(q['mail.organization_id']){
          assert.equal(q['mail.organization_id'],'eq.'+org)
          assert.equal(q['mail.direction'],'eq.outbound')
          assert.equal(q['mail.is_deleted'],'eq.false')
          assert.equal(q.kind,'eq.sent')
          data=[prior]
        } else if(q.id?.startsWith('in.')) data=[...events.values()].filter(e=>q.id.includes(e.id))
        else if(q.id) data=[events.get(q.id.slice(3))].filter(Boolean)
        else if(q.kind==='in.(status,sent,link)'){
          assert.equal(q.ticket_id,'eq.'+ticket)
          assert.equal(q.limit,'1')
          if (!q.created_at) assert.equal(q.order,'created_at.desc')
          data=state.later?[{id:id(),created_at:new Date(date.getTime()+60000).toISOString()}]:[]
        }
        else throw Error('Unexpected database access')
      }
      return new Response(JSON.stringify(data),{status:200,headers:{'Content-Type':'application/json'}})
    }}
  })
  return {...{state},session:{db,org,me}}
}

test('ticket metadata must match original sent event; current raw or converted contact must still match',async()=>{
  const {session,state}=fixture()
  assert.equal((await replies.sentThreads(session,mailbox)).size,1)
  state.prior.mail.metadata.gms_ticket=id()
  assert.equal((await replies.sentThreads(session,mailbox)).size,0)
  const m=await match()
  state.contact='changed@example.test'
  assert.equal(await replies.saveReply(session,m,async()=>assert.fail()),false)
  state.contact=sender;state.t.client_id=id();state.t.pending_email_id=id()
  assert.equal(await replies.saveReply(session,m,async()=>assert.fail()),false)
  state.t.pending_email_id=null;state.later=true
  assert.equal(await replies.saveReply(session,m,async()=>'Reply'),true)
  assert.equal(state.commands.length,0)
})
test('two simultaneous checks create one event; retry reconciles status without fetching the same body',async()=>{
  const {session,state}=fixture(),m=await match()
  await Promise.all([1,2].map(()=>replies.saveReply(session,m,async()=>'Reply')))
  assert.equal(state.events.size,1)
  assert.equal(state.events.get(m.id).actor_id,null)
  assert.equal(state.commands.length,1)
  assert.equal(state.t.status,'action')
  assert.ok((await replies.settledReplies(session,[m.id])).has(m.id))
  state.t.status='waiting'
  assert.equal((await replies.settledReplies(session,[m.id])).size,0)
  state.later=true
  assert.ok((await replies.settledReplies(session,[m.id])).has(m.id))
  state.later=false
  await replies.saveReply(session,m,async()=>assert.fail())
  assert.equal(state.t.status,'action')
  assert.equal(await replies.saveReply(session,m,async()=>assert.fail()),false)
})

test('read-only IMAP fetches only exact matches, skips Seen changes and uses UID rather than sequence number',async()=>{
  const {session,state}=fixture()
  let bodies=0
  class Fake extends EventEmitter {
    constructor(opts){super();assert.ok(opts.tls && opts.tlsOptions.rejectUnauthorized)}
    connect(){this.emit('ready')}
    openBox(name,readOnly,cb){assert.equal(name,'INBOX');assert.equal(readOnly,true);cb(null)}
    search(criteria,cb){assert.ok(criteria.includes('UNDELETED'));cb(null,[101,205])}
    fetch(uids,options){
      assert.equal(options.markSeen,false)
      const fetch=new EventEmitter()
      queueMicrotask(()=>{
        for(const uid of uids){
          const msg=new EventEmitter()
          fetch.emit('message',msg,1)
          const header=uid===205?mime():mime('References: <unrelated@example.org>')
          if(!options.bodies){assert.equal(uid,205);bodies++}
          const stream=Readable.from([Buffer.from(options.bodies?header.split('\r\n\r\n')[0]+'\r\n\r\n':header)])
          msg.emit('body',stream)
          msg.emit('attributes',{uid,date,size:250})
          stream.once('end',()=>{msg.emit('end');if(uid===uids.at(-1))fetch.emit('end')})
        }
      })
      return fetch
    }
    destroy(){}
  }
  const {collectReplies}=load('lib/tickets/reply-inbox.ts',{'server-only':{},imap:Fake,mailparser:require('mailparser'),'./model':model,'./replies':replies})
  const env={IMAP_HOST:'example.invalid',IMAP_PORT:'993',IMAP_USER:mailbox,IMAP_PASSWORD:'stub',IMAP_TLS:'true',SMTP_FROM_EMAIL:mailbox}
  const prev={...process.env}
  try {
    Object.assign(process.env,env)
    assert.equal(await collectReplies(session,id()),0)
    assert.equal(await collectReplies(session,ticket),1)
    assert.equal(await collectReplies(session),0)
    assert.equal(bodies,1)
    assert.equal([...state.events.values()][0].body,'Тестов отговор')
  }finally{for(const k of Object.keys(env))if(prev[k]==null)delete process.env[k];else process.env[k]=prev[k]}
})

test('background run has no user identity, preserves new work and shares the browser deduplication key',async()=>{
  const {session,state}=fixture(),m=await match()
  const scheduled={org,db:session.db,scheduled:true}
  state.changed=true
  assert.ok(await replies.saveReply(scheduled,m,async()=>'Example'))
  assert.equal(state.t.status,'waiting')
  state.changed=false
  assert.ok(await replies.saveReply(scheduled,m,async()=>assert.fail()))
  assert.equal(state.t.status,'action')
  assert.equal(state.t.revision,5)
  assert.equal(state.events.get(m.id).actor_id,null)
  assert.equal(state.stopped,undefined)
  assert.equal(await replies.saveReply(session,m,async()=>assert.fail()),false)
  assert.equal(state.events.size,1)
  assert.equal(state.commands.length,0)
})
test('scheduled replies respect a later status and only stop the specific linked offer',async()=>{
  for (const later of [true,false]){
    const {session,state}=fixture()
    Object.assign(state.t,{client_id:id(),offer_id:id()})
    state.later=later
    await replies.saveReply({org,db:session.db,scheduled:true},await match(),async()=>'Example')
    assert.equal(state.t.status,later?'waiting':'action')
    assert.equal(!!state.stopped,!later)
    assert.equal(state.commands.length,0)
  }
})
test('production schedule is POST-only, fails closed, and resolves Hostado without cookies or a caller-provided identity',async()=>{
  const config=JSON.parse(readFileSync('vercel.json','utf8'))
  const task=config.schedules['outreach-replies']
  assert.deepEqual(task,{schedule:'*/15 * * * *',path:'/api/cron/outreach-replies',requestMethod:'POST'})
  const keys=['CRON_SECRET','VERCEL_ENV','VERCEL_TARGET_ENV']
  const before=keys.map(k=>process.env[k])
  const secret=id(),calls=[],seen=[]
  let enabled=true,active=true
  const db={
    from(table){assert.equal(table,'organizations');return this},
    select(key){assert.equal(key,'id');return this},
    eq(k,v){seen.push([k,v]);return this},
    async maybeSingle(){return {data:active?{id:org}:null,error:null}}
  }
  const route=load('app'+task.path+'/route.ts',{
    'node:crypto':require('node:crypto'),
    '@/lib/tickets/server':{...server,dotbotMode:()=>enabled?'enabled':'off'},
    '@/lib/tickets/model':model,'@/lib/supabase/admin':{createAdminClient:()=>db},
    '@/lib/tickets/reply-inbox':{collectReplies:async(arg,filter)=>{
      calls.push(arg);assert.equal(filter,undefined);return 1
    }}
  })
  assert.equal(route.GET,undefined)
  const run=(auth=secret)=>route.POST(new Request('https://example.invalid'+task.path+'?org='+id(),{
    method:'POST',headers:{authorization:'Bearer '+auth,cookie:'organization='+id()}
  }))
  const warn=console.error
  try {
    process.env.VERCEL_ENV='production'
    delete process.env.VERCEL_TARGET_ENV
    delete process.env.CRON_SECRET
    assert.equal((await run('undefined')).status,503)
    process.env.CRON_SECRET=secret
    assert.equal((await run(id())).status,401)
    assert.equal((await route.POST(new Request('https://example.invalid'))).status,401)
    process.env.VERCEL_ENV='preview'
    assert.equal((await run()).status,403)
    process.env.VERCEL_ENV='production'
    process.env.VERCEL_TARGET_ENV='staging'
    assert.equal((await run()).status,403)
    process.env.VERCEL_TARGET_ENV='production'
    enabled=false
    assert.equal((await run()).status,403)
    assert.deepEqual(seen,[])
    enabled=true
    const results=await Promise.all([run(),run()])
    assert.deepEqual(seen,[['slug','hostado'],['is_active',true]])
    assert.deepEqual(calls,[{org,db,scheduled:true}])
    for(const result of results){
      assert.equal(result.status,200)
      assert.equal(result.headers.get('cache-control'),'no-store')
      assert.deepEqual(await result.json(),{ok:true,count:1})
    }
    active=false
    console.error=()=>{}
    assert.equal((await run()).status,503)
    assert.equal(calls.length,1)
  }finally{
    console.error=warn
    keys.forEach((key,i)=>{if(before[i]==null)delete process.env[key];else process.env[key]=before[i]})
  }
})
