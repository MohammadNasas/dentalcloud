import test from 'node:test'
import assert from 'node:assert/strict'
import { createMultiToothTreatment, createMultiTreatmentPlan, saveMultiToothTreatment } from '../src/lib/multiToothTreatment.js'
import { treatmentTotals } from '../src/lib/treatmentBilling.js'

const details = { patientId: 'patient', doctorId: 'doctor', dentition: 'permanent', kind: 'treatment', itemKey: 'filling', price: 25, surfaces: ['mesial'], status: 'planned', date: '2026-11-30T12:00:00.000Z' }
const make = (ids = ['16', '15', '16', '14']) => { let id = 0; return createMultiToothTreatment(ids, details, () => `record-${++id}`) }

test('several treatments form independent tooth/treatment pairs with per-treatment prices and surfaces', () => {
  const treatments = [
    { key: 'composite', itemKey: 'composite', price: '25', surfaces: ['mesial'] },
    { key: 'rct', itemKey: 'rct', price: '100', surfaces: [] },
    { key: 'crown', itemKey: 'crown', price: '200', surfaces: [] },
  ]
  const common = { patientId: 'patient', doctorId: 'doctor', dentition: 'permanent', status: 'done', date: details.date }
  let id = 0
  const batch = createMultiTreatmentPlan(['16', '17'], treatments, common, () => `pair-${++id}`)
  assert.equal(batch.length, 6)
  assert.equal(new Set(batch.map(r => r.id)).size, 6)
  assert.equal(treatmentTotals({}, batch, 'JOD').fees, 650)
  assert.ok(batch.every(r => r.patientId === 'patient' && r.status === 'done' && !Object.hasOwn(r, 'key')))
  batch[0].surfaces.push('distal')
  assert.deepEqual(batch[1].surfaces, ['mesial'])
  assert.deepEqual(batch[2].surfaces, [])
  const withoutCrown = createMultiTreatmentPlan(['16', '17'], treatments.filter(t => t.key !== 'crown'), common, () => `pair-${++id}`)
  assert.equal(withoutCrown.length, 4)
  assert.equal(treatmentTotals({}, withoutCrown, 'JOD').fees, 250)
  assert.throws(() => createMultiTreatmentPlan(['16'], [], common, () => 'id'), /invalid_treatment_batch/)
  assert.throws(() => createMultiTreatmentPlan(['16'], [{ ...treatments[0], price: 'bad' }], common, () => 'id'), /invalid_treatment_batch/)
})

test('a multi-tooth treatment creates independent per-tooth fees without replacing prior treatments', async () => {
  const batch = make()
  assert.deepEqual(batch.map(r => r.toothId), ['14', '15', '16'])
  assert.equal(new Set(batch.map(r => r.id)).size, 3)
  batch[0].surfaces.push('distal')
  assert.deepEqual(batch[1].surfaces, ['mesial'])
  const saved = [{ id: 'existing', toothId: '16', kind: 'treatment', price: 100 }]
  const result = await saveMultiToothTreatment({ records: batch, save: async r => { saved.push(r); return r } })
  assert.equal(result.complete, true)
  assert.equal(saved.filter(r => r.toothId === '16').length, 2)
  assert.equal(treatmentTotals({}, saved, 'JOD').fees, 175)
  assert.ok(saved.slice(1).every(r => r.status === 'planned' && r.doctorId === 'doctor' && r.patientId === 'patient'))
})

test('partial and ambiguous saves resume with stable IDs, without charging a tooth twice', async () => {
  const records = make(), server = new Map(), calls = []
  let interrupted = false, completed = []
  const save = async r => {
    calls.push(r.id); server.set(r.id, r)
    if (r.toothId === '15' && !interrupted) { interrupted = true; throw Error('Response lost after commit') }
    return r
  }
  const checkpoint = async ids => { completed = ids }
  const first = await saveMultiToothTreatment({ records, save, checkpoint })
  assert.equal(first.complete, false)
  assert.deepEqual(completed, ['record-1'])
  const restored = JSON.parse(JSON.stringify({ records, completed }))
  const second = await saveMultiToothTreatment({ ...restored, save, checkpoint })
  assert.equal(second.complete, true)
  assert.equal(server.size, 3)
  assert.deepEqual(calls, ['record-1', 'record-2', 'record-2', 'record-3'])
  assert.equal(treatmentTotals({}, [...server.values()], 'JOD').fees, 75)
})

test('permission refusal or a patient/profile switch stops the rest of the batch', async () => {
  const records = make()
  let calls = 0
  const denied = await saveMultiToothTreatment({ records, save: async () => { calls++; return null } })
  assert.equal(denied.complete, false)
  assert.equal(calls, 1)
  let current = true
  calls = 0
  const switched = await saveMultiToothTreatment({ records, isCurrent: () => current, save: async r => { calls++; current = false; return r } })
  assert.equal(switched.complete, false)
  assert.equal(calls, 1)
})

test('primary teeth are supported; invalid teeth, mixed dentitions and invalid prices are rejected', () => {
  const primary = createMultiToothTreatment(['51', '65'], { ...details, dentition: 'primary', price: 0 }, () => crypto.randomUUID())
  assert.equal(primary.length, 2)
  for (const ids of [[], ['99'], ['16', '51']]) assert.throws(() => make(ids), /invalid_treatment_batch/)
  for (const price of [-1, NaN, Infinity]) assert.throws(() => createMultiToothTreatment(['16'], { ...details, price }, () => 'id'), /invalid_treatment_batch/)
})
