import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { setup, asUser, ids, denied } from './helpers/securityFixture.mjs'
import { createCloudWrites } from '../src/lib/cloudWrites.js'
import { createWriteQueue } from '../src/lib/writeQueue.js'
import { normalizeTreatmentRecord } from '../src/lib/treatmentStatus.js'
import { defaultPermissions, setPermission } from '../shared/profilePermissions.js'

test('treatment notes survive confirmed writes and fresh reads without changing other care', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  await setup(db)
  for (const name of ['subscription_enforcement', 'clinic_expenses', 'clinic_profiles', 'clinic_profile_shared_patients', 'administration_discount', 'loyalty', 'loyalty_push', 'dicom_storage', 'profile_permissions']) {
    await db.exec(await readFile(new URL(`../supabase/${name}.sql`, import.meta.url), 'utf8'))
  }
  await db.query(`update public.clinics set data=data||'{"subscriptionProvider":"manual","paidThrough":"2099-01-01"}' where id=$1`, [ids.clinicA])
  await db.query('insert into public.clinic_profiles(user_id,clinic_id) values($1,$2)', [ids.member, ids.clinicA])
  const rpc = async (name, args = []) => (await db.query(`select public.${name}(${args.map((_, i) => `$${i + 1}`).join(',')}) result`, args)).rows[0].result
  const profilePatch = async (id, patch) => {
    const row = (await rpc('clinic_profile_rows', ['tooth_records'])).rows.find(row => row.id === id)
    return rpc('clinic_profile_save', ['tooth_records', JSON.stringify({ ...row, id, patientId: ids.patientA, ...patch })])
  }
  const read = async id => {
    const row = (await db.query('select id,clinic_id,data from public.tooth_records where id=$1', [id])).rows[0]
    return row && { ...row.data, id: row.id, clinicId: row.clinic_id }
  }
  // Exercise the owner's actual cloud serializer against PostgreSQL and RLS.
  const ownerWrites = createCloudWrites({ from(table) {
    assert.equal(table, 'tooth_records')
    return { upsert(row) { return { select() { return { async single() {
      try {
        const result = await db.query(`insert into public.tooth_records(id,clinic_id,data) values($1,$2,$3)
          on conflict(id) do update set data=excluded.data returning id,clinic_id,data`, [row.id, row.clinic_id, JSON.stringify(row.data)])
        return { data: result.rows[0], error: null }
      } catch (error) { return { data: null, error } }
    } } } } } }
  } })
  await asUser(db, ids.ownerA)
  const original = { id: crypto.randomUUID(), clinicId: ids.clinicA, patientId: ids.patientA, doctorId: ids.ownerA,
    toothId: '16', dentition: 'permanent', itemKey: 'rct', kind: 'treatment', status: 'planned',
    date: '2026-12-10T10:00:00.000Z', price: 150, surfaces: ['mesial'], notes: 'ملاحظة الزيارة الأولى' }
  const otherVisit = { ...original, id: crypto.randomUUID(), date: '2026-12-01T10:00:00.000Z', notes: 'ملاحظة زيارة أخرى لنفس العلاج' }
  const wholeMouth = { ...original, id: crypto.randomUUID(), toothId: '0', itemKey: 'exam', notes: '' }
  for (const row of [original, otherVisit, wholeMouth]) await ownerWrites.save('toothRecords', row)
  const withoutNotes = ({ notes, updatedAt, updatedBy, ...record }) => record

  await t.test('Arabic multiline edits persist after session reload; same treatment on another date stays unchanged', async () => {
    const notes = 'الجلسة الثانية — ملاحظة تجريبية\nمتابعة في الزيارة القادمة.\nMixed English 123 & <text>'
    const saved = await ownerWrites.save('toothRecords', normalizeTreatmentRecord({ ...await read(original.id), notes }))
    assert.equal(saved.notes, notes)
    await asUser(db, ids.ownerB)
    assert.equal(await read(original.id), undefined)
    await asUser(db, ids.ownerA)
    assert.deepEqual(await read(original.id), { ...original, notes })
    assert.deepEqual(await read(otherVisit.id), otherVisit)
  })

  await t.test('a doctor without finance access can edit the note without altering the charge or other fields', async () => {
    await asUser(db, ids.ownerA)
    const before = await read(original.id)
    const permissions = setPermission(defaultPermissions(), 'payments.view', false)
    await rpc('clinic_profile_set_permissions', [ids.member, JSON.stringify(permissions)])
    await asUser(db, ids.member)
    const notes = 'تعديل البروفايل\nبدون تعديل معلومات العلاج'
    const saved = await profilePatch(original.id, { notes })
    assert.equal(saved.notes, notes)
    assert.equal(saved.price, undefined)
    const fresh = (await rpc('clinic_profile_rows', ['tooth_records'])).rows.find(row => row.id === original.id)
    assert.equal(fresh.notes, notes)
    await asUser(db, ids.ownerA)
    assert.deepEqual(withoutNotes(await read(original.id)), withoutNotes(before))
    assert.equal((await read(original.id)).notes, notes)
    assert.equal((await read(original.id)).updatedBy, ids.member)
  })

  await t.test('whole-mouth treatments support adding and explicitly clearing notes', async () => {
    await asUser(db, ids.ownerA)
    for (const notes of ['ملاحظة علاج عام\nسطر ثانٍ', '']) {
      await ownerWrites.save('toothRecords', { ...await read(wholeMouth.id), notes })
      await asUser(db, ids.ownerA)
      assert.deepEqual(await read(wholeMouth.id), { ...wholeMouth, notes })
    }
  })

  await t.test('a failed save is unconfirmed and retry persists one record without losing the note', async () => {
    await asUser(db, ids.ownerA)
    const before = await read(original.id)
    const notes = 'إعادة المحاولة\nتبقى الملاحظة كاملة'
    const queue = createWriteQueue()
    let offline = true, confirmations = 0
    const result = await queue.enqueue(original.id, () => {
      if (offline) throw Error('Synthetic network failure')
      return ownerWrites.save('toothRecords', { ...before, notes })
    }, () => confirmations++)
    assert.equal(result, null)
    assert.equal(confirmations, 0)
    assert.equal(queue.hasUnsaved(), true)
    assert.deepEqual(await read(original.id), before)
    offline = false
    await queue.retry()
    assert.equal(confirmations, 1)
    assert.equal(queue.hasUnsaved(), false)
    assert.deepEqual(await read(original.id), { ...before, notes })
    assert.equal((await db.query('select count(*)::int n from public.tooth_records where id=$1', [original.id])).rows[0].n, 1)
  })

  await t.test('revoked edit permission and another clinic cannot change the note', async () => {
    await asUser(db, ids.ownerA)
    const before = await read(original.id)
    await rpc('clinic_profile_set_permissions', [ids.member, JSON.stringify(setPermission(defaultPermissions(), 'treatments.edit', false))])
    await asUser(db, ids.member)
    await denied(profilePatch(original.id, { notes: 'Forbidden' }))
    assert.equal((await rpc('clinic_profile_rows', ['tooth_records'])).rows.find(row => row.id === original.id).notes, before.notes)
    await asUser(db, ids.ownerB)
    await denied(profilePatch(original.id, { notes: 'Foreign clinic' }))
    await asUser(db, ids.ownerA)
    assert.deepEqual(await read(original.id), before)
    assert.deepEqual(await read(otherVisit.id), otherVisit)
  })
})
