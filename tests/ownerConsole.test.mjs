import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { handleConsole, overview } from '../functions/_lib/ownerConsole.js'
import { trackCheckout } from '../functions/_lib/checkoutIssues.js'
import { ids } from './helpers/securityFixture.mjs'

const hex = value=>createHash('sha256').update(value).digest('hex')
const key='1'.repeat(64), hash=hex(key)
const home='https://dentalcloudapp.com'
const url=home+'/api/desk/'+key
const env={SUPABASE_URL:'https://auth.example.invalid',SUPABASE_SERVICE_ROLE_KEY:'test-only'}
const user={id:ids.complimentary,email:'mohammadissogood556@gmail.com',email_confirmed_at:'2026-01-01'}
const bearer='Bearer test.'+Buffer.from(JSON.stringify({sub:user.id,session_id:ids.profile})).toString('base64url')+'.test'
const req=(payload,extra={},target=url)=>handleConsole({env,params:{key},request:new Request(target,payload?{
  method:'POST',headers:{origin:home,authorization:bearer,'content-type':'application/json',...extra},
  body:JSON.stringify(payload),
}:{})},hash)

test('Pages can validate owner sessions and never forwards credentials across a redirect',async t=>{
  let status=401
  const calls=[]
  t.mock.method(globalThis,'fetch',async (path,options)=>{
    // The deployed Pages compatibility date rejects redirect: error before sending.
    if(options.redirect==='error') throw new TypeError('Unsupported redirect mode')
    calls.push([path, options.redirect])
    return new Response(null,{status,headers:status===302?{Location:'https://other.invalid/'}:{}})
  })
  assert.equal((await req({action:'overview'})).status,403)
  status=302
  const rejected=await req({action:'login',username:'test',password:'fake'})
  assert.equal(rejected.status,503)
  assert.equal(rejected.headers.get('set-cookie'),null)
  assert.deepEqual(calls,Array(2).fill([env.SUPABASE_URL+'/auth/v1/user','manual']))
})

test('private dashboard requires path, origin, verified owner, cookie and database session',async t=>{
  let actor=null, sent, count=0
  t.mock.method(globalThis,'fetch',async (path,options)=>{
    if(path===env.SUPABASE_URL+'/auth/v1/user') {
      assert.equal(options.headers.Authorization,bearer)
      return Response.json(actor,{status:actor?200:401})
    }
    assert.equal(path,env.SUPABASE_URL+'/rest/v1/rpc/owner_console')
    assert.equal(options.headers.Authorization,'Bearer test-only')
    count++
    sent=JSON.parse(options.body)
    return Response.json({ok:true})
  })
  const login={action:'login',username:'test',password:'fake'}
  assert.equal((await req(null,{},url+'a')).status,404)
  assert.equal((await req(null,{},url.replace(home,'https://preview.pages.dev'))).status,404)
  assert.equal((await req(login,{origin:'https://outside.invalid'})).status,404)
  assert.equal((await req(login,{authorization:''})).status,403)
  const shell=await req()
  assert.equal(shell.status,200)
  assert.match(shell.headers.get('cache-control'),/no-store/)
  assert.match(shell.headers.get('content-security-policy'),/frame-ancestors 'none'/)
  const html=await shell.text()
  assert.doesNotMatch(html,/test-only|gmail|analytics/)
  assert.match(html,/<script defer src="\/assets\/owner-panel\.js"><\/script>/)
  assert.match(html,/<div id="root"><main class="gate">/)
  assert.match(html,/<a href="">أعد تحميل اللوحة<\/a>/)
  assert.doesNotMatch(html,/type="password"|<form/)
  assert.equal((await req(login)).status,403)
  actor={...user,email:'other@example.invalid'}
  assert.equal((await req(login)).status,403)
  actor={...user,email_confirmed_at:null}
  assert.equal((await req(login)).status,403)
  actor=user
  assert.equal((await req({action:'overview'})).status,401)
  assert.equal(count,0)
  const res=await req(login)
  assert.equal(res.status,200)
  const header=res.headers.get('set-cookie')
  assert.match(header,/HttpOnly; Secure; SameSite=Strict; Max-Age=1200/)
  const cookie=header.split(';')[0]
  assert.equal(sent.p_token,hex(ids.profile+':'+cookie.split('=')[1]))
  assert.equal(sent.p_proof,hex(JSON.stringify([key,'test','fake'])))
  assert.doesNotMatch(JSON.stringify(sent),/fake|password/)
  assert.equal((await req({action:'grant',id:ids.clinicB,reason:'yes'},{cookie})).status,400)
  assert.equal((await req({action:'grant',id:ids.clinicB,revision:null,reason:'test',amount:9},{cookie})).status,200)
  assert.ok(!('amount' in sent))
  assert.match((await req({action:'logout'},{cookie})).headers.get('set-cookie'),/Max-Age=0/)
})
test('only valid latest payments count, no financial identifiers or clinical data leave the worker',()=>{
  const billing={paid:true,tier:'pro',subscriptionPaymentVerified:true,subscriptionVerifiedPaymentId:'private-id',
    subscriptionVerifiedAmount:50,subscriptionVerifiedCurrency:'USD',subscriptionLastPaidAt:'2026-01-22',subscriptionProvider:'paypal'}
  const result=overview({now:'2026-06-01',clinics:[
    {billing},{billing:{...billing,subscriptionRevokedPayments:[{id:'private-id'}]}},
    {billing:{paid:true}},{billing:{trialEndsAt:'2026-06-03'}},{billing:{trialEndsAt:'2026-05-01'}},
    {billing:{...billing,subscriptionVerifiedAmount:5}},{billing:null,pending:true},
  ]})
  assert.deepEqual(result.clinics.map(c=>c.state),['paid','expired','other','trial','expired','expired','new'])
  assert.equal(result.clinics.reduce((s,c)=>s+c.amount,0),50)
  assert.doesNotMatch(JSON.stringify(result),/private-id|subscriptionVerified/)
})
test('monitoring forwards only whitelisted categories and cannot break checkout',async t=>{
  const sent=[]
  t.mock.method(globalThis,'fetch',async (_,options)=>{sent.push(JSON.parse(options.body));throw new Error('unavailable')})
  for (const error of ['auth_failed','untrusted_code','checkout_in_progress']) {
    let pending
    const post=trackCheckout('create',async (_,actor)=>{
      actor.user=ids.ownerA;actor.clinic=ids.clinicA
      return Response.json({error,message:'secret'},{status:409})
    })
    const result=await post({env,waitUntil:promise=>{pending=promise}})
    await pending
    assert.equal(result.status,409)
    assert.equal((await result.json()).error,error)
  }
  assert.deepEqual(sent,[{p_user:ids.ownerA,p_clinic:ids.clinicA,p_stage:'create',p_code:'auth_failed'}])
})
