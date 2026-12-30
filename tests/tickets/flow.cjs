// Real ticket actions, database RPCs and MIME rendering. No external network or real contacts.
const fs=require('node:fs'),path=require('node:path')
const {randomUUID}=require('node:crypto')
const assert=require('node:assert/strict')
const {PGlite}=require('@electric-sql/pglite')
const root=path.resolve(__dirname,'../..')
const project=require('node:module').createRequire(root+'/package.json')
const ts=project('typescript')
const smtp=project('nodemailer')
const stream=smtp.createTransport({streamTransport:true,buffer:true})
let messages=[]
function code(file,mocks={}){
 const result=ts.transpileModule(fs.readFileSync(root+'/'+file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText
 const exports={}
 new Function('require','exports',result)(k=>{assert(Object.hasOwn(mocks,k),k);return mocks[k]},exports)
 return exports
}
async function run(){
 const db=new PGlite()
 try{
  await db.exec('create role gms_local superuser login; set role gms_local;')
  for(const file of ['tests/tickets/fixture.sql','supabase/migration_gms_tickets.sql','tests/tickets/verify.sql']){
    await db.exec(fs.readFileSync(root+'/'+file,'utf8'))
  }
  const org=randomUUID(),me=randomUUID()
  await db.query('insert into auth.users values ($1)',[me])
  await db.exec('set role service_role;')
  await db.query('insert into organizations(id) values($1)',[org])
  await db.query("insert into organization_members values($1,$2,true,'owner')",[org,me])
  const rpc=async(name,args)=>{
    assert.match(name,/^gms_ticket_(?:allowed|change|finish)$/)
    const keys=Object.keys(args)
    const str='select public.'+name+'('+keys.map((k,i)=>k+' => $'+(i+1)).join(',')+') as result'
    try {
      const row=(await db.query(str,keys.map(k=>k==='p_cmd'?JSON.stringify(args[k]):args[k]))).rows[0]
      return {data:row.result}
    }catch(error){return {error}}
  }
  const model=code('lib/tickets/model.ts')
  const session=code('lib/tickets/server.ts',{
    'server-only':{},'@/lib/supabase/admin':{createAdminClient:()=>({rpc})},
    '@/lib/supabase/server':{createClient:async()=>({auth:{getUser:async()=>({data:{user:{id:me}}})}})},
    '@/app/actions/organizations':{getCurrentOrganizationId:async()=>org},'./model':model
  })
  const provider=code('lib/email-provider.ts',{nodemailer:{default:{createTransport(){return {
    verify:async()=>true,
    sendMail:async msg=>{
      const output=await stream.sendMail(msg)
      messages.push(output)
      return output
    }
  }}}}})
  const actions=code('app/actions/tickets.ts',{
    'next/cache':{revalidatePath(){}},
    '@/lib/organization-mail':{getOrganizationEmailConfigForSendingById:async()=>({config:{
      from:{name:'GMS Test',email:'team@example.org'},port:465,host:'local.invalid',auth:{user:'test',password:'fake'}
    }})},'@/lib/email-provider':provider,'@/lib/tickets/server':session,'@/lib/tickets/model':model,
    '@/lib/tickets/send':code('lib/tickets/send.ts',{'./model':model,'./signature':code('lib/tickets/signature.ts',{'./model':model,htmlparser2:require('htmlparser2')})})
  })
  const address='hello@example.org',subject='GMS outreach'
  const result=await actions.updateTicket({org,command:{kind:'create',assigned:me,email:address,subject,service:'VPS'}})
  assert.equal(result.ok,true,JSON.stringify(result))
  const ticket=result.id
  const send={kind:'send',subject,address,body:'Здравейте, GMS!',key:randomUUID()}
  const update=(revision,command)=>actions.updateTicket({org,ticket,revision,command})
  const attempts=await Promise.all([update(1,send),update(1,{...send,key:randomUUID()})])
  assert.equal(attempts.filter(x=>x.ok).length,1,JSON.stringify(attempts))
  assert.equal(messages.length,1)
  assert.deepEqual(messages[0].envelope.to,[address])
  assert.match(messages[0].message.toString(),/Subject: GMS outreach/)
  const read=async q=>(await db.query(q)).rows[0]
  assert.equal((await read('select status from tickets')).status,'waiting')
  assert.equal((await read('select count(*) as n from interactions')).n,1)
  assert.equal((await read('select provider_message_id from emails')).provider_message_id,messages[0].messageId)
  assert.equal((await update(3,{kind:'incoming',body:'Да'})).ok,true)
  assert.equal((await update(4,{kind:'block',address})).ok,true)
  assert.equal((await update(5,{...send,key:randomUUID()})).ok,false)
  assert.equal(messages.length,1)
  console.log('PASS PostgreSQL + server action + MIME: one concurrent send, one interaction, opt-out blocked the next send.')
 }finally{await db.close()}
}
run().catch(e=>{console.error(e.message,e.stack?.slice(0,320));process.exitCode=1})
