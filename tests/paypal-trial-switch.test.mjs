import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { onRequestPost as create } from '../functions/api/paypal-create.js'
import { onRequestPost as capture } from '../functions/api/paypal-capture.js'
import { onRequestPost as webhook } from '../functions/api/paypal-webhook.js'
import { paymentErrorMessage } from '../src/lib/paymentErrors.js'

const db = new PGlite()
const user = { id: crypto.randomUUID(), email: 'switch@example.invalid' }
const clinicId = crypto.randomUUID()
const env = {
  SUPABASE_URL: 'https://store.invalid', SUPABASE_SERVICE_ROLE_KEY: 'test',
  PAYPAL_BASE: 'https://provider.invalid', PAYPAL_PRODUCT_ID: 'PROD-TEST',
  PAYPAL_CLIENT_ID: 'test', PAYPAL_SECRET: 'test', PAYPAL_WEBHOOK_ID: 'test',
}
const rows = async (sql, args = []) => (await db.query(sql, args)).rows
before(async () => {
  const schema = await readFile(new URL('../supabase/schema.sql', import.meta.url), 'utf8')
  await db.exec(schema.slice(schema.indexOf('create table if not exists public.clinics ('),
    schema.indexOf('create table if not exists public.doctors (')))
  await rows('insert into clinics(id,owner_id) values ($1,$2)', [clinicId, user.id])
})
after(() => db.close())

// Apply the server's actual PostgREST conditions to the trial table, including
// unique email reservations and conditional writes that affect zero rows.
async function ledger(url, method, body) {
  if (method === 'POST') return rows(
    'insert into subscription_trials(email,user_id,clinic_id,status) values($1,$2,$3,$4) on conflict(email) do nothing returning *',
    [body.email, body.user_id, body.clinic_id, body.status])
  const args = []
  const column = key => { assert.match(key, /^[a-z_]+$/); return key }
  const param = val => '$' + args.push(val)
  const sql = method === 'PATCH' ? 'update subscription_trials set ' +
    Object.entries(body).map(([k,v]) => column(k) + '=' + param(v)).join(',') : 'select * from subscription_trials'
  const where = []
  for (const [key, value] of url.searchParams) {
    if (key === 'select') continue
    if (value === 'is.null') where.push(column(key) + ' is null')
    else {
      assert.ok(value.startsWith('eq.'))
      where.push(column(key) + '=' + param(value.slice(3)))
    }
  }
  assert.ok(where.length)
  return rows(sql + ' where ' + where.join(' and ') + (method === 'PATCH' ? ' returning *' : ''), args)
}

async function fixture(t) {
  await db.exec('begin')
  t.after(() => db.exec('rollback'))
  const plans = new Map(), subs = new Map(), requests = new Map(), cancelled = []
  const clinic = { tier: 'pro', paid: false }
  const hooks = {}
  const response = data => Response.json(data)
  t.mock.method(globalThis, 'fetch', async (input, options = {}) => {
    const url = new URL(input)
    const path = url.pathname, method = options.method || 'GET'
    const body = options.body?.startsWith('{') ? JSON.parse(options.body) : null
    if (url.origin === env.SUPABASE_URL) {
      if (path === '/auth/v1/user') return response(user)
      if (path === '/rest/v1/clinics') return response([{ id: clinicId, data: clinic }])
      if (path === '/rest/v1/rpc/apply_subscription_patch') return response(Object.assign(clinic, body.p_patch))
      if (path === '/rest/v1/subscription_trials') {
        if (method === 'PATCH') await hooks.beforeUpdate?.(body)
        const result = await ledger(url, method, body)
        if (method === 'PATCH') await hooks.afterUpdate?.(body)
        return response(result)
      }
    }
    if (url.origin === env.PAYPAL_BASE) {
      if (path === '/v1/oauth2/token') return response({ access_token: 'test' })
      if (path === '/v1/notifications/verify-webhook-signature') return response({ verification_status: hooks.badSignature ? 'FAILURE' : 'SUCCESS' })
      if (path === '/v1/billing/plans' && method === 'POST') {
        const id = 'P-' + plans.size
        plans.set(id, body)
        return response({ id })
      }
      if (path === '/v1/billing/subscriptions' && method === 'POST') {
        if (hooks.failCreate) throw Error('provider unavailable')
        const key = options.headers['PayPal-Request-Id']
        if (requests.has(key)) return response(requests.get(key))
        const id = 'I-' + (subs.size + 1)
        const s = { ...body, id, status: 'APPROVAL_PENDING',
          links: [{ rel: 'approve', href: env.PAYPAL_BASE + '/approve/' + id }] }
        requests.set(key,s)
        subs.set(id,s)
        await hooks.prepare?.(s)
        if (hooks.minimal) return response({id,status:s.status,links:s.links})
        return response(s)
      }
      const sub = subs.get(path.split('/')[4])
      if (sub && method === 'GET') {
        if (hooks.failLookup) return new Response(null, {status:503})
        return response(sub)
      }
      if (sub && path.endsWith('/cancel') && method === 'POST') {
        if (hooks.cancelFails) return new Response(null,{status:503})
        cancelled.push(sub.id)
        sub.status = 'CANCELLED'
        return new Response(null, {status:204})
      }
      if (sub && method === 'PATCH') return new Response(null, {status:204})
    }
    throw Error('Unexpected offline request ' + method + ' ' + url)
  })
  async function post(handler, body) {
    const request = new Request('https://app.invalid/api/test', { method:'POST',
      headers:{ Authorization:'Bearer test', 'Content-Type':'application/json' }, body:JSON.stringify(body) })
    const res = await handler({ env, request })
    return { code: res.status, ...await res.json() }
  }
  return { clinic, hooks, subs, cancelled,
    checkout:(tier, checkoutMode='trial') => post(create, { clinicId, tier, checkoutMode }),
    approve(id) {
      const sub = subs.get(id)
      sub.status = 'ACTIVE'
      sub.subscriber.payer_id = 'QA-PAYER'
      sub.start_time = new Date().toISOString()
    },
    cycles:id => plans.get(subs.get(id).plan_id).billing_cycles,
    trial:async () => (await rows('select * from subscription_trials'))[0],
    capture:subscriptionId => post(capture, {clinicId,subscriptionId}),
    activation:id => post(webhook,{event_type:'BILLING.SUBSCRIPTION.ACTIVATED', resource:{id}}),
  }
}

for (const [first,second] of [['pro','pro_monthly'],['pro_monthly','pro']]) {
  test(`one account switches ${first} to ${second}, resumes, switches back and activates once`, async t => {
    const f = await fixture(t)
    const original = await f.checkout(first)
    const changed = await f.checkout(second)
    assert.equal(changed.switched,true, JSON.stringify(changed))
    assert.equal(changed.checkoutMode,'trial')
    assert.notEqual(changed.subscriptionId,original.subscriptionId)
    const monthly = second === 'pro_monthly'
    const [trial,regular] = f.cycles(changed.subscriptionId)
    assert.deepEqual(trial.frequency,{ interval_unit:monthly?'DAY':'MONTH', interval_count:monthly?3:1 })
    assert.deepEqual(trial.pricing_scheme.fixed_price,{currency_code:'USD', value:'0'})
    assert.deepEqual(regular.frequency,{interval_unit:monthly?'MONTH':'YEAR',interval_count:1})
    assert.deepEqual(regular.pricing_scheme.fixed_price,{currency_code:'USD', value:monthly?'7.00':'50.00'})
    assert.equal((await f.checkout(second)).url,changed.url)
    assert.equal(f.subs.size,2)
    const back = await f.checkout(first)
    assert.equal(back.switched,true)
    assert.equal((await f.trial()).paypal_subscription_id,back.subscriptionId)
    assert.equal((await f.trial()).trial_started_at,null)
    assert.equal(f.clinic.paid,false)
    f.approve(back.subscriptionId)
    assert.equal((await f.activation(back.subscriptionId)).trialIdentityClaimed,true)
    assert.equal((await f.capture(back.subscriptionId)).trial,true)
    assert.equal(f.clinic.subscriptionPlan,first)
    assert.equal((await f.trial()).status,'active')
    assert.equal((await f.checkout(second)).error,'trial_already_used')
    assert.equal(f.subs.size,3)
    assert.deepEqual(f.cancelled,[])
  })
}

test('two tabs switching together expose one new link and keep one reservation', async t => {
  const f = await fixture(t)
  await f.checkout('pro')
  const both = await Promise.all([f.checkout('pro_monthly'), f.checkout('pro_monthly')])
  const current = (await f.trial()).paypal_subscription_id
  assert.equal(f.subs.size,2)
  assert.ok(both.some(r => r.switched))
  for (const result of both) {
    if (result.code===200) assert.equal(result.subscriptionId,current)
    else { assert.equal(result.error,'checkout_in_progress'); assert.equal(result.url,undefined) }
  }
  assert.equal((await f.checkout('pro_monthly')).subscriptionId,current)
  assert.deepEqual(f.cancelled,[])
})

test('lookup, creation and invalid response failures preserve original checkout and never fall back to paid', async t => {
  const f = await fixture(t)
  const original = await f.checkout('pro')
  f.hooks.failLookup = true
  assert.equal((await f.checkout('pro_monthly')).code,503)
  f.hooks.failLookup = false
  f.hooks.failCreate = true
  assert.equal((await f.checkout('pro_monthly')).url,undefined)
  f.hooks.failCreate = false
  f.hooks.prepare = s => {s.links=[]}
  assert.equal((await f.checkout('pro_monthly')).url,undefined)
  assert.equal((await f.checkout('pro')).url,original.url)
  assert.equal((await f.trial()).paypal_subscription_id,original.subscriptionId)
  assert.ok([...f.subs.values()].every(s => s.custom_id.includes('--trial--')))
})

test('minimal PayPal responses require a verified replacement reference before sharing the link', async t => {
  const f = await fixture(t)
  await f.checkout('pro')
  f.hooks.minimal = true
  const changed = await f.checkout('pro_monthly')
  assert.equal(changed.switched, true)
  f.hooks.prepare = s => { s.custom_id = s.custom_id.replace('--pro--','--pro_monthly--') }
  const mismatch = await f.checkout('pro')
  assert.equal(mismatch.error, 'checkout_resume_failed')
  assert.equal(mismatch.url, undefined)
  assert.equal((await f.trial()).paypal_subscription_id, changed.subscriptionId)
})

test('unknown result of a committed switch resumes the winner on retry', async t => {
  const f=await fixture(t)
  await f.checkout('pro')
  f.hooks.afterUpdate=()=>{throw Error('lost response')}
  assert.equal((await f.checkout('pro_monthly')).url,undefined)
  const retry=await f.checkout('pro_monthly')
  assert.equal(retry.resumed,true)
  assert.equal(retry.subscriptionId,(await f.trial()).paypal_subscription_id)
  assert.equal(f.subs.size,2)
})

test('active, approved, expired, cancelled, unknown or unrelated references never get replaced',async t=>{
  const f=await fixture(t)
  const original=await f.checkout('pro')
  const sub=f.subs.get(original.subscriptionId)
  for (const status of ['APPROVED','SUSPENDED','EXPIRED','CANCELLED','UNKNOWN']){
    sub.status=status
    assert.equal((await f.checkout('pro_monthly')).url,undefined)
  }
  sub.status='ACTIVE'
  const resumed=await f.checkout('pro_monthly')
  assert.equal(new URL(resumed.url).searchParams.get('tier'),'pro')
  assert.equal(resumed.subscriptionId,original.subscriptionId)
  sub.status='APPROVAL_PENDING'
  for(const ref of ['wrong--pro--trial--1',clinicId+'--pro--paid--1',clinicId+'--bad--trial--1']){
    sub.custom_id=ref
    assert.equal((await f.checkout('pro_monthly')).error,'subscription_clinic_mismatch')
  }
  assert.equal(f.subs.size,1)
  assert.deepEqual(f.cancelled,[])
})

test('old approval while preparing a switch is finalized using its real plan, never overwritten',async t=>{
  const f=await fixture(t)
  const original=await f.checkout('pro_monthly')
  f.hooks.prepare=()=>f.approve(original.subscriptionId)
  const result=await f.checkout('pro')
  assert.equal(result.resumed,true)
  assert.equal(result.subscriptionId,original.subscriptionId)
  assert.equal((await f.trial()).paypal_subscription_id,original.subscriptionId)
  assert.equal(new URL(result.url).searchParams.get('tier'),'pro_monthly')
  assert.deepEqual(f.cancelled,[])
})

test('an identity claim between the last provider read and DB write prevents a switch',async t=>{
  const f=await fixture(t)
  const original=await f.checkout('pro')
  f.hooks.beforeUpdate=async body=>{
    if(body.paypal_subscription_id){
      f.approve(original.subscriptionId)
      await f.activation(original.subscriptionId)
    }
  }
  assert.equal((await f.checkout('pro_monthly')).error,'checkout_in_progress')
  assert.equal((await f.trial()).paypal_subscription_id,original.subscriptionId)
  assert.equal((await f.trial()).paypal_payer_id,'QA-PAYER')
  assert.deepEqual(f.cancelled,[])
})

test('a superseded approval in an old tab cannot activate, overwrite or charge the new trial',async t=>{
  const f=await fixture(t)
  const original=await f.checkout('pro')
  const changed=await f.checkout('pro_monthly')
  f.approve(original.subscriptionId)
  const stale=await f.capture(original.subscriptionId)
  assert.equal(stale.error,'trial_not_reserved')
  assert.match(paymentErrorMessage(stale,'ar'),/رابط التجربة/)
  assert.deepEqual(f.cancelled,[original.subscriptionId])
  assert.equal((await f.trial()).paypal_subscription_id,changed.subscriptionId)
  assert.equal((await f.trial()).status,'pending')
  assert.equal(f.clinic.paypalSubscriptionId,undefined)
  assert.equal(f.clinic.paid,false)
})

test('verified activation retires earlier links after several changes even with no return page, retrying cancellation errors',async t=>{
  const f=await fixture(t)
  const a=await f.checkout('pro')
  const b=await f.checkout('pro_monthly')
  const c=await f.checkout('pro')
  f.approve(a.subscriptionId)
  f.approve(b.subscriptionId)
  f.hooks.badSignature=true
  assert.equal((await f.activation(a.subscriptionId)).code,401)
  f.hooks.badSignature=false
  f.hooks.cancelFails=true
  assert.equal((await f.activation(a.subscriptionId)).code,500)
  assert.deepEqual(f.cancelled,[])
  f.hooks.cancelFails=false
  for(const id of [a.subscriptionId,b.subscriptionId]){
    assert.equal((await f.activation(id)).cancelledSupersededTrial,true)
    assert.equal((await f.activation(id)).ignored,'trial_not_found')
  }
  assert.deepEqual(f.cancelled,[a.subscriptionId,b.subscriptionId])
  assert.equal((await f.trial()).paypal_subscription_id,c.subscriptionId)
  assert.equal((await f.trial()).paypal_payer_id,null)
})

test('a switch never cancels unrelated or paid activations, even for the same clinic',async t=>{
  const f=await fixture(t)
  const a=await f.checkout('pro')
  await f.checkout('pro_monthly')
  const paid=await f.checkout('pro','paid')
  f.approve(paid.subscriptionId)
  assert.equal((await f.activation(paid.subscriptionId)).ignored,'trial_not_found')
  f.approve(a.subscriptionId)
  const sub=f.subs.get(a.subscriptionId)
  sub.billing_info={last_payment:{amount:{value:'50.00'}}}
  assert.equal((await f.activation(sub.id)).ignored,'trial_not_found')
  delete sub.billing_info
  sub.custom_id+='--I-UNRELATED'
  assert.equal((await f.activation(sub.id)).ignored,'trial_not_found')
  assert.deepEqual(f.cancelled,[])
})
