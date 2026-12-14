import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'
import { setup, asUser, ids, denied, clinic } from './helpers/securityFixture.mjs'
import { manualTrialNeedsPayment } from '../src/lib/entitlement.js'

test('only the verified owner and live session can manage manual grants, with atomic audit and revision checks', async t => {
  const pg = new PGlite({ extensions: { pgcrypto } })
  t.after(() => pg.close())
  await setup(pg)
  await pg.exec(`
    create schema extensions;
    create extension pgcrypto schema extensions;
    alter table auth.users add column deleted_at timestamptz;
    create table auth.sessions (id uuid, user_id uuid);
    insert into auth.sessions values ('${ids.profile}','${ids.complimentary}');
    update public.clinics set data=data||'{"secretTest":"must-not-be-returned"}'::jsonb;
  `)
  for (const file of ['subscription_enforcement','owner_console','owner_console']) {
    await pg.exec(await readFile(new URL('../supabase/'+file+'.sql',import.meta.url),'utf8'))
  }
  const good = 'b'.repeat(64), token = 'a'.repeat(64)
  await pg.query("insert into dentalcloud_private.console_owner(owner_id,verifier) values($1,extensions.crypt($2,extensions.gen_salt('bf',4)))", [ids.complimentary,good])
  const run = async (action,args={}) => (await pg.query('select public.owner_console($1,$2,$3,$4,$5,$6,$7,$8) as result',
    [args.user || ids.complimentary, ids.profile, args.token || token, action, args.proof || null,
      args.id || ids.clinicB, args.revision ?? null, 'Synthetic test'])).rows[0].result
  for (const role of ['anon','authenticated']) {
    await asUser(pg,ids.complimentary,role)
    await denied(run('login',{proof:good}))
    await denied(pg.query('select verifier from dentalcloud_private.console_owner'))
    await denied(pg.query('select * from dentalcloud_private.console_events'))
    await denied(pg.query("select public.record_checkout_issue(null,null,'create','bad')"))
  }
  await asUser(pg,null,'service_role')
  assert.equal((await run('login',{proof:good,user:ids.ownerA})).error,'denied')
  for (let i=0;i<5;i++) assert.equal((await run('login',{proof:token})).error,'denied')
  assert.equal((await run('login',{proof:good})).error,'locked')
  await pg.exec("reset role; update dentalcloud_private.console_owner set locked_until=now()-interval '1 second'; set role service_role")
  assert.equal((await run('login',{proof:good})).ok,true)
  assert.equal((await run('overview',{token:good})).error,'expired')
  assert.equal((await run('grant',{id:ids.clinicA})).error,'protected')
  await pg.query("select public.record_checkout_issue($1,$2,'create','request_failed')",[ids.ownerA,ids.clinicB])
  assert.equal((await run('overview')).issues.length,0)
  await pg.query("select public.record_checkout_issue($1,$2,'create','request_failed')",[ids.ownerB,ids.clinicB])
  const view = await run('overview')
  assert.equal(view.clinics.length,2)
  assert.equal(view.days.length,14)
  assert.equal(view.issues.length,1)
  assert.doesNotMatch(JSON.stringify(view),/Synthetic A|must-not-be-returned|verifier|token_hash/)
  assert.deepEqual(view.clinics.find(c=>c.id===ids.clinicB).actions,['grant'])
  assert.equal((await run('grant')).ok,true)
  const get = () => clinic(pg,ids.clinicB)
  const first = await get()
  assert.equal(first.paid,false)
  assert.equal(first.secretTest,'must-not-be-returned')
  assert.equal(first.manualTrialPaywall,true)
  assert.equal((await pg.query(`select ($1::timestamptz at time zone 'Asia/Hebron')+interval '1 month'
    = ($2::timestamptz at time zone 'Asia/Hebron') as exact`,[first.trialStartedAt,first.trialEndsAt])).rows[0].exact,true)
  assert.equal((await run('grant')).error,'changed')
  assert.equal((await run('extend',{revision:first.subscriptionRevision})).ok,true)
  const second = await get()
  assert.ok(Date.parse(second.trialEndsAt)>Date.parse(first.trialEndsAt))
  assert.equal((await run('extend',{revision:first.subscriptionRevision})).error,'changed')
  await asUser(pg,ids.ownerB)
  const access = async () => (await pg.query('select dentalcloud_private.access_level($1) level',[ids.clinicB])).rows[0].level
  assert.equal(await access(),1)
  await asUser(pg,null,'service_role')
  assert.equal((await run('stop',{revision:second.subscriptionRevision})).ok,true)
  assert.equal(manualTrialNeedsPayment(await get(),Date.now()+2000),true)
  assert.equal((await run('overview')).events.length,3)
  assert.equal((await pg.query('select status from public.subscription_trials where clinic_id=$1',[ids.clinicB])).rows[0].status,'expired')
  await asUser(pg,ids.ownerB)
  assert.equal(await access(),-1)
  await asUser(pg,null,'service_role')
  await pg.query("update public.subscription_trials set status='pending' where clinic_id=$1",[ids.clinicB])
  assert.equal((await run('grant',{revision:(await get()).subscriptionRevision})).error,'protected')
  assert.equal((await run('logout')).ok,true)
  assert.equal((await run('overview')).error,'expired')
  assert.equal((await run('login',{proof:good})).ok,true)
  await pg.exec("reset role; update dentalcloud_private.console_owner set expires_at=now()-interval '1 second'; set role service_role")
  assert.equal((await run('overview')).error,'expired')
  await pg.exec('reset role; delete from auth.sessions; set role service_role')
  assert.equal((await run('login',{proof:good})).error,'denied')
})
