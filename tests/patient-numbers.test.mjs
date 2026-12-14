import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { setup, ids, asUser } from './helpers/securityFixture.mjs'
import { duplicateFileNumbers, fileNumberKey, numberLocalPatient } from '../src/lib/patientNumbers.js'
import { createWriteQueue } from '../src/lib/writeQueue.js'

test('local file numbers are stable for retries and do not shift after deletion', () => {
  const db = { patients: [{ id: 'old', clinicId: 'a', fileNo: '١٠٠٢' }] }
  const first = numberLocalPatient(db, { id: 'x', clinicId: 'a' })
  db.patients.push(first)
  assert.equal(first.fileNo, '1003')
  assert.equal(numberLocalPatient(db, { ...first, fileNo: '' }).fileNo, '1003')
  assert.throws(() => numberLocalPatient(db, { ...first, fileNo: ' ۱۰۰۲ ' }), /patient_file_number_taken/)
  db.patients.pop()
  assert.equal(numberLocalPatient(db, { id: 'y', clinicId: 'a' }).fileNo, '1004')
  assert.equal(numberLocalPatient(db, { id: 'z', clinicId: 'b' }).fileNo, '1001')
  assert.deepEqual([...duplicateFileNumbers([{fileNo:'Ab-٧'}, {fileNo:' ab-7 '}, {}, {}])], ['ab-7'])
  assert.notEqual(fileNumberKey('007'), fileNumberKey(7))
})

test('server numbers are reserved per clinic for owners and staff, including lost responses', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  await setup(db)
  const sql = name => readFile(new URL('../supabase/' + name + '.sql', import.meta.url), 'utf8')
  for (const name of ["subscription_enforcement","clinic_expenses","clinic_profiles","clinic_profile_shared_patients","administration_discount","loyalty","loyalty_push","dicom_storage","profile_permissions","student_email_eligibility","monthly_subscription"]) {
    let text = await sql(name)
    if (name === 'profile_permissions') text = text.replace('excluded.data returning data\',p_table) into saved using', 'excluded.data\',p_table) using')
    await db.exec(text)
  }
  await db.query(`update public.clinics set data=data||'{"subscriptionProvider":"manual","paidThrough":"2099-01-01","paid":true}'`)
  await db.query('insert into public.clinic_profiles(user_id,clinic_id) values($1,$2)', [ids.member,ids.clinicA])
  const insert = async (id, fileNo = '', cid = ids.clinicA) => (await db.query(
    'insert into public.patients(id,clinic_id,data) values($1,$2,$3) on conflict(id) do update set data=excluded.data returning data',
    [id,cid,JSON.stringify({ id, clinicId:cid, name:'QA', fileNo })])).rows[0].data.fileNo
  const current = async id => (await db.query("select data->>'fileNo' n from public.patients where id=$1",[id])).rows[0].n
  const collision = task => assert.rejects(task, e => e.code === '23505' && e.message === 'patient_file_number_taken')
  const legacy = randomUUID()
  await insert(ids.patientA,'F-٧')
  await insert(legacy,' f-7 ')
  await db.exec(await sql('patient_file_numbers'))
  await db.exec(await sql('patient_file_numbers'))
  assert.equal((await db.query(`select count(*)::int as protected from pg_class
    where relnamespace='dentalcloud_private'::regnamespace and relrowsecurity
    and relname in ('patient_number_keys','patient_number_counters')`)).rows[0].protected, 2)
  await asUser(db, ids.ownerA)
  assert.equal(await current(legacy),' f-7 ')
  assert.equal(await insert(ids.patientA,'F-٧'),'F-٧')
  await collision(insert(randomUUID(),'F-7'))
  await insert(legacy,'NEW')
  await collision(insert(randomUUID(),'F-7'))
  await insert(ids.patientA,'A')
  assert.equal(await insert(randomUUID(),'F-7'),'F-7')
  const queue = createWriteQueue()
  const first = randomUUID(), confirmed = []
  let loseResponse = true
  assert.equal(await queue.enqueue(first, async () => {
    const number = await insert(first)
    if (loseResponse) { loseResponse = false; throw new Error('response lost') }
    return number
  }, n => confirmed.push(n)), null)
  assert.equal(await current(first), '1001')
  await queue.retry()
  assert.deepEqual(confirmed,['1001'])
  assert.equal(await insert(first),'1001')
  assert.equal(await insert(randomUUID()),'1002')
  await collision(insert(first,' ١۰۰۲ '))
  assert.equal(await current(first),'1001')
  await insert(randomUUID(), '1003')
  await asUser(db,ids.member)
  const staff = async id => (await db.query("select public.clinic_profile_save('patients',$1) result",
    [JSON.stringify({id,name:'Staff QA',fileNo:''})])).rows[0].result
  const staffId = randomUUID()
  assert.equal((await staff(staffId)).fileNo,'1004')
  assert.equal((await staff(staffId)).fileNo,'1004')
  await asUser(db,ids.ownerB)
  assert.equal(await insert(randomUUID(), '', ids.clinicB),'1001')
  await asUser(db,ids.ownerA)
  const burst = await Promise.all(Array.from({length:30}, () => insert(randomUUID())))
  assert.equal(new Set(burst).size,30)
  assert.equal(burst[0],'1005')
  await collision(db.query(`insert into public.patients(id,clinic_id,data) values
    (gen_random_uuid(),$1,'{"fileNo":"IMP-1"}'),(gen_random_uuid(),$1,'{"fileNo":"imp-١"}')`,[ids.clinicA]))
  assert.equal(await insert(randomUUID(),'IMP-1'),'IMP-1')
  await db.query("delete from public.patients where id=$1",[first])
  assert.equal(await insert(randomUUID()),'1035')
  await assert.rejects(db.query('select * from dentalcloud_private.patient_number_keys'),e=>e.code==='42501')
})
