import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { setup, asUser, ids, denied } from './helpers/securityFixture.mjs'
const sql=name=>readFile(new URL(`../supabase/${name}.sql`,import.meta.url),'utf8')

test('DICOM storage migration is repeatable and enforces clinic, profile, subscription and patient boundaries',async t=>{
  const db=new PGlite();t.after(()=>db.close());await setup(db)
  for(const migration of ['subscription_enforcement','clinic_expenses','clinic_profiles','clinic_profile_shared_patients','dicom_storage','dicom_storage'])await db.exec(await sql(migration))
  await db.query(`update public.clinics set data=data || '{"paid":true,"subscriptionProvider":"manual","paidThrough":"2099-01-01"}' where id=$1`,[ids.clinicA])
  await db.query('insert into public.clinic_profiles(user_id,clinic_id) values($1,$2)',[ids.member,ids.clinicA])
  const prefix=`${ids.clinicA}/${ids.patientA}/dicom_${'a'.repeat(64)}/${'b'.repeat(64)}/`
  const filename=`${'1'.repeat(8)}-${'2'.repeat(8)}-${'3'.repeat(8)}-${'4'.repeat(8)}-${'5'.repeat(8)}/chunk0.bin`
  const insert=name=>db.query("insert into storage.objects(id,bucket_id,name) values(gen_random_uuid(),'patient-dicom',$1)",[name])
  await asUser(db,ids.ownerA);await insert(prefix+'manifest.json')
  await denied(insert(prefix+'../../untrusted.bin'))
  await denied(insert(prefix.replace(ids.patientA,ids.patientB)+filename))
  await asUser(db,ids.member);await insert(prefix+filename)
  assert.equal((await db.query("select * from storage.objects where bucket_id='patient-dicom'")).rows.length,2)
  await asUser(db,ids.ownerB)
  assert.equal((await db.query("select * from storage.objects where bucket_id='patient-dicom'")).rows.length,0)
  await denied(insert(prefix+filename))
  await asUser(db,null,'anon');await denied(insert(prefix+filename))
  await db.exec('reset role')
  await db.query(`update public.clinics set data=data || '{"paidThrough":"2000-01-01","trialEndsAt":"2000-01-01"}' where id=$1`,[ids.clinicA])
  await asUser(db,ids.ownerA)
  assert.equal((await db.query("select * from storage.objects where bucket_id='patient-dicom'")).rows.length,2)
  await denied(insert(prefix+filename.replace('chunk0','chunk1')))
})
